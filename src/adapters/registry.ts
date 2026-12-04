import { type AgentType, type AppConfig, BUILTIN_AGENT_TYPES } from '../config/config.js';
import { AntigravityCliAdapter } from './antigravity-adapter.js';
import { ClaudeCodeAdapter } from './claude-code-adapter.js';
import { CodexAdapter } from './codex-adapter.js';
import { CustomAgentAdapter } from './custom-adapter.js';
import { PiAdapter } from './pi-adapter.js';
import type { AgentAdapter, AgentAdapterName } from './types.js';

export interface DetectedAgentInfo {
  name: AgentAdapterName;
  displayName: string;
  binary: string;
  installed: boolean;
  detail: string;
  isDefault: boolean;
}

export class AdapterRegistry {
  private readonly map: Map<AgentAdapterName, AgentAdapter>;
  private readonly defaultName: AgentAdapterName;
  private readonly overrides: Record<string, AgentAdapterName>;

  constructor(config: AppConfig) {
    this.defaultName = config.agent.default;
    this.overrides = { ...config.agent.workspaceOverrides };
    this.map = new Map<AgentAdapterName, AgentAdapter>([
      ['pi', new PiAdapter(config.pi)],
      ['claude-code', new ClaudeCodeAdapter(config.agent.claudeCode)],
      ['codex', new CodexAdapter(config.agent.codex)],
      ['antigravity', new AntigravityCliAdapter(config.agent.antigravity)],
      ['custom', new CustomAgentAdapter(config.agent.custom)],
    ]);
  }

  getDefault(): AgentAdapter {
    return this.get(this.defaultName);
  }

  get(name?: AgentAdapterName): AgentAdapter {
    const normalized = (name as string) === 'gemini-cli' ? 'antigravity' : name;
    if (normalized && this.map.has(normalized)) {
      return this.map.get(normalized)!;
    }
    return this.map.get(this.defaultName) ?? this.map.get('pi')!;
  }

  getForWorkspace(workspaceId: string): AgentAdapter {
    const override = this.overrides[workspaceId];
    return this.get(override ?? this.defaultName);
  }

  list(): AgentAdapter[] {
    return BUILTIN_AGENT_TYPES.map((name) => this.map.get(name)!);
  }

  async disposeAll(): Promise<void> {
    await Promise.allSettled(
      this.list().map((adapter) => Promise.resolve(adapter.dispose?.())),
    );
  }
}

export function createAdapterRegistry(config: AppConfig): AdapterRegistry {
  return new AdapterRegistry(config);
}

function getBinaryForAgent(config: AppConfig, name: AgentType): string {
  switch (name) {
    case 'pi':
      return config.pi.binary;
    case 'claude-code':
      return config.agent.claudeCode.binary;
    case 'codex':
      return config.agent.codex.binary;
    case 'antigravity':
      return config.agent.antigravity.binary;
    case 'custom':
      return config.agent.custom.binary;
  }
}

export async function detectInstalledAgents(config: AppConfig): Promise<DetectedAgentInfo[]> {
  const registry = createAdapterRegistry(config);
  const adapters = registry.list();

  return Promise.all(
    adapters.map(async (adapter) => {
      const health = await adapter.healthCheck();
      return {
        name: adapter.name,
        displayName: adapter.displayName ?? adapter.name,
        binary: getBinaryForAgent(config, adapter.name),
        installed: health.ok,
        detail: health.detail,
        isDefault: config.agent.default === adapter.name,
      };
    }),
  );
}
