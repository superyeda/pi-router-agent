import { PiAdapter } from '../adapters/pi-adapter.js';
import { type AppConfig, loadConfig } from '../config/config.js';
import { createRouterLlmClient, type RouterLlmClient } from '../router/llm-client.js';
import { AuditRepo } from '../store/audit-repo.js';
import { openDatabase, type RouterDb } from '../store/db.js';
import { JobRepo } from '../store/job-repo.js';
import { SessionRepo } from '../store/session-repo.js';
import { WorkspaceRepo } from '../store/workspace-repo.js';
import { RouterDispatcher } from './dispatcher.js';

export interface RouterRuntime {
  config: AppConfig;
  db: RouterDb;
  workspaceRepo: WorkspaceRepo;
  sessionRepo: SessionRepo;
  auditRepo: AuditRepo;
  jobRepo: JobRepo;
  llmClient: RouterLlmClient;
  adapter: PiAdapter;
  dispatcher: RouterDispatcher;
  close(): void;
}

export interface CreateRuntimeOptions {
  configPath?: string;
  dbPath?: string;
}

export function createRuntime(options?: CreateRuntimeOptions): RouterRuntime {
  const config = loadConfig(options?.configPath);
  const db = openDatabase(options?.dbPath);
  const workspaceRepo = new WorkspaceRepo(db);
  const sessionRepo = new SessionRepo(db);
  const auditRepo = new AuditRepo(db);
  const jobRepo = new JobRepo(db);
  const llmClient = createRouterLlmClient(config);
  const adapter = new PiAdapter(config.pi);
  const dispatcher = new RouterDispatcher(
    config,
    workspaceRepo,
    sessionRepo,
    auditRepo,
    llmClient,
    adapter,
  );

  return {
    config,
    db,
    workspaceRepo,
    sessionRepo,
    auditRepo,
    jobRepo,
    llmClient,
    adapter,
    dispatcher,
    close() {
      db.close();
    },
  };
}
