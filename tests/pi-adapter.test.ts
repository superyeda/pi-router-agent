import { describe, expect, it } from 'vitest';
import { buildPiRunArgs, PiStreamAccumulator } from '../src/adapters/pi-adapter.js';
import { PiConfigSchema } from '../src/config/config.js';
import { buildPiStatelessArgs } from '../src/router/llm-client.js';

describe('PiAdapter args & stream accumulator', () => {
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
      '--model',
      'sonnet',
      '--thinking',
      'low',
      '--',
      '--not-a-flag 请修复这个问题',
    ]);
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
