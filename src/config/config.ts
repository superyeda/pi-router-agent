import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const RouterLlmConfigSchema = z.object({
  provider: z.enum(['auto', 'openai', 'gemini', 'anthropic', 'pi']).default('auto'),
  model: z.string().min(1).optional(),
  thinking: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
  baseUrl: z.string().url().optional(),
  timeoutMs: z.number().int().positive().default(30_000),
});

export const PiConfigSchema = z.object({
  binary: z.string().min(1).default('pi'),
  model: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  thinking: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
  sessionDir: z.string().min(1).optional(),
  extraArgs: z.array(z.string()).default([]),
});

export const RoutingPolicySchema = z.object({
  autoExecuteThreshold: z.number().min(0).max(1).default(0.8),
  carryOverTurnLimit: z.number().int().positive().default(12),
  maxWorkspacesInPrompt: z.number().int().positive().default(20),
  maxSessionsPerWorkspace: z.number().int().positive().default(5),
  maxTotalSessionsInPrompt: z.number().int().positive().default(15),
  scanCacheTtlMs: z.number().int().nonnegative().default(5 * 60 * 1000),
  staleSessionDays: z.number().positive().default(7),
});

export const AppConfigSchema = z.object({
  workspaceRoots: z.array(z.string().min(1)).default(() => [
    path.join(os.homedir(), 'Desktop', 'ai-tools'),
  ]),
  extraWorkspaces: z.array(z.string().min(1)).default([]),
  ignoreDirs: z.array(z.string().min(1)).default([
    'node_modules',
    '.git',
    'dist',
    'build',
    '.next',
    '.venv',
    '__pycache__',
  ]),
  routerLlm: RouterLlmConfigSchema.default({}),
  pi: PiConfigSchema.default({}),
  routing: RoutingPolicySchema.default({}),
});

export type AppConfig = z.infer<typeof AppConfigSchema>;

export function getHomeDir(): string {
  return process.env.ROUTER_AGENT_HOME || path.join(os.homedir(), '.router-agent');
}

export function getConfigPath(): string {
  return path.join(getHomeDir(), 'config.json');
}

export function getDbPath(): string {
  return path.join(getHomeDir(), 'state.db');
}

export function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function loadConfig(configPath = getConfigPath()): AppConfig {
  let raw: unknown = {};

  if (fs.existsSync(configPath)) {
    const content = fs.readFileSync(configPath, 'utf-8');
    try {
      raw = JSON.parse(content);
    } catch (err) {
      throw new Error(
        `配置文件 JSON 解析失败 (${configPath}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const parsed = AppConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`配置文件校验失败 (${configPath}): ${parsed.error.message}`);
  }

  const config = parsed.data;

  // 允许环境变量覆盖常用路由模型设置（不将密钥写入配置文件）
  if (process.env.ROUTER_LLM_PROVIDER) {
    const providerCheck = RouterLlmConfigSchema.shape.provider.safeParse(
      process.env.ROUTER_LLM_PROVIDER,
    );
    if (!providerCheck.success) {
      throw new Error(`无效的环境变量 ROUTER_LLM_PROVIDER: ${process.env.ROUTER_LLM_PROVIDER}`);
    }
    config.routerLlm.provider = providerCheck.data;
  }
  if (process.env.ROUTER_LLM_MODEL) {
    config.routerLlm.model = process.env.ROUTER_LLM_MODEL;
  }
  if (process.env.ROUTER_LLM_BASE_URL) {
    config.routerLlm.baseUrl = process.env.ROUTER_LLM_BASE_URL;
  }
  if (process.env.ROUTER_WORKSPACE_ROOTS) {
    config.workspaceRoots = process.env.ROUTER_WORKSPACE_ROOTS.split(path.delimiter)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  config.workspaceRoots = config.workspaceRoots.map(expandHome);
  config.extraWorkspaces = config.extraWorkspaces.map(expandHome);
  if (config.pi.sessionDir) {
    config.pi.sessionDir = expandHome(config.pi.sessionDir);
  }

  return config;
}

export function saveConfig(config: AppConfig, configPath = getConfigPath()): void {
  const validated = AppConfigSchema.parse(config);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf-8');
}
