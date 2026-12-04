import { type AdapterRegistry, createAdapterRegistry } from '../adapters/registry.js';
import type { AgentAdapter } from '../adapters/types.js';
import { type AppConfig, getConfigPath, loadConfig } from '../config/config.js';
import { createRouterLlmClient, type RouterLlmClient } from '../router/llm-client.js';
import { AuditRepo } from '../store/audit-repo.js';
import { openDatabase, type RouterDb } from '../store/db.js';
import { JobRepo } from '../store/job-repo.js';
import { RouterMetricsRepo } from '../store/router-metrics-repo.js';
import { SessionRepo } from '../store/session-repo.js';
import { WorkspaceRepo } from '../store/workspace-repo.js';
import { RouterDispatcher } from './dispatcher.js';

export interface RouterRuntime {
  config: AppConfig;
  configPath: string;
  db: RouterDb;
  workspaceRepo: WorkspaceRepo;
  sessionRepo: SessionRepo;
  auditRepo: AuditRepo;
  jobRepo: JobRepo;
  routerMetricsRepo: RouterMetricsRepo;
  llmClient: RouterLlmClient;
  adapters: AdapterRegistry;
  adapter: AgentAdapter;
  dispatcher: RouterDispatcher;
  reloadConfig(nextConfig?: AppConfig): AppConfig;
  close(): void;
}

export interface CreateRuntimeOptions {
  configPath?: string;
  dbPath?: string;
}

export function createRuntime(options?: CreateRuntimeOptions): RouterRuntime {
  const configPath = options?.configPath ?? getConfigPath();
  const config = loadConfig(configPath);
  const db = openDatabase(options?.dbPath);
  const workspaceRepo = new WorkspaceRepo(db);
  const sessionRepo = new SessionRepo(db);
  const auditRepo = new AuditRepo(db);
  const jobRepo = new JobRepo(db);
  const routerMetricsRepo = new RouterMetricsRepo(db);
  let llmClient = createRouterLlmClient(config);
  let adapters = createAdapterRegistry(config);
  let adapter = adapters.getDefault();
  const dispatcher = new RouterDispatcher(
    config,
    workspaceRepo,
    sessionRepo,
    auditRepo,
    llmClient,
    adapters,
    routerMetricsRepo,
    configPath,
  );

  const runtime: RouterRuntime = {
    config,
    configPath,
    db,
    workspaceRepo,
    sessionRepo,
    auditRepo,
    jobRepo,
    routerMetricsRepo,
    get llmClient() {
      return llmClient;
    },
    get adapters() {
      return adapters;
    },
    get adapter() {
      return adapter;
    },
    dispatcher,
    reloadConfig(nextConfig?: AppConfig): AppConfig {
      const reloaded = nextConfig ?? loadConfig(configPath);
      Object.assign(config, reloaded);
      const prevAdapters = adapters;
      void prevAdapters.disposeAll();
      llmClient = createRouterLlmClient(config);
      adapters = createAdapterRegistry(config);
      adapter = adapters.getDefault();
      dispatcher.reloadConfig(config, llmClient, adapters);
      return config;
    },
    close() {
      void adapters.disposeAll();
      db.close();
    },
  };

  return runtime;
}
