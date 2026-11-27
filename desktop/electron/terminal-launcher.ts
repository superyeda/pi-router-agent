import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { type AppConfig, buildPiAttachArgs } from 'pi-router-agent/core';

const execFileAsync = promisify(execFile);

export type SupportedTerminal = 'iTerm' | 'Warp' | 'Ghostty' | 'Terminal';

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildAttachShellCommand(
  piConfig: AppConfig['pi'],
  cwd: string,
  externalSessionId: string,
): string {
  const args = buildPiAttachArgs(piConfig, externalSessionId);
  const fullCmd = [piConfig.binary, ...args].map(shellQuote).join(' ');
  return `cd ${shellQuote(cwd)} && ${fullCmd}`;
}

export function detectPreferredTerminal(): SupportedTerminal {
  if (fs.existsSync('/Applications/iTerm.app')) return 'iTerm';
  if (fs.existsSync('/Applications/Warp.app')) return 'Warp';
  if (fs.existsSync('/Applications/Ghostty.app')) return 'Ghostty';
  return 'Terminal';
}

/**
 * 在 macOS 终端中安全拉起原生 pi 会话。
 * cwd 与 externalSessionId 必须来自 SQLite 校验过的记录，且所有参数经过 shellQuote 转义。
 */
export async function launchTerminalAttach(params: {
  piConfig: AppConfig['pi'];
  cwd: string;
  externalSessionId: string;
  terminal?: SupportedTerminal;
}): Promise<{ terminal: SupportedTerminal }> {
  const terminal = params.terminal ?? detectPreferredTerminal();
  const cmd = buildAttachShellCommand(params.piConfig, params.cwd, params.externalSessionId);
  const escapedCmd = escapeAppleScriptString(cmd);

  if (terminal === 'iTerm') {
    const script = [
      'tell application "iTerm"',
      '  activate',
      '  create window with default profile',
      `  tell current session of current window to write text "${escapedCmd}"`,
      'end tell',
    ].join('\n');
    await execFileAsync('osascript', ['-e', script]);
    return { terminal };
  }

  // Terminal.app（以及 Warp / Ghostty 回退用系统 Terminal 执行精确命令以确保零丢参）
  const script = [
    'tell application "Terminal"',
    '  activate',
    `  do script "${escapedCmd}"`,
    'end tell',
  ].join('\n');
  await execFileAsync('osascript', ['-e', script]);
  return { terminal: 'Terminal' };
}
