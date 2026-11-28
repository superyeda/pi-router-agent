import type { RouterDb } from './db.js';

export type RoutingLogSource = 'explicit' | 'decision' | 'llm';

export interface RoutingLogRecord {
  id: number;
  prompt: string;
  workspaceId: string | null;
  action: string;
  sessionId: string | null;
  confidence: number;
  reason: string;
  clarified: boolean;
  fixed: boolean;
  correctedWorkspaceId: string | null;
  correctedAction: string | null;
  correctedSessionId: string | null;
  latencyMs: number;
  source: RoutingLogSource | null;
  createdAt: string;
}

interface RoutingLogRow {
  id: number;
  prompt: string;
  workspace_id: string | null;
  action: string;
  session_id: string | null;
  confidence: number;
  reason: string;
  clarified: number;
  fixed: number;
  corrected_workspace_id: string | null;
  corrected_action: string | null;
  corrected_session_id: string | null;
  latency_ms: number;
  source?: string;
  created_at: string;
}

function normalizeSource(raw?: string): RoutingLogSource | null {
  if (raw === 'explicit' || raw === 'decision' || raw === 'llm') {
    return raw;
  }
  return null;
}

function mapRow(row: RoutingLogRow): RoutingLogRecord {
  return {
    id: Number(row.id),
    prompt: row.prompt,
    workspaceId: row.workspace_id,
    action: row.action,
    sessionId: row.session_id,
    confidence: Number(row.confidence),
    reason: row.reason,
    clarified: row.clarified === 1,
    fixed: row.fixed === 1,
    correctedWorkspaceId: row.corrected_workspace_id,
    correctedAction: row.corrected_action,
    correctedSessionId: row.corrected_session_id,
    latencyMs: Number(row.latency_ms),
    source: normalizeSource(row.source),
    createdAt: row.created_at,
  };
}

export interface CreateRoutingLogInput {
  prompt: string;
  workspaceId: string | null;
  action: string;
  sessionId: string | null;
  confidence: number;
  reason: string;
  clarified: boolean;
  latencyMs: number;
  source?: RoutingLogSource | null;
}

export class AuditRepo {
  constructor(private readonly db: RouterDb) {}

  record(input: CreateRoutingLogInput): RoutingLogRecord {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(`
        INSERT INTO routing_logs (
          prompt, workspace_id, action, session_id, confidence, reason,
          clarified, latency_ms, source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.prompt,
        input.workspaceId,
        input.action,
        input.sessionId,
        input.confidence,
        input.reason,
        input.clarified ? 1 : 0,
        input.latencyMs,
        input.source ?? '',
        now,
      );

    const row = this.db
      .prepare('SELECT * FROM routing_logs WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as unknown as RoutingLogRow;
    return mapRow(row);
  }

  getLatest(): RoutingLogRecord | null {
    const row = this.db
      .prepare('SELECT * FROM routing_logs ORDER BY id DESC LIMIT 1')
      .get() as unknown as RoutingLogRow | undefined;
    return row ? mapRow(row) : null;
  }

  markFixed(
    logId: number,
    correction: { workspaceId: string; action: string; sessionId: string | null },
  ): void {
    this.db
      .prepare(`
        UPDATE routing_logs
        SET fixed = 1, corrected_workspace_id = ?, corrected_action = ?, corrected_session_id = ?
        WHERE id = ?
      `)
      .run(correction.workspaceId, correction.action, correction.sessionId, logId);
  }

  listRecent(limit = 20): RoutingLogRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM routing_logs ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as RoutingLogRow[];
    return rows.map(mapRow);
  }
}
