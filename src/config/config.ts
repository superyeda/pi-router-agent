import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { loadDotEnvIntoProcess } from './env-store.js';

export const BUILTIN_AGENT_TYPES = ['pi', 'claude-code', 'codex', 'antigravity', 'custom'] as const;
export type AgentType = (typeof BUILTIN_AGENT_TYPES)[number];

export const RouterLlmConfigSchema = z.object({
  provider: z.enum(['auto', 'openai', 'gemini', 'anthropic', 'ollama', 'pi']).default('auto'),
  model: z.string().min(1).optional(),
  thinking: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).default('off'),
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
  approveProjectResources: z.boolean().default(true),
  rpcIdleTimeoutMs: z.number().int().nonnegative().default(180_000),
});

export const ClaudeCodeConfigSchema = z.object({
  binary: z.string().min(1).default('claude'),
  model: z.string().min(1).optional(),
  permissionMode: z
    .enum(['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions', 'plan'])
    .default('acceptEdits'),
  extraArgs: z.array(z.string()).default([]),
});

export const CodexConfigSchema = z.object({
  binary: z.string().min(1).default('codex'),
  model: z.string().min(1).optional(),
  sandbox: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional(),
  extraArgs: z.array(z.string()).default([]),
});

export const AntigravityCliConfigSchema = z.object({
  binary: z.string().min(1).default('agy'),
  model: z.string().min(1).optional(),
  mode: z.enum(['accept-edits', 'auto', 'plan', 'bypass']).default('accept-edits'),
  extraArgs: z.array(z.string()).default([]),
});

export const CustomAgentConfigSchema = z.object({
  binary: z.string().default(''),
  runArgs: z.array(z.string()).default(['{{prompt}}']),
  attachArgs: z.array(z.string()).default([]),
});

export const AgentConfigSchema = z.object({
  default: z.enum(BUILTIN_AGENT_TYPES).default('pi'),
  workspaceOverrides: z.record(z.string(), z.enum(BUILTIN_AGENT_TYPES)).default({}),
  claudeCode: ClaudeCodeConfigSchema.default({}),
  codex: CodexConfigSchema.default({}),
  antigravity: AntigravityCliConfigSchema.default({}),
  custom: CustomAgentConfigSchema.default({}),
});

