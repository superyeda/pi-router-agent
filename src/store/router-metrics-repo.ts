import type { SystemOneClient } from '../router/decision-client.js';
import type { RouterLlmClient, RouterTokenUsage } from '../router/llm-client.js';
import type { RouterDb } from './db.js';

export type RouterCallKind = 'decision' | 'routing' | 'session_card';

export interface RouterMetricsRow {
  kind: RouterCallKind;
  calls: number;
  failedCalls: number;
  reportedCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  totalMs: number;
  lastMs: number | null;
  lastTokens: number | null;
  lastModel: string | null;
}

export class RouterMetricsRepo {
  private readonly listeners = new Set<() => void>();

  constructor(private readonly db: RouterDb) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private recordCall(
    kind: RouterCallKind,
    model: string,
    failed: boolean,
    startMs: number,
    usage?: RouterTokenUsage,
  ): void {
    try {
      this.db.prepare(`
        INSERT INTO router_model_calls (kind, model, failed, duration_ms, input_tokens, output_tokens, total_tokens, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        kind,
        model,
        Number(failed),
        Math.round(performance.now() - startMs),
        usage?.inputTokens ?? null,
        usage?.outputTokens ?? null,
        usage?.totalTokens ?? null,
        new Date().toISOString(),
      );
      for (const listener of this.listeners) listener();
    } catch {
      // Metrics must not change the result of a model call (e.g. DB closed during shutdown).
    }
  }

  track(client: RouterLlmClient, kind: RouterCallKind): RouterLlmClient {
    return {
      label: client.label,
      completeJson: async (system, user) => {
        const start = performance.now();
        let usage: RouterTokenUsage | undefined;
        let failed = true;
        try {
          const result = await client.completeJson(system, user, (value) => { usage = value; });
          failed = false;
          return result;
        } finally {
          this.recordCall(kind, client.label, failed, start, usage);
        }
      },
    };
  }

  trackDecision(client: SystemOneClient): SystemOneClient {
    return {
      label: client.label,
      decide: async (payload) => {
        const start = performance.now();
        let usage: RouterTokenUsage | undefined;
        let failed = true;
        try {
          const result = await client.decide(payload, (value) => { usage = value; });
          failed = false;
          return result;
        } finally {
          this.recordCall('decision', client.label, failed, start, usage);
        }
      },
    };
  }

  summarize(): RouterMetricsRow[] {
    return this.db.prepare(`
      SELECT
        m.kind,
        COUNT(*) AS calls,
        SUM(m.failed) AS failedCalls,
        COUNT(m.total_tokens) AS reportedCalls,
        SUM(m.input_tokens) AS inputTokens,
        SUM(m.output_tokens) AS outputTokens,
        SUM(m.total_tokens) AS totalTokens,
        SUM(m.duration_ms) AS totalMs,
        (SELECT r.duration_ms FROM router_model_calls r WHERE r.kind = m.kind ORDER BY r.rowid DESC LIMIT 1) AS lastMs,
        (SELECT r.total_tokens FROM router_model_calls r WHERE r.kind = m.kind ORDER BY r.rowid DESC LIMIT 1) AS lastTokens,
        (SELECT NULLIF(r.model, '') FROM router_model_calls r WHERE r.kind = m.kind ORDER BY r.rowid DESC LIMIT 1) AS lastModel
      FROM router_model_calls m
      GROUP BY m.kind
      ORDER BY m.kind
    `).all() as unknown as RouterMetricsRow[];
  }
}
