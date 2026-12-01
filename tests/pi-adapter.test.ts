import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildPiRunArgs, PiAdapter, PiStreamAccumulator } from '../src/adapters/pi-adapter.js';
import { PiConfigSchema } from '../src/config/config.js';
import { buildPiStatelessArgs } from '../src/router/llm-client.js';

describe('PiAdapter args & stream accumulator', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('omits --thinking in stateless router calls unless explicitly configured', () => {
    const defaultArgs = buildPiStatelessArgs({
      systemPrompt: 'sys',
      userPrompt: 'hello',
    });
    expect(defaultArgs).not.toContain('--thinking');

    const withLow = buildPiStatelessArgs({
      systemPrompt: 'sys',
      userPrompt: 'hello',
      thinking: 'low',
    });
    expect(withLow).toContain('--thinking');
    expect(withLow[withLow.indexOf('--thinking') + 1]).toBe('low');
  });
  it('builds safe argv array with "--" separator before user prompt', () => {
    const cfg = PiConfigSchema.parse({
      binary: 'pi',
      model: 'sonnet',
      thinking: 'low',
    });
    const args = buildPiRunArgs(cfg, {
      cwd: '/tmp/proj',
      externalSessionId: '11111111-2222-3333-4444-555555555555',
      title: '修复认证',
      prompt: '--not-a-flag 请修复这个问题',
    });

    expect(args).toEqual([
      '--mode',
      'json',
      '--session-id',
      '11111111-2222-3333-4444-555555555555',
      '--name',
      '修复认证',
      '--approve',
      '--model',
      'sonnet',
      '--thinking',
      'low',
      '--',
      '--not-a-flag 请修复这个问题',
    ]);
  });

  it('executes prompts and control commands via Pi RPC pool', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-pi-adapter-'));
    tmpDirs.push(tmp);
    const script = path.join(tmp, 'mock-pi.mjs');
    fs.writeFileSync(
      script,
      `#!/usr/bin/env node
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const write = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === 'get_state') {
    write({ id: msg.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'real-rpc-sess', thinkingLevel: 'low', isStreaming: false, isCompacting: false } });
  } else if (msg.type === 'compact') {
    write({ id: msg.id, type: 'response', command: 'compact', success: true, data: { summary: 'Done compact', tokensBefore: 2000, estimatedTokensAfter: 500 } });
  } else if (msg.type === 'prompt') {
    write({ id: msg.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
    write({ type: 'agent_start' });
    write({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Skill ran: ' + msg.message } });
    write({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Skill ran: ' + msg.message }], stopReason: 'stop' } });
    write({ type: 'agent_settled', aborted: false });
  }
});
rl.on('close', () => process.exit(0));
`,
      { mode: 0o755 },
    );

    const adapter = new PiAdapter(
      PiConfigSchema.parse({ binary: script, rpcIdleTimeoutMs: 0 }),
    );

    const skillRes = await adapter.run({
      cwd: tmp,
      externalSessionId: 'init-sess',
      prompt: '/skill:grill-me 检查方案',
    });
    expect(skillRes.externalSessionId).toBe('real-rpc-sess');
    expect(skillRes.assistantReply).toBe('Skill ran: /skill:grill-me 检查方案');

    const compactRes = await adapter.run({
      cwd: tmp,
      externalSessionId: 'real-rpc-sess',
      prompt: '/compact',
    });
    expect(compactRes.assistantReply).toContain('上下文压缩完成');
    expect(compactRes.assistantReply).toContain('Done compact');

    await adapter.dispose();
  });

  it('reconstructs reply, observed files, and detects error/abort states', () => {
    const acc = new PiStreamAccumulator('init-id');
    const deltas: string[] = [];
    const tools: string[] = [];

    acc.consumeEvent({ type: 'session', id: 'real-uuid' });
    acc.consumeEvent(
      {
        type: 'tool_execution_start',
        toolName: 'edit',
        args: { path: 'src/auth/jwt.ts' },
      },
      { onToolStart: (name, summary) => tools.push(`${name}:${summary}`) },
    );
    acc.consumeEvent({
      type: 'tool_execution_end',
      toolName: 'edit',
      isError: false,
      durationMs: 42,
    });
    acc.consumeEvent(
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: '已修复' },
      },
      { onTextDelta: (d) => deltas.push(d) },
    );
    acc.consumeEvent({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '已修复 jwt 过期刷新问题' }],
        stopReason: 'stop',
      },
    });
    acc.consumeEvent({ type: 'agent_settled', aborted: false });

    const res = acc.toResult();
    expect(res.externalSessionId).toBe('real-uuid');
    expect(deltas).toEqual(['已修复']);
    expect(tools).toEqual(['edit:src/auth/jwt.ts']);
    expect(res.assistantReply).toBe('已修复 jwt 过期刷新问题');
    expect(res.observedFiles).toEqual(['src/auth/jwt.ts']);
    expect(res.aborted).toBe(false);
    expect(res.stopReason).toBe('stop');
  });
});
