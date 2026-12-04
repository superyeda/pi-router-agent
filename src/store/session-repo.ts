import crypto from 'node:crypto';
import type { AgentAdapterName } from '../adapters/types.js';
import type { RouterDb } from './db.js';

export type SessionStatus = 'active' | 'waiting' | 'done' | 'archived';
export type SessionRunState = 'idle' | 'running';

export interface SessionCard {
  id: string;
  seq: number;
  externalSessionId: string;
  adapter: AgentAdapterName;
  workspaceId: string;
  title: string;
  summary: string;
  touchedModules: string[];
  status: SessionStatus;
  runState: SessionRunState;
  turnCount: number;
  createdAt: string;
  lastActiveAt: string;
}

interface SessionRow {
  id: string;
  seq: number;
  external_session_id: string;
  adapter: AgentAdapterName;
  workspace_id: string;
  title: string;
  summary: string;
  touched_modules_json: string;
  status: SessionStatus;
  run_state: SessionRunState;
  turn_count: number;
  created_at: string;
  last_active_at: string;
}

function mapRow(row: SessionRow): SessionCard {
  const adapter =
    (row.adapter as string) === 'gemini-cli' ? ('antigravity' as AgentAdapterName) : row.adapter;
  return {
    id: row.id,
    seq: row.seq,
    externalSessionId: row.external_session_id,
    adapter,
    workspaceId: row.workspace_id,
    title: row.title,
    summary: row.summary,
    touchedModules: JSON.parse(row.touched_modules_json) as string[],
    status: row.status,
    runState: row.run_state,
    turnCount: row.turn_count,
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at,
  };
}

export interface CreateSessionInput {
  workspaceId: string;
  title: string;
  summary?: string;
  touchedModules?: string[];
  externalSessionId?: string;
  adapter?: AgentAdapterName;
  now?: string;
}

export interface UpdateSessionCardInput {
  title?: string;
  summary?: string;
  touchedModules?: string[];
  status?: SessionStatus;
  incrementTurn?: boolean;
  lastActiveAt?: string;
}

export class SessionRepo {
  constructor(private readonly db: RouterDb) {}

  create(input: CreateSessionInput): SessionCard {
    const now = input.now ?? new Date().toISOString();
    const externalSessionId = input.externalSessionId ?? crypto.randomUUID();
    const adapter = input.adapter ?? 'pi';

    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM sessions')
      .get() as unknown as { max_seq: number };
    const nextSeq = Number(maxRow.max_seq) + 1;
    const id = `s${String(nextSeq).padStart(2, '0')}`;

    this.db
      .prepare(`
        INSERT INTO sessions (
          id, seq, external_session_id, adapter, workspace_id,
          title, summary, touched_modules_json, status, run_state,
          turn_count, created_at, last_active_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 'idle', 0, ?, ?)
      `)
      .run(
        id,
        nextSeq,
        externalSessionId,
        adapter,
        input.workspaceId,
        input.title,
        input.summary ?? '',
        JSON.stringify(input.touchedModules ?? []),
        now,
        now,
      );

    const created = this.getById(id);
    if (!created) {
      throw new Error(`创建 Session 失败: ${id}`);
    }
    return created;
  }

  getById(id: string): SessionCard | null {
    const normalized = id.trim().toLowerCase();
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE LOWER(id) = ?')
      .get(normalized) as unknown as SessionRow | undefined;
    return row ? mapRow(row) : null;
  }

  getLatest(workspaceId?: string): SessionCard | null {
    if (workspaceId) {
      const row = this.db
        .prepare(`
          SELECT * FROM sessions
          WHERE workspace_id = ? AND status != 'archived'
          ORDER BY last_active_at DESC, seq DESC
          LIMIT 1
        `)
        .get(workspaceId) as unknown as SessionRow | undefined;
      return row ? mapRow(row) : null;
    }

    const row = this.db
      .prepare(`
        SELECT * FROM sessions
        WHERE status != 'archived'
        ORDER BY last_active_at DESC, seq DESC
        LIMIT 1
      `)
      .get() as unknown as SessionRow | undefined;
    return row ? mapRow(row) : null;
  }

  listActive(options?: { workspaceId?: string; limit?: number; includeArchived?: boolean }): SessionCard[] {
    const includeArchived = options?.includeArchived ?? false;
    const limit = options?.limit ?? 50;

    if (options?.workspaceId) {
      const sql = includeArchived
        ? 'SELECT * FROM sessions WHERE workspace_id = ? ORDER BY last_active_at DESC, seq DESC LIMIT ?'
        : "SELECT * FROM sessions WHERE workspace_id = ? AND status != 'archived' ORDER BY last_active_at DESC, seq DESC LIMIT ?";
      const rows = this.db.prepare(sql).all(options.workspaceId, limit) as unknown as SessionRow[];
      return rows.map(mapRow);
    }

    const sql = includeArchived
      ? 'SELECT * FROM sessions ORDER BY last_active_at DESC, seq DESC LIMIT ?'
      : "SELECT * FROM sessions WHERE status != 'archived' ORDER BY last_active_at DESC, seq DESC LIMIT ?";
    const rows = this.db.prepare(sql).all(limit) as unknown as SessionRow[];
    return rows.map(mapRow);
  }

  updateCard(id: string, patch: UpdateSessionCardInput): SessionCard {
    const current = this.getById(id);
    if (!current) {
      throw new Error(`找不到 Session: ${id}`);
    }

    const mergedModules = patch.touchedModules
      ? Array.from(new Set([...current.touchedModules, ...patch.touchedModules])).slice(-20)
      : current.touchedModules;

    const nextTurnCount = patch.incrementTurn ? current.turnCount + 1 : current.turnCount;
    const nextActiveAt = patch.lastActiveAt ?? new Date().toISOString();

    this.db
      .prepare(`
        UPDATE sessions
        SET title = ?, summary = ?, touched_modules_json = ?, status = ?, turn_count = ?, last_active_at = ?
        WHERE id = ?
      `)
      .run(
        patch.title ?? current.title,
        patch.summary ?? current.summary,
        JSON.stringify(mergedModules),
        patch.status ?? current.status,
        nextTurnCount,
        nextActiveAt,
        current.id,
      );

    return this.getById(current.id)!;
  }

  archive(id: string): void {
    this.db
      .prepare("UPDATE sessions SET status = 'archived', run_state = 'idle' WHERE id = ?")
      .run(id);
  }

  acquireLock(id: string): boolean {
    const result = this.db
      .prepare("UPDATE sessions SET run_state = 'running' WHERE id = ? AND run_state = 'idle'")
      .run(id);
    return Number(result.changes) > 0;
  }

  releaseLock(id: string): void {
    this.db.prepare("UPDATE sessions SET run_state = 'idle' WHERE id = ?").run(id);
  }

  updateExternalSessionId(id: string, externalSessionId: string): void {
    this.db
      .prepare('UPDATE sessions SET external_session_id = ? WHERE id = ?')
      .run(externalSessionId, id);
  }

  resetStaleLocks(): number {
    const result = this.db
      .prepare("UPDATE sessions SET run_state = 'idle' WHERE run_state = 'running'")
      .run();
    return Number(result.changes);
  }
}
