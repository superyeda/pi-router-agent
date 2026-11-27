import type { RouterDb } from './db.js';

export interface WorkspaceProfile {
  id: string;
  name: string;
  path: string;
  aliases: string[];
  description: string;
  techStack: string[];
  gitBranch: string;
  recentCommits: string[];
  recentPaths: string[];
  lastModifiedAt: string;
  scannedAt: string;
}

interface WorkspaceRow {
  id: string;
  name: string;
  path: string;
  aliases_json: string;
  description: string;
  tech_stack_json: string;
  git_branch: string;
  recent_commits_json: string;
  recent_paths_json: string;
  last_modified_at: string;
  scanned_at: string;
}

function mapRow(row: WorkspaceRow): WorkspaceProfile {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    aliases: JSON.parse(row.aliases_json) as string[],
    description: row.description,
    techStack: JSON.parse(row.tech_stack_json) as string[],
    gitBranch: row.git_branch,
    recentCommits: JSON.parse(row.recent_commits_json) as string[],
    recentPaths: JSON.parse(row.recent_paths_json) as string[],
    lastModifiedAt: row.last_modified_at,
    scannedAt: row.scanned_at,
  };
}

export class WorkspaceRepo {
  constructor(private readonly db: RouterDb) {}

  upsert(profile: WorkspaceProfile): void {
    const stmt = this.db.prepare(`
      INSERT INTO workspaces (
        id, name, path, aliases_json, description, tech_stack_json,
        git_branch, recent_commits_json, recent_paths_json, last_modified_at, scanned_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        path = excluded.path,
        aliases_json = excluded.aliases_json,
        description = excluded.description,
        tech_stack_json = excluded.tech_stack_json,
        git_branch = excluded.git_branch,
        recent_commits_json = excluded.recent_commits_json,
        recent_paths_json = excluded.recent_paths_json,
        last_modified_at = excluded.last_modified_at,
        scanned_at = excluded.scanned_at
    `);

    stmt.run(
      profile.id,
      profile.name,
      profile.path,
      JSON.stringify(profile.aliases),
      profile.description,
      JSON.stringify(profile.techStack),
      profile.gitBranch,
      JSON.stringify(profile.recentCommits),
      JSON.stringify(profile.recentPaths),
      profile.lastModifiedAt,
      profile.scannedAt,
    );
  }

  listAll(): WorkspaceProfile[] {
    const rows = this.db
      .prepare('SELECT * FROM workspaces ORDER BY last_modified_at DESC, name ASC')
      .all() as unknown as WorkspaceRow[];
    return rows.map(mapRow);
  }

  getById(id: string): WorkspaceProfile | null {
    const row = this.db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(id) as unknown as WorkspaceRow | undefined;
    return row ? mapRow(row) : null;
  }

  getByPath(wsPath: string): WorkspaceProfile | null {
    const row = this.db
      .prepare('SELECT * FROM workspaces WHERE path = ?')
      .get(wsPath) as unknown as WorkspaceRow | undefined;
    return row ? mapRow(row) : null;
  }

  findByNameOrAlias(token: string): WorkspaceProfile | null {
    const lower = token.trim().toLowerCase();
    if (!lower) return null;
    const all = this.listAll();
    const exact = all.find(
      (ws) =>
        ws.id.toLowerCase() === lower ||
        ws.name.toLowerCase() === lower ||
        ws.aliases.some((a) => a.toLowerCase() === lower),
    );
    return exact ?? null;
  }

  pruneMissing(validIds: Set<string>): number {
    const existing = this.listAll();
    let removed = 0;
    const del = this.db.prepare('DELETE FROM workspaces WHERE id = ?');
    for (const ws of existing) {
      if (!validIds.has(ws.id)) {
        del.run(ws.id);
        removed += 1;
      }
    }
    return removed;
  }

  getLatestScannedAt(): string | null {
    const row = this.db
      .prepare('SELECT MAX(scanned_at) as latest FROM workspaces')
      .get() as unknown as { latest: string | null } | undefined;
    return row?.latest ?? null;
  }
}
