import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SYNC_ENV_PREFIXES = ['ROUTER_'];

const SYNC_ENV_ALLOWLIST = new Set([
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'ANTHROPIC_API_KEY',
  'DASHSCOPE_API_KEY',
  'DASHSCOPE_SYSTEMONE_URL',
  'OLLAMA_HOST',
  'OLLAMA_API_KEY',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
]);

function shouldSyncEnvKey(key: string): boolean {
  if (SYNC_ENV_ALLOWLIST.has(key)) return true;
  return SYNC_ENV_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function parseNullSeparatedEnv(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of raw.split('\0')) {
    if (!entry) continue;
    const eqIdx = entry.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = entry.slice(0, eqIdx);
    const val = entry.slice(eqIdx + 1);
    result[key] = val;
  }
  return result;
}

/**
 * GUI 启动的 Electron 进程不会继承用户交互式 Shell 的 PATH 与密钥环境变量。
 * 启动时从用户登录 Shell 同步 PATH、API Key 环境变量及代理设置，并补充常见 CLI 安装目录。
 */
export function hydrateShellEnvironment(): void {
  const entries = new Set<string>(
    (process.env.PATH ?? '').split(path.delimiter).filter(Boolean),
  );

  if (process.platform === 'darwin' || process.platform === 'linux') {
    const userShell =
      process.env.SHELL && fs.existsSync(process.env.SHELL)
        ? process.env.SHELL
        : process.platform === 'darwin'
          ? '/bin/zsh'
          : '/bin/sh';

    try {
      const shellEnvRaw = execFileSync(userShell, ['-ilc', 'env -0'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2000,
      });

      const parsed = parseNullSeparatedEnv(shellEnvRaw);
      if (parsed.PATH) {
        for (const p of parsed.PATH.split(path.delimiter)) {
          if (p) entries.add(p);
        }
      }
      for (const [key, val] of Object.entries(parsed)) {
        if (shouldSyncEnvKey(key) && !process.env[key] && val) {
          process.env[key] = val;
        }
      }
    } catch {
      // 回退仅同步 PATH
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
    }
  }

  const home = os.homedir();
  const fallbackDirs =
    process.platform === 'win32'
      ? [
          path.join(home, 'AppData', 'Roaming', 'npm'),
          path.join(home, '.local', 'bin'),
        ]
      : [
          path.join(home, '.local', 'bin'),
          path.join(home, '.npm-global', 'bin'),
          path.join(home, '.pnpm-global', 'bin'),
          path.join(home, '.volta', 'bin'),
          path.join(home, '.nvm', 'current', 'bin'),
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

export function hydrateMacOsPath(): void {
  hydrateShellEnvironment();
}
