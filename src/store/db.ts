import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDbPath } from '../config/config.js';

export type RouterDb = DatabaseSync;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',
  tech_stack_json TEXT NOT NULL DEFAULT '[]',
  git_branch TEXT NOT NULL DEFAULT '',
  recent_commits_json TEXT NOT NULL DEFAULT '[]',
  recent_paths_json TEXT NOT NULL DEFAULT '[]',
  last_modified_at TEXT NOT NULL,
  scanned_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  external_session_id TEXT NOT NULL UNIQUE,
  adapter TEXT NOT NULL DEFAULT 'pi',
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  touched_modules_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  run_state TEXT NOT NULL DEFAULT 'idle',
  turn_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_workspace_active
  ON sessions(workspace_id, status, last_active_at DESC);

CREATE INDEX IF NOT EXISTS idx_sessions_last_active
  ON sessions(last_active_at DESC);

CREATE TABLE IF NOT EXISTS routing_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prompt TEXT NOT NULL,
  workspace_id TEXT,
  action TEXT NOT NULL,
  session_id TEXT,
  confidence REAL NOT NULL,
  reason TEXT NOT NULL,
  clarified INTEGER NOT NULL DEFAULT 0,
  fixed INTEGER NOT NULL DEFAULT 0,
  corrected_workspace_id TEXT,
  corrected_action TEXT,
  corrected_session_id TEXT,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS router_model_calls (
  kind TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  failed INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  created_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  log_path TEXT NOT NULL,
  reply_preview TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_created
  ON jobs(status, created_at DESC);
`;

export function openDatabase(dbPath = getDbPath()): RouterDb {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);
  ensureRouterMetricsColumns(db);
  ensureRoutingLogsColumns(db);
  return db;
}

function ensureRoutingLogsColumns(db: RouterDb): void {
  const columns = new Set(
    (db.prepare('PRAGMA table_info(routing_logs)').all() as Array<{ name: string }>).map(
      (col) => col.name,
    ),
  );
  if (!columns.has('source')) {
    db.exec("ALTER TABLE routing_logs ADD COLUMN source TEXT NOT NULL DEFAULT ''");
  }
}

function ensureRouterMetricsColumns(db: RouterDb): void {
  const columns = new Set(
    (db.prepare('PRAGMA table_info(router_model_calls)').all() as Array<{ name: string }>).map(
      (col) => col.name,
    ),
  );
  if (!columns.has('model')) {
    db.exec("ALTER TABLE router_model_calls ADD COLUMN model TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.has('created_at')) {
    db.exec("ALTER TABLE router_model_calls ADD COLUMN created_at TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    UPDATE router_model_calls
    SET kind = 'decision'
    WHERE kind = 'routing' AND model LIKE 'systemone:%';
  `);
}