export const DesktopConfigSchema = z.object({
  quickLaunchShortcut: z.string().min(1).default('CommandOrControl+Shift+R'),
  preferredTerminal: z.string().min(1).optional(),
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

export const DecisionFastPathConfigSchema = z.object({
  maxAmbiguityProb: z.number().min(0).max(1).default(0.25),
  minWorkspaceConfidence: z.number().min(0).max(1).default(0.82),
  minWorkspaceMargin: z.number().min(0).max(1).default(0.75),
  minReuseSessionConfidence: z.number().min(0).max(1).default(0.5),
  minNewSessionConfidence: z.number().min(0).max(1).default(0.65),
  minMultiSessionNewConfidence: z.number().min(0).max(1).default(0.9),
  allowSemanticNewWithoutAnchor: z.boolean().default(true),
  semanticNewMinWorkspaceConfidence: z.number().min(0).max(1).default(0.95),
  semanticNewMinWorkspaceMargin: z.number().min(0).max(1).default(0.94),
  semanticNewMinSessionConfidence: z.number().min(0).max(1).default(0.85),
});

export const DecisionPreRouterConfigSchema = z.object({
  enabled: z.boolean().default(false),
  model: z.string().min(1).default('decision-model-preview'),
  baseUrl: z.string().url().optional(),
  timeoutMs: z.number().int().positive().default(5_000),
  topKWorkspacesForFallback: z.number().int().positive().default(5),
  fastPath: DecisionFastPathConfigSchema.default({}),
});

export const AppConfigSchema = z.object({
  workspaces: z.array(z.string().min(1)).default([]),
  routerLlm: RouterLlmConfigSchema.default({}),
  agent: AgentConfigSchema.default({}),
  pi: PiConfigSchema.default({}),
  desktop: DesktopConfigSchema.default({}),
  routing: RoutingPolicySchema.default({}),
  decisionPreRouter: DecisionPreRouterConfigSchema.default({}),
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

export function normalizeWorkspacePath(inputPath: string): string {
  return path.resolve(expandHome(inputPath.trim()));
}

function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const p of paths) {
    const normalized = normalizeWorkspacePath(p);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

export function loadConfig(configPath = getConfigPath()): AppConfig {
  const envPath = path.join(path.dirname(configPath), '.env');
  const isCustomOrNonTest = !process.env.VITEST || path.resolve(configPath) !== path.resolve(getConfigPath());
  if (isCustomOrNonTest && fs.existsSync(envPath)) {
    loadDotEnvIntoProcess(envPath);
  }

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

  // 兼容旧配置：迁移 extraWorkspaces，以及已由 Antigravity CLI 取代的 gemini-cli 配置
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
    if (record.workspaces === undefined && Array.isArray(record.extraWorkspaces)) {
      record.workspaces = record.extraWorkspaces;
    }
    if (record.agent && typeof record.agent === 'object' && !Array.isArray(record.agent)) {
      const agentRec: Record<string, unknown> = { ...(record.agent as Record<string, unknown>) };
      if (agentRec.default === 'gemini-cli') {
        agentRec.default = 'antigravity';
      }
      if (
        agentRec.workspaceOverrides &&
        typeof agentRec.workspaceOverrides === 'object' &&
        !Array.isArray(agentRec.workspaceOverrides)
      ) {
        const nextOverrides: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(agentRec.workspaceOverrides as Record<string, unknown>)) {
          nextOverrides[k] = v === 'gemini-cli' ? 'antigravity' : v;
        }
        agentRec.workspaceOverrides = nextOverrides;
      }
      if (
        agentRec.antigravity === undefined &&
        agentRec.geminiCli &&
        typeof agentRec.geminiCli === 'object' &&
        !Array.isArray(agentRec.geminiCli)
      ) {
        const legacy = agentRec.geminiCli as Record<string, unknown>;
        const mappedMode =
          legacy.approvalMode === 'yolo'
            ? 'bypass'
            : legacy.approvalMode === 'plan'
              ? 'plan'
              : 'accept-edits';
        agentRec.antigravity = {
          binary: 'agy',
          ...(typeof legacy.model === 'string' && legacy.model.trim() ? { model: legacy.model } : {}),
          mode: mappedMode,
          ...(Array.isArray(legacy.extraArgs) ? { extraArgs: legacy.extraArgs } : {}),
        };
      }
      record.agent = agentRec;
    }
    raw = record;
  }

  const parsed = AppConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`配置文件校验失败 (${configPath}): ${parsed.error.message}`);
  }

  const config = parsed.data;

  // 允许环境变量覆盖常用路由模型及默认 Agent 设置（不将密钥写入配置文件）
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
  if (process.env.ROUTER_LLM_THINKING) {
    const thinkingCheck = RouterLlmConfigSchema.shape.thinking.safeParse(
      process.env.ROUTER_LLM_THINKING,
    );
    if (!thinkingCheck.success) {
      throw new Error(`无效的环境变量 ROUTER_LLM_THINKING: ${process.env.ROUTER_LLM_THINKING}`);
    }
    config.routerLlm.thinking = thinkingCheck.data;
  }
  if (process.env.ROUTER_LLM_BASE_URL) {
    config.routerLlm.baseUrl = process.env.ROUTER_LLM_BASE_URL;
  }
  if (process.env.ROUTER_AGENT_TYPE) {
    const rawAgentType =
      process.env.ROUTER_AGENT_TYPE === 'gemini-cli'
        ? 'antigravity'
        : process.env.ROUTER_AGENT_TYPE;
    const agentCheck = AgentConfigSchema.shape.default.safeParse(rawAgentType);
    if (!agentCheck.success) {
      throw new Error(`无效的环境变量 ROUTER_AGENT_TYPE: ${process.env.ROUTER_AGENT_TYPE}`);
    }
    config.agent.default = agentCheck.data;
  }
  if (process.env.ROUTER_DECISION_PRE_ROUTER) {
    const rawFlag = process.env.ROUTER_DECISION_PRE_ROUTER.trim().toLowerCase();
    if (rawFlag === 'false' || rawFlag === '0' || rawFlag === 'off') {
      config.decisionPreRouter.enabled = false;
    } else if (rawFlag === 'true' || rawFlag === '1' || rawFlag === 'on') {
      config.decisionPreRouter.enabled = true;
    } else {
      throw new Error(
        `无效的环境变量 ROUTER_DECISION_PRE_ROUTER: ${process.env.ROUTER_DECISION_PRE_ROUTER}`,
      );
    }
  }
  if (process.env.ROUTER_WORKSPACES) {
    config.workspaces = process.env.ROUTER_WORKSPACES.split(path.delimiter)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  config.workspaces = dedupePaths(config.workspaces);
  if (config.pi.sessionDir) {
    config.pi.sessionDir = expandHome(config.pi.sessionDir);
  }

  return config;
}

export function saveConfig(config: AppConfig, configPath = getConfigPath()): void {
  const normalizedConfig: AppConfig = {
    ...config,
    workspaces: dedupePaths(config.workspaces),
  };
  const validated = AppConfigSchema.parse(normalizedConfig);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf-8');
}
