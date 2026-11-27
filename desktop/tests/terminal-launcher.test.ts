import { describe, expect, it } from 'vitest';
import { parseJobLogText } from '../electron/log-parser.js';
import {
  buildAttachShellCommand,
  escapeAppleScriptString,
  shellQuote,
} from '../electron/terminal-launcher.js';

describe('terminal-launcher & log-parser', () => {
  it('safely quotes shell arguments containing spaces and quotes', () => {
    expect(shellQuote("/Users/me/My App's Dir")).toBe("'/Users/me/My App'\\''s Dir'");
    expect(escapeAppleScriptString('echo "hello" \\ world')).toBe('echo \\"hello\\" \\\\ world');

    const cmd = buildAttachShellCommand(
      { binary: 'pi', extraArgs: [] },
      '/Users/ddd/Desktop/ai tools/demo',
      'sess-uuid-123',
    );
    expect(cmd).toBe(
      "cd '/Users/ddd/Desktop/ai tools/demo' && 'pi' '--session-id' 'sess-uuid-123'",
    );
  });

  it('parses structured tool steps and markdown reply from job log text', () => {
    const raw = [
      '=== Job j01 | #s01 (demo-app) ===',
      'Prompt: 检查登录接口',
      '',
      '▸ [read] src/auth.ts',
      '▸ [bash] pnpm test',
      '✗ [bash] failed',
      '这是最终的 Markdown 回复内容。',
      '',
      '```ts',
      'console.log("ok");',
      '```',
      '',
      '=== Completed (1420ms) ===',
    ].join('\n');

    const parsed = parseJobLogText('j01', raw);
    expect(parsed.prompt).toBe('检查登录接口');
    expect(parsed.tools).toHaveLength(2);
    expect(parsed.tools[0]?.toolName).toBe('read');
    expect(parsed.tools[0]?.status).toBe('done');
    expect(parsed.tools[1]?.toolName).toBe('bash');
    expect(parsed.tools[1]?.status).toBe('error');
    expect(parsed.reply).toContain('console.log("ok")');
    expect(parsed.completedBanner).toBe('Completed (1420ms)');
  });
});
