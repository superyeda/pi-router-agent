import { describe, expect, it } from 'vitest';
import { parsePiSlashCommand } from '../src/adapters/pi-command-parser.js';

describe('parsePiSlashCommand', () => {
  it('parses built-in RPC control commands', () => {
    expect(parsePiSlashCommand('/compact')).toEqual({ kind: 'compact' });
    expect(parsePiSlashCommand('/compact 保留接口签名')).toEqual({
      kind: 'compact',
      customInstructions: '保留接口签名',
    });
    expect(parsePiSlashCommand('/model openai/gpt-4o-mini')).toEqual({
      kind: 'set_model',
      provider: 'openai',
      modelId: 'gpt-4o-mini',
    });
    expect(parsePiSlashCommand('/model sonnet')).toEqual({
      kind: 'set_model',
      modelId: 'sonnet',
    });
    expect(parsePiSlashCommand('/thinking high')).toEqual({
      kind: 'set_thinking_level',
      level: 'high',
    });
    expect(parsePiSlashCommand('/name 支付重构')).toEqual({
      kind: 'set_session_name',
      name: '支付重构',
    });
    expect(parsePiSlashCommand('/clone')).toEqual({ kind: 'clone' });
    expect(parsePiSlashCommand('/export /tmp/out.html')).toEqual({
      kind: 'export_html',
      outputPath: '/tmp/out.html',
    });
    expect(parsePiSlashCommand('/stats')).toEqual({ kind: 'get_session_stats' });
    expect(parsePiSlashCommand('/session')).toEqual({ kind: 'get_session_stats' });
    expect(parsePiSlashCommand('/abort')).toEqual({ kind: 'abort' });
    expect(parsePiSlashCommand('/clear-queue')).toEqual({ kind: 'clear_queue' });
  });

  it('parses bash shortcut syntax (! and !!) and /bash', () => {
    expect(parsePiSlashCommand('!git status')).toEqual({
      kind: 'bash',
      command: 'git status',
      excludeFromContext: false,
    });
    expect(parsePiSlashCommand('!!ls -la')).toEqual({
      kind: 'bash',
      command: 'ls -la',
      excludeFromContext: true,
    });
    expect(parsePiSlashCommand('/bash pnpm test')).toEqual({
      kind: 'bash',
      command: 'pnpm test',
      excludeFromContext: false,
    });
  });

  it('returns tui_only hint for interactive-only commands and passes through skills/templates', () => {
    const tui = parsePiSlashCommand('/settings');
    expect(tui.kind).toBe('tui_only');
    if (tui.kind === 'tui_only') {
      expect(tui.hint).toContain('终端接管');
    }

    expect(parsePiSlashCommand('/skill:grill-me 梳理需求')).toEqual({
      kind: 'prompt',
      message: '/skill:grill-me 梳理需求',
    });
    expect(parsePiSlashCommand('/review concurrency')).toEqual({
      kind: 'prompt',
      message: '/review concurrency',
    });
    expect(parsePiSlashCommand('帮我修复鉴权逻辑')).toEqual({
      kind: 'prompt',
      message: '帮我修复鉴权逻辑',
    });
  });
});
