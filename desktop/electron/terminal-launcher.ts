import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import {
  type AgentAttachSpec,
  buildPiAttachArgs,
} from 'pi-router-agent/core';

const execFileAsync = promisify(execFile);

export type SupportedTerminal =
  | 'iTerm'
  | 'Warp'
  | 'Ghostty'
  | 'Terminal'
  | 'WindowsTerminal'
  | 'cmd'
  | 'kitty'
  | 'alacritty'
  | 'gnome-terminal'
  | 'konsole'
  | 'x-terminal-emulator';

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildAttachShellCommand(spec: AgentAttachSpec): string;
export function buildAttachShellCommand(
  piConfig: Parameters<typeof buildPiAttachArgs>[0],
  cwd: string,
  externalSessionId: string,
): string;
export function buildAttachShellCommand(
  specOrPiConfig: AgentAttachSpec | Parameters<typeof buildPiAttachArgs>[0],
  cwd?: string,
  externalSessionId?: string,
): string {
  const spec: AgentAttachSpec =
    'binary' in specOrPiConfig && 'args' in specOrPiConfig && 'cwd' in specOrPiConfig
      ? specOrPiConfig
      : {
          binary: specOrPiConfig.binary,
          args: buildPiAttachArgs(specOrPiConfig, externalSessionId!),
          cwd: cwd!,
        };
  const fullCmd = [spec.binary, ...spec.args].map(shellQuote).join(' ');
  return `cd ${shellQuote(spec.cwd)} && ${fullCmd}`;
}

function commandExistsOnUnix(bin: string): boolean {
  const pathEntries = (process.env.PATH ?? '').split(':').filter(Boolean);
  return pathEntries.some((dir) => fs.existsSync(`${dir}/${bin}`));
}

export function detectPreferredTerminal(): SupportedTerminal {
  if (process.platform === 'darwin') {
    if (fs.existsSync('/Applications/iTerm.app')) return 'iTerm';
    if (fs.existsSync('/Applications/Warp.app')) return 'Warp';
    if (fs.existsSync('/Applications/Ghostty.app')) return 'Ghostty';
    return 'Terminal';
  }
  if (process.platform === 'win32') {
    return commandExistsOnUnix('wt.exe') ? 'WindowsTerminal' : 'cmd';
  }
  for (const candidate of [
    'kitty',
    'alacritty',
    'gnome-terminal',
    'konsole',
    'x-terminal-emulator',
  ] as const) {
    if (commandExistsOnUnix(candidate)) return candidate;
  }
  return 'x-terminal-emulator';
}

/**
 * 在本地终端中安全拉起原生 Agent 会话。
 * cwd 与 externalSessionId 来自 SQLite 校验过的记录，且所有参数经过 shellQuote 转义。
 */
export async function launchTerminalAttach(params: {
  spec?: AgentAttachSpec;
  piConfig?: Parameters<typeof buildPiAttachArgs>[0];
  cwd?: string;
  externalSessionId?: string;
  terminal?: SupportedTerminal;
}): Promise<{ terminal: SupportedTerminal }> {
  const spec: AgentAttachSpec = params.spec ?? {
    binary: params.piConfig!.binary,
    args: buildPiAttachArgs(params.piConfig!, params.externalSessionId!),
    cwd: params.cwd!,
  };

  const terminal = params.terminal ?? detectPreferredTerminal();

  if (process.platform === 'darwin') {
    const cmd = buildAttachShellCommand(spec);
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

    const script = [
      'tell application "Terminal"',
      '  activate',
      `  do script "${escapedCmd}"`,
      'end tell',
    ].join('\n');
    await execFileAsync('osascript', ['-e', script]);
    return { terminal: 'Terminal' };
  }

  if (process.platform === 'win32') {
    if (terminal === 'WindowsTerminal') {
      await execFileAsync('wt.exe', ['-d', spec.cwd, spec.binary, ...spec.args]);
      return { terminal: 'WindowsTerminal' };
    }
    const winCmd = [spec.binary, ...spec.args].join(' ');
    await execFileAsync('cmd.exe', ['/c', 'start', 'cmd.exe', '/k', `cd /d "${spec.cwd}" && ${winCmd}`]);
    return { terminal: 'cmd' };
  }

  // Linux 常见终端模拟器
  if (terminal === 'gnome-terminal') {
    await execFileAsync('gnome-terminal', [
      '--working-directory',
      spec.cwd,
      '--',
      spec.binary,
      ...spec.args,
    ]);
    return { terminal };
  }
  if (terminal === 'konsole') {
    await execFileAsync('konsole', ['--workdir', spec.cwd, '-e', spec.binary, ...spec.args]);
    return { terminal };
  }
  if (terminal === 'kitty') {
    await execFileAsync('kitty', ['--directory', spec.cwd, spec.binary, ...spec.args]);
    return { terminal };
  }
  if (terminal === 'alacritty') {
    await execFileAsync('alacritty', ['--working-directory', spec.cwd, '-e', spec.binary, ...spec.args]);
    return { terminal };
  }

  const shellCmd = buildAttachShellCommand(spec);
  await execFileAsync('x-terminal-emulator', ['-e', 'sh', '-lc', `${shellCmd}; exec sh`]);
  return { terminal: 'x-terminal-emulator' };
}
