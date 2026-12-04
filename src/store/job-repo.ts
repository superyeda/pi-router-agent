import type { RouterDb } from './db.js';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface JobRecord {
  id: string;
  seq: number;
  sessionId: string;
  workspaceId: string;
  prompt: string;
  status: JobStatus;
  logPath: string;
  replyPreview: string;
  errorMessage: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface JobRow {
  id: string;
  seq: number;
  session_id: string;
  workspace_id: string;
  prompt: string;
  status: JobStatus;
  log_path: string;
  reply_preview: string;
  error_message: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

function mapRow(row: JobRow): JobRecord {
  return {
    id: row.id,
    seq: Number(row.seq),
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    prompt: row.prompt,
    status: row.status,
    logPath: row.log_path,
    replyPreview: row.reply_preview,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export class JobRepo {
  constructor(private readonly db: RouterDb) {}

  create(input: {
    sessionId: string;
    workspaceId: string;
    prompt: string;
    logPath: string;
  }): JobRecord {
    const now = new Date().toISOString();
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM jobs')
      .get() as unknown as { max_seq: number };
    const nextSeq = Number(maxRow.max_seq) + 1;
    const id = `j${String(nextSeq).padStart(2, '0')}`;

    this.db
      .prepare(`
        INSERT INTO jobs (
          id, seq, session_id, workspace_id, prompt, status, log_path, created_at
        ) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)
      `)
      .run(id, nextSeq, input.sessionId, input.workspaceId, input.prompt, input.logPath, now);

    return this.getById(id)!;
  }

  getById(id: string): JobRecord | null {
    const row = this.db
      .prepare('SELECT * FROM jobs WHERE LOWER(id) = ?')
      .get(id.trim().toLowerCase()) as unknown as JobRow | undefined;
    return row ? mapRow(row) : null;
  }

  getLatestForSession(sessionId: string): JobRecord | null {
    const row = this.db
      .prepare('SELECT * FROM jobs WHERE LOWER(session_id) = ? ORDER BY seq DESC LIMIT 1')
      .get(sessionId.trim().toLowerCase()) as unknown as JobRow | undefined;
    return row ? mapRow(row) : null;
  }

  getLatest(): JobRecord | null {
    const row = this.db
      .prepare('SELECT * FROM jobs ORDER BY seq DESC LIMIT 1')
      .get() as unknown as JobRow | undefined;
    return row ? mapRow(row) : null;
  }

  listRecent(limit = 30, options?: { includeArchived?: boolean }): JobRecord[] {
    const includeArchived = options?.includeArchived ?? true;
    if (includeArchived) {
      const rows = this.db
        .prepare('SELECT * FROM jobs ORDER BY seq DESC LIMIT ?')
        .all(limit) as unknown as JobRow[];
      return rows.map(mapRow);
    }

    const rows = this.db
      .prepare(`
        SELECT j.* FROM jobs j
        LEFT JOIN sessions s ON LOWER(s.id) = LOWER(j.session_id)
        WHERE COALESCE(s.status, '') != 'archived'
        ORDER BY j.seq DESC
        LIMIT ?
      `)
      .all(limit) as unknown as JobRow[];
    return rows.map(mapRow);
  }

  listBySession(sessionId: string, limit = 50): JobRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM jobs WHERE LOWER(session_id) = ? ORDER BY seq ASC LIMIT ?')
      .all(sessionId.trim().toLowerCase(), limit) as unknown as JobRow[];
    return rows.map(mapRow);
  }

  markRunning(id: string): void {
    this.db
      .prepare("UPDATE jobs SET status = 'running', started_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
  }

  markCompleted(id: string, replyPreview: string): void {
    this.db
      .prepare(
        "UPDATE jobs SET status = 'completed', reply_preview = ?, finished_at = ? WHERE id = ?",
      )
      .run(replyPreview.slice(0, 400), new Date().toISOString(), id);
  }

  markFailed(id: string, errorMessage: string): void {
    this.db
      .prepare(
        "UPDATE jobs SET status = 'failed', error_message = ?, finished_at = ? WHERE id = ?",
      )
      .run(errorMessage.slice(0, 400), new Date().toISOString(), id);
  }
}
