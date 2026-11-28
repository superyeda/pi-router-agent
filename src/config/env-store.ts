import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;

export const KNOWN_SECRET_ENV_KEYS = [
  'ROUTER_LLM_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'ANTHROPIC_API_KEY',
  'DASHSCOPE_API_KEY',
  'OLLAMA_API_KEY',
] as const;

function resolveDefaultHomeDir(): string {
  return process.env.ROUTER_AGENT_HOME || path.join(os.homedir(), '.router-agent');
}

export function getEnvFilePath(homeDir?: string): string {
  return path.join(homeDir ?? resolveDefaultHomeDir(), '.env');
}

export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;

    const rawKey = trimmed.slice(0, eqIndex).replace(/^export\s+/, '').trim();
    if (!ENV_KEY_PATTERN.test(rawKey)) continue;

    let rawVal = trimmed.slice(eqIndex + 1).trim();
    if (
      (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2)
    ) {
      const quote = rawVal[0];
      rawVal = rawVal.slice(1, -1);
      if (quote === '"') {
        rawVal = rawVal
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
    }
    result[rawKey] = rawVal;
  }
  return result;
}

function formatDotEnvValue(value: string): string {
  if (/[\s#"'\n\r\\]/.test(value)) {
    const escaped = value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r');
    return `"${escaped}"`;
  }
  return value;
}

export function readDotEnvMap(envPath = getEnvFilePath()): Record<string, string> {
  if (!fs.existsSync(envPath)) return {};
  try {
    return parseDotEnv(fs.readFileSync(envPath, 'utf-8'));
  } catch {
    return {};
  }
}

export function loadDotEnvIntoProcess(envPath?: string): Record<string, string> {
  if (!envPath && process.env.VITEST) {
    return {};
  }
  const target = envPath ?? getEnvFilePath();
  const parsed = readDotEnvMap(target);
  for (const [key, val] of Object.entries(parsed)) {
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
  return parsed;
}

export function saveSecretEnvVars(
  updates: Record<string, string | null>,
  envPath = getEnvFilePath(),
): void {
  const existing = readDotEnvMap(envPath);

  for (const [key, value] of Object.entries(updates)) {
    if (!ENV_KEY_PATTERN.test(key)) {
      throw new Error(`无效的环境变量名: ${key}`);
    }
    if (value === null || value.trim() === '') {
      delete existing[key];
      delete process.env[key];
    } else {
      const clean = value.trim();
      existing[key] = clean;
      process.env[key] = clean;
    }
  }

  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  const lines = Object.entries(existing)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, val]) => `${key}=${formatDotEnvValue(val)}`);

  const content = lines.length > 0 ? `${lines.join('\n')}\n` : '';
  fs.writeFileSync(envPath, content, { encoding: 'utf-8', mode: 0o600 });
  try {
    fs.chmodSync(envPath, 0o600);
  } catch {
    // Windows 等不支持 POSIX 权限位的平台忽略 chmod 错误
  }
}

export function maskSecret(secret?: string | null): string {
  const trimmed = secret?.trim() ?? '';
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export interface SecretEnvStatusItem {
  configured: boolean;
  masked: string;
  source: 'env' | 'dotenv' | 'none';
}

export function readSecretEnvStatus(
  keys: readonly string[],
  envPath = getEnvFilePath(),
): Record<string, SecretEnvStatusItem> {
  const dotenvMap = readDotEnvMap(envPath);
  const status: Record<string, SecretEnvStatusItem> = {};

  for (const key of keys) {
    const dotenvVal = dotenvMap[key]?.trim() ?? '';
    const procVal = process.env[key]?.trim() ?? '';

    if (procVal) {
      const source = dotenvVal && procVal === dotenvVal ? 'dotenv' : 'env';
      status[key] = {
        configured: true,
        masked: maskSecret(procVal),
        source,
      };
    } else if (dotenvVal) {
      status[key] = {
        configured: true,
        masked: maskSecret(dotenvVal),
        source: 'dotenv',
      };
    } else {
      status[key] = {
        configured: false,
        masked: '',
        source: 'none',
      };
    }
  }

  return status;
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractApiKeyFromAuthEntry(entry: unknown): string | null {
  if (typeof entry === 'string') {
    return entry.trim() || null;
  }
  if (!entry || typeof entry !== 'object') return null;
  const obj = entry as Record<string, unknown>;
  for (const field of ['key', 'apiKey', 'token', 'accessToken']) {
    const val = obj[field];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return null;
}

export interface DiscoveredPiCredentials {
  provider: string;
  baseUrl: string | null;
  apiKey: string | null;
  model: string | null;
}

/**
 * 从本机 ~/.pi/agent/{settings,models,auth}.json 中自动发现任意已配置 Provider 凭据。
 * 优先匹配 settings.defaultProvider，其次遍历 auth.json 中的有效 Provider。
 */
export function discoverPiCredentials(): DiscoveredPiCredentials | null {
  if (process.env.VITEST || process.env.ROUTER_DISABLE_PI_CREDENTIALS === '1') {
    return null;
  }

  const piDir = path.join(os.homedir(), '.pi', 'agent');
  const settingsCfg = readJsonSafe(path.join(piDir, 'settings.json'));
  const modelsCfg = readJsonSafe(path.join(piDir, 'models.json'));
  const authCfg = readJsonSafe(path.join(piDir, 'auth.json'));

  if (!authCfg && !modelsCfg) return null;

  const providersMap =
    modelsCfg?.providers && typeof modelsCfg.providers === 'object'
      ? (modelsCfg.providers as Record<string, unknown>)
      : {};

  const defaultProvider =
    typeof settingsCfg?.defaultProvider === 'string' ? settingsCfg.defaultProvider.trim() : '';
  const defaultModel =
    typeof settingsCfg?.defaultModel === 'string' ? settingsCfg.defaultModel.trim() : null;

  const candidateProviders: string[] = [];
  if (defaultProvider) candidateProviders.push(defaultProvider);
  if (authCfg) {
    for (const key of Object.keys(authCfg)) {
      if (!candidateProviders.includes(key)) {
        candidateProviders.push(key);
      }
    }
  }

  for (const provider of candidateProviders) {
    const apiKey = authCfg ? extractApiKeyFromAuthEntry(authCfg[provider]) : null;
    const providerModelCfg = providersMap[provider] as { baseUrl?: unknown } | undefined;
    const baseUrl =
      typeof providerModelCfg?.baseUrl === 'string' && providerModelCfg.baseUrl.trim()
        ? providerModelCfg.baseUrl.trim()
        : null;

    if (apiKey || baseUrl) {
      return {
        provider,
        baseUrl,
        apiKey,
        model: provider === defaultProvider ? defaultModel : null,
      };
    }
  }

  return null;
}
