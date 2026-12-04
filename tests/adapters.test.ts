import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildClaudeAttachArgs,
  buildClaudeRunArgs,
  ClaudeCodeAdapter,
  ClaudeStreamAccumulator,
} from '../src/adapters/claude-code-adapter.js';
import {
  buildCodexAttachArgs,
  buildCodexRunArgs,
  CodexAdapter,
  CodexStreamAccumulator,
} from '../src/adapters/codex-adapter.js';
import { CustomAgentAdapter, interpolateTemplateArgs } from '../src/adapters/custom-adapter.js';
import {
  AntigravityCliAdapter,
  AntigravityStreamAccumulator,
  buildAntigravityAttachArgs,
  buildAntigravityRunArgs,
} from '../src/adapters/antigravity-adapter.js';
import { createAdapterRegistry } from '../src/adapters/registry.js';
import { AppConfigSchema } from '../src/config/config.js';

describe('Multi-Agent Adapters (Claude Code / Codex / Antigravity CLI / Custom)', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createMockCliScript(name: string, jsBody: string): { binPath: string; cwd: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ra-mock-${name}-`));
    tmpDirs.push(dir);
    const binPath = path.join(dir, `${name}.mjs`);
    fs.writeFileSync(binPath, `#!/usr/bin/env node\n${jsBody}\n`, { mode: 0o755 });
    fs.chmodSync(binPath, 0o755);
    return { binPath, cwd: dir };
  }

  it('builds Claude Code args for new vs resume sessions and parses stream-json events', () => {
    const cfg = AppConfigSchema.parse({}).agent.claudeCode;
    const newArgs = buildClaudeRunArgs(cfg, {
      cwd: '/tmp/app',
      externalSessionId: 'uuid-1',
      title: '修复登录',
      prompt: '--flag-like prompt',
      isNewSession: true,
    });
    expect(newArgs).toContain('--session-id');
    expect(newArgs).toContain('uuid-1');
    expect(newArgs).toContain('--name');
    expect(newArgs).not.toContain('--resume');
    expect(newArgs.slice(-2)).toEqual(['--', '--flag-like prompt']);

    const resumeArgs = buildClaudeRunArgs(cfg, {
      cwd: '/tmp/app',
      externalSessionId: 'uuid-1',
      prompt: '继续',
      isNewSession: false,
    });
    expect(resumeArgs).toContain('--resume');
    expect(resumeArgs).not.toContain('--session-id');

    expect(buildClaudeAttachArgs(cfg, 'uuid-1')).toEqual([
      '--resume',
      'uuid-1',
      '--permission-mode',
      'acceptEdits',
    ]);
    expect(buildClaudeAttachArgs(cfg, 'uuid-1', { isNewSession: true })).toEqual([
      '--session-id',
      'uuid-1',
      '--permission-mode',
      'acceptEdits',
    ]);

    const acc = new ClaudeStreamAccumulator('init');
    const tools: string[] = [];
    const deltas: string[] = [];
    acc.consumeEvent({ type: 'system', subtype: 'init', session_id: 'claude-real-id' });
    acc.consumeEvent(
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tu_1', name: 'Edit', input: { file_path: 'src/a.ts' } }],
        },
      },
      { onToolStart: (n, s) => tools.push(`${n}:${s}`) },
    );
    acc.consumeEvent(
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: false }] },
      },
      { onToolEnd: (n, err) => tools.push(`end:${n}:${err}`) },
    );
    acc.consumeEvent(
      {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '已修改' } },
      },
      { onTextDelta: (d) => deltas.push(d) },
    );
    acc.consumeEvent({ type: 'result', result: '已修改完成', is_error: false });

    const res = acc.toResult();
    expect(res.externalSessionId).toBe('claude-real-id');
    expect(res.observedFiles).toEqual(['src/a.ts']);
    expect(tools).toEqual(['Edit:src/a.ts', 'end:Edit:false']);
    expect(deltas).toEqual(['已修改']);
    expect(res.assistantReply).toBe('已修改完成');
  });

  it('builds Codex args and parses thread/item JSONL events', () => {
    const cfg = AppConfigSchema.parse({
      agent: { codex: { model: 'o4-mini', sandbox: 'workspace-write' } },
    }).agent.codex;

    expect(buildCodexRunArgs(cfg, {
      cwd: '/tmp/app',
      externalSessionId: 'init-uuid',
      prompt: '加单测',
      isNewSession: true,
    })).toEqual(['exec', '--json', '--model', 'o4-mini', '--sandbox', 'workspace-write', '--', '加单测']);

    expect(buildCodexRunArgs(cfg, {
      cwd: '/tmp/app',
      externalSessionId: 'thread-99',
      prompt: '继续',
      isNewSession: false,
    })).toEqual([
      'exec',
      'resume',
      'thread-99',
      '--json',
      '--model',
      'o4-mini',
      '--sandbox',
      'workspace-write',
      '--',
      '继续',
    ]);

    expect(buildCodexAttachArgs(cfg, 'thread-99')).toEqual([
      'resume',
      'thread-99',
      '--model',
      'o4-mini',
    ]);
    expect(buildCodexAttachArgs(cfg, 'thread-99', { isNewSession: true })).toEqual([
      '--model',
      'o4-mini',
    ]);

    const acc = new CodexStreamAccumulator('init');
    acc.consumeEvent({ type: 'thread.started', thread_id: 'thread-real' });
    acc.consumeEvent({
      type: 'item.started',
      item: { id: 'c1', type: 'command_execution', command: 'pnpm test' },
    });
    acc.consumeEvent({
      type: 'item.completed',
      item: { id: 'c1', type: 'command_execution', exit_code: 0 },
    });
    acc.consumeEvent({
      type: 'item.completed',
      item: { id: 'f1', type: 'file_change', changes: [{ path: 'src/app.ts' }] },
    });
    acc.consumeEvent({
      type: 'item.completed',
      item: { id: 'm1', type: 'agent_message', text: '测试全部通过' },
    });

    const res = acc.toResult();
    expect(res.externalSessionId).toBe('thread-real');
    expect(res.observedFiles).toEqual(['src/app.ts']);
    expect(res.assistantReply).toBe('测试全部通过');
  });

  it('builds Antigravity CLI args and parses stream-json events', () => {
    const cfg = AppConfigSchema.parse({}).agent.antigravity;
    expect(buildAntigravityRunArgs(cfg, {
      cwd: '/tmp/app',
      externalSessionId: 'init-id',
      prompt: '--flag-like 检查性能',
      isNewSession: true,
    })).toEqual([
      '--output-format',
      'stream-json',
      '--mode',
      'accept-edits',
      '--print=--flag-like 检查性能',
    ]);

    const bypassCfg = AppConfigSchema.parse({
      agent: { antigravity: { mode: 'bypass', model: 'gemini-3-pro' } },
    }).agent.antigravity;
    expect(buildAntigravityRunArgs(bypassCfg, {
      cwd: '/tmp/app',
      externalSessionId: 'agy-sess-1',
      prompt: '继续',
      isNewSession: false,
    })).toEqual([
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
      '--model',
      'gemini-3-pro',
      '--resume',
      'agy-sess-1',
      '--print=继续',
    ]);

    expect(buildAntigravityAttachArgs(cfg, 'agy-sess-1')).toEqual([
      '--resume',
      'agy-sess-1',
      '--mode',
      'accept-edits',
    ]);
    expect(buildAntigravityAttachArgs(cfg, 'agy-sess-1', { isNewSession: true })).toEqual([
      '--mode',
      'accept-edits',
    ]);

    const acc = new AntigravityStreamAccumulator('init');
    const tools: string[] = [];
    const deltas: string[] = [];
    acc.consumeEvent({ event: 'init', conversation_id: 'agy-real-1' });
    acc.consumeEvent(
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-real-1',
          step_index: 5,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'read_file',
          tool_info: {
            name: 'read_file',
            parameters: { Path: '/tmp/app/README.md' },
          },
        },
      },
      { onToolStart: (n, s) => tools.push(`${n}:${s}`) },
    );
    acc.consumeEvent(
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-real-1',
          step_index: 5,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'read_file',
          duration_seconds: 0.16,
          tool_info: {
            name: 'read_file',
            parameters: { Path: '/tmp/app/README.md' },
          },
        },
      },
      { onToolEnd: (n, err, ms) => tools.push(`end:${n}:${err}:${ms}`) },
    );
    acc.consumeEvent(
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-real-1',
          step_index: 6,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: '已完成检查',
        },
      },
      { onTextDelta: (d) => deltas.push(d) },
    );
    acc.consumeEvent({
      event: 'result',
      result: {
        conversation_id: 'agy-real-1',
        status: 'SUCCESS',
        response: '已完成检查\n',
      },
    });

    const res = acc.toResult();
    expect(res.externalSessionId).toBe('agy-real-1');
    expect(res.observedFiles).toEqual(['/tmp/app/README.md']);
    expect(tools).toEqual(['read_file:/tmp/app/README.md', 'end:read_file:false:160']);
    expect(deltas).toEqual(['已完成检查']);
    expect(res.assistantReply).toBe('已完成检查\n');
    expect(res.stopReason).toBe('stop');

    const errAcc = new AntigravityStreamAccumulator('init-err');
    errAcc.consumeEvent({ event: 'error', error: { message: 'quota exceeded' } });
    expect(errAcc.stopReason).toBe('error');
    expect(errAcc.errorMessage).toBe('quota exceeded');

    const failResAcc = new AntigravityStreamAccumulator('init-fail');
    failResAcc.consumeEvent({
      event: 'result',
      result: { status: 'FAILED', error: { message: 'permission denied' } },
    });
    expect(failResAcc.stopReason).toBe('error');
    expect(failResAcc.errorMessage).toBe('permission denied');
  });

  it('rejects with actionable login error when Antigravity CLI prints auth prompt and exits 0', async () => {
    const { binPath, cwd } = createMockCliScript(
      'agy-auth-prompt',
      `process.stdout.write('Opening authentication page in your browser. Do you want to continue? [Y/n]: ');`,
    );
    const adapter = new AntigravityCliAdapter({
      binary: binPath,
      mode: 'accept-edits',
      extraArgs: [],
    });

    await expect(
      adapter.run({
        cwd,
        externalSessionId: 'agy-1',
        prompt: '你好',
        isNewSession: true,
      }),
    ).rejects.toThrow(/登录认证.*agy/i);
  });

  it('rejects when Claude Code or Codex exits 0 without valid JSONL stream events', async () => {
    const claudeMock = createMockCliScript(
      'claude-no-json',
      `process.stdout.write('Please log in to Claude first\\n');`,
    );
    const claudeAdapter = new ClaudeCodeAdapter({
      binary: claudeMock.binPath,
      permissionMode: 'acceptEdits',
      extraArgs: [],
    });
    await expect(
      claudeAdapter.run({
        cwd: claudeMock.cwd,
        externalSessionId: 'c-1',
        prompt: 'hello',
        isNewSession: true,
      }),
    ).rejects.toThrow(/登录认证.*claude/i);

    const codexMock = createMockCliScript(
      'codex-no-json',
      `process.stderr.write('unexpected plain text output\\n');`,
    );
    const codexAdapter = new CodexAdapter({
      binary: codexMock.binPath,
      extraArgs: [],
    });
    await expect(
      codexAdapter.run({
        cwd: codexMock.cwd,
        externalSessionId: 'x-1',
        prompt: 'hello',
        isNewSession: true,
      }),
    ).rejects.toThrow(/未返回有效的流式 JSON 响应.*codex/i);
  });

  it('safely interpolates custom adapter template args without shell concatenation', () => {
    const args = interpolateTemplateArgs(['--cwd', '{{cwd}}', '--sid', '{{sessionId}}', '{{prompt}}'], {
      cwd: '/tmp/my dir',
      sessionId: 's-1',
      prompt: 'fix $(rm -rf /)',
      title: 't',
    });
    expect(args).toEqual(['--cwd', '/tmp/my dir', '--sid', 's-1', 'fix $(rm -rf /)']);

    const custom = new CustomAgentAdapter({ binary: '', runArgs: ['{{prompt}}'], attachArgs: [] });
    expect(() => custom.buildAttachSpec('/tmp', 's-1')).toThrow(/未配置自定义/);
  });

  it('resolves per-workspace adapter overrides via AdapterRegistry', () => {
    const cfg = AppConfigSchema.parse({
      agent: {
        default: 'claude-code',
        workspaceOverrides: {
          'legacy-repo': 'pi',
          'agy-repo': 'antigravity',
        },
      },
    });
    const registry = createAdapterRegistry(cfg);
    expect(registry.getDefault()).toBeInstanceOf(ClaudeCodeAdapter);
    expect(registry.get('codex')).toBeInstanceOf(CodexAdapter);
    expect(registry.getForWorkspace('other-repo').name).toBe('claude-code');
    expect(registry.getForWorkspace('legacy-repo').name).toBe('pi');
    expect(registry.getForWorkspace('agy-repo')).toBeInstanceOf(AntigravityCliAdapter);
    expect(registry.get('gemini-cli' as unknown as 'antigravity')).toBeInstanceOf(
      AntigravityCliAdapter,
    );
  });
});
