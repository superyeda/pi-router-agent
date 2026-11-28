import { describe, expect, it } from 'vitest';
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
  buildGeminiAttachArgs,
  buildGeminiRunArgs,
  GeminiCliAdapter,
  GeminiStreamAccumulator,
} from '../src/adapters/gemini-cli-adapter.js';
import { createAdapterRegistry } from '../src/adapters/registry.js';
import { AppConfigSchema } from '../src/config/config.js';

describe('Multi-Agent Adapters (Claude Code / Codex / Gemini CLI / Custom)', () => {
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

  it('builds Gemini CLI args and parses stream-json events', () => {
    const cfg = AppConfigSchema.parse({}).agent.geminiCli;
    expect(buildGeminiRunArgs(cfg, {
      cwd: '/tmp/app',
      externalSessionId: 'init-id',
      prompt: '检查性能',
      isNewSession: true,
    })).toEqual(['-o', 'stream-json', '--approval-mode', 'auto_edit', '-p', '检查性能']);

    expect(buildGeminiRunArgs(cfg, {
      cwd: '/tmp/app',
      externalSessionId: 'gem-sess-1',
      prompt: '继续',
      isNewSession: false,
    })).toEqual([
      '-o',
      'stream-json',
      '--approval-mode',
      'auto_edit',
      '--resume',
      'gem-sess-1',
      '-p',
      '继续',
    ]);

    expect(buildGeminiAttachArgs(cfg, 'gem-sess-1')).toEqual(['--resume', 'gem-sess-1']);

    const acc = new GeminiStreamAccumulator('init');
    acc.consumeEvent({ type: 'init', session_id: 'gem-real-1' });
    acc.consumeEvent({
      type: 'tool_use',
      tool_id: 't1',
      tool_name: 'read_file',
      parameters: { file_path: 'README.md' },
    });
    acc.consumeEvent({ type: 'tool_result', tool_id: 't1', status: 'success' });
    acc.consumeEvent({ type: 'message', role: 'assistant', content: '已完成检查', delta: true });

    const res = acc.toResult();
    expect(res.externalSessionId).toBe('gem-real-1');
    expect(res.observedFiles).toEqual(['README.md']);
    expect(res.assistantReply).toBe('已完成检查');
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
          'gemini-repo': 'gemini-cli',
        },
      },
    });
    const registry = createAdapterRegistry(cfg);
    expect(registry.getDefault()).toBeInstanceOf(ClaudeCodeAdapter);
    expect(registry.get('codex')).toBeInstanceOf(CodexAdapter);
    expect(registry.getForWorkspace('other-repo').name).toBe('claude-code');
    expect(registry.getForWorkspace('legacy-repo').name).toBe('pi');
    expect(registry.getForWorkspace('gemini-repo')).toBeInstanceOf(GeminiCliAdapter);
  });
});
