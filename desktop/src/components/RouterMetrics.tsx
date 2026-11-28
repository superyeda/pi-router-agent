import { Activity, ChevronRight, Clock, Cpu } from 'lucide-react';
import type { RouterMetricsRow } from '../../shared/ipc-types.js';
import { formatDuration } from '../lib/format.js';

const GROUPS = [
  { kind: 'decision', label: '预路由 (L0.5)' },
  { kind: 'routing', label: '语义路由 (L2)' },
  { kind: 'session_card', label: '会话摘要' },
] as const;

function formatTokens(count: number | null | undefined): string {
  return count == null ? '—' : count.toLocaleString();
}

export function RouterMetrics({ rows }: { rows?: RouterMetricsRow[] | null }) {
  const list = Array.isArray(rows) ? rows : [];
  const totalCalls = list.reduce((sum, r) => sum + r.calls, 0);
  const totalFailed = list.reduce((sum, r) => sum + r.failedCalls, 0);
  const totalMs = list.reduce((sum, r) => sum + r.totalMs, 0);
  const reportedCalls = list.reduce((sum, r) => sum + r.reportedCalls, 0);
  const hasTokens = list.some((r) => r.totalTokens != null);
  const totalTokens = hasTokens ? list.reduce((sum, r) => sum + (r.totalTokens ?? 0), 0) : null;
  const decisionRow = list.find((r) => r.kind === 'decision');
  const routingRow = list.find((r) => r.kind === 'routing');

  return (
    <section
      aria-label="Router 模型监控指标"
      className="shrink-0 border-b border-white/[0.07] bg-black/20 px-5 py-1.5 text-xs text-zinc-400"
    >
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-1 py-0.5 select-none [&::-webkit-details-marker]:hidden">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
              <ChevronRight className="h-3.5 w-3.5 text-zinc-500 transition-transform duration-150 group-open:rotate-90" />
              <Activity className="h-3.5 w-3.5 text-cyan-400" />
              Router 监控
            </span>

            {totalCalls === 0 ? (
              <span className="text-[11px] text-zinc-500">暂无 Router 模型调用</span>
            ) : (
              <>
                <span className="inline-flex items-center gap-1 tabular-nums text-zinc-300">
                  <Cpu className="h-3 w-3 text-indigo-300" />
                  <span className="font-mono font-medium text-zinc-100">{formatTokens(totalTokens)}</span>
                  <span className="text-[11px] text-zinc-400">tokens</span>
                </span>

                <span className="inline-flex items-center gap-1 tabular-nums text-zinc-300">
                  <Clock className="h-3 w-3 text-cyan-300" />
                  <span className="font-mono font-medium text-zinc-100">{formatDuration(totalMs)}</span>
                  <span className="text-[11px] text-zinc-400">
                    （均 {formatDuration(totalMs / totalCalls)} · {totalCalls} 次
                    {totalFailed > 0 ? ` · 失败 ${totalFailed}` : ''}）
                  </span>
                </span>

                {decisionRow?.lastMs != null && (
                  <span className="hidden rounded-md border border-emerald-400/20 bg-emerald-500/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-emerald-200/90 xl:inline-flex">
                    L0.5 {formatDuration(decisionRow.lastMs)}
                    {decisionRow.lastTokens != null ? ` · ${formatTokens(decisionRow.lastTokens)} tok` : ''}
                  </span>
                )}

                {routingRow?.lastMs != null && (
                  <span className="hidden rounded-md border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-zinc-300 xl:inline-flex">
                    L2 {formatDuration(routingRow.lastMs)}
                    {routingRow.lastTokens != null ? ` · ${formatTokens(routingRow.lastTokens)} tok` : ''}
                  </span>
                )}
              </>
            )}
          </div>

          <span className="text-[10.5px] text-zinc-500">
            {reportedCalls < totalCalls
              ? `仅计 Router 模型 · ${reportedCalls}/${totalCalls} 次返回 token`
              : '仅计 Router 模型调用（不含下游 pi 执行）'}
          </span>
        </summary>

        <div className="mt-2 mb-1 grid grid-cols-1 gap-2 lg:grid-cols-3">
          {GROUPS.map(({ kind, label }) => {
            const row = list.find((r) => r.kind === kind);
            return (
              <div
                key={kind}
                className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-2">
                    <span className="font-medium text-zinc-200">{label}</span>
                    {row?.lastModel && (
                      <span className="rounded bg-black/35 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200/80">
                        {row.lastModel}
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                    {row ? `${row.calls} 次${row.failedCalls > 0 ? ` · 失败 ${row.failedCalls}` : ''}` : '暂无调用'}
                  </span>
                </div>

                {row && (
                  <div className="mt-1.5 space-y-0.5 text-[11.5px] tabular-nums text-zinc-300">
                    <div>
                      Token：<span className="font-mono font-medium text-white">{formatTokens(row.totalTokens)}</span>
                      <span className="text-zinc-400">
                        （输入 {formatTokens(row.inputTokens)} / 输出 {formatTokens(row.outputTokens)}）
                      </span>
                      {row.reportedCalls < row.calls && (
                        <span className="text-zinc-500"> · {row.reportedCalls}/{row.calls} 次上报</span>
                      )}
                    </div>
                    <div className="text-zinc-400">
                      耗时：总 <span className="font-mono text-zinc-200">{formatDuration(row.totalMs)}</span>
                      {' · '}均 <span className="font-mono text-zinc-200">{formatDuration(row.totalMs / row.calls)}</span>
                      {row.lastMs != null && (
                        <>
                          {' · '}最近 <span className="font-mono text-zinc-200">{formatDuration(row.lastMs)}</span>
                          {row.lastTokens != null && (
                            <span className="font-mono text-zinc-300"> ({formatTokens(row.lastTokens)} tok)</span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </details>
    </section>
  );
}
