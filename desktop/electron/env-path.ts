import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * macOS GUI 启动的 Electron 进程不会继承用户交互式 Shell 的 PATH，
 * 启动时补全登录 Shell 的 PATH 及常见 CLI 目录，保证能找到 pi 与 node。
 */
export function hydrateMacOsPath(): void {
  if (process.platform !== 'darwin') return;

  const entries = new Set<string>(
    (process.env.PATH ?? '').split(path.delimiter).filter(Boolean),
  );

  // 1. 尝试从用户默认登录 Shell 读取完整 PATH（限时 2s，避免阻塞启动）
  const userShell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh';
  try {
    const shellPath = execFileSync(userShell, ['-ilc', 'printf "%s" "$PATH"'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim();

    if (shellPath) {
      for (const p of shellPath.split(path.delimiter)) {
        if (p) entries.add(p);
      }
    }
  } catch {
    // 忽略读取失败，继续用常见目录兜底
  }

  // 2. 常见开发工具与 pi CLI 目录兜底
  const home = os.homedir();
  const fallbackDirs = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.pnpm-global', 'bin'),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];

  for (const dir of fallbackDirs) {
    if (fs.existsSync(dir)) {
      entries.add(dir);
    }
  }

  process.env.PATH = Array.from(entries).join(path.delimiter);
}
