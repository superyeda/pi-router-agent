import { Activity, ChevronDown, Clock, Cpu } from 'lucide-react';
import { useId } from 'react';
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

function formatCompactTokens(count: number | null | undefined): string {
  if (count == null) return '—';
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

export function RouterMetrics({ rows }: { rows?: RouterMetricsRow[] | null }) {
  const popoverId = useId();
  const list = Array.isArray(rows) ? rows : [];
  const totalCalls = list.reduce((sum, r) => sum + r.calls, 0);
  const totalFailed = list.reduce((sum, r) => sum + r.failedCalls, 0);
  const totalMs = list.reduce((sum, r) => sum + r.totalMs, 0);
  const reportedCalls = list.reduce((sum, r) => sum + r.reportedCalls, 0);
  const hasTokens = list.some((r) => r.totalTokens != null);
  const totalTokens = hasTokens ? list.reduce((sum, r) => sum + (r.totalTokens ?? 0), 0) : null;

  return (
    <div className="relative">
      <button
        type="button"
        popoverTarget={popoverId}
        title="查看 Router 模型监控指标"
        className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 text-[11px] text-zinc-300 transition-colors hover:border-cyan-400/35 hover:bg-white/[0.08] hover:text-white"
      >
        <Activity className="h-3.5 w-3.5 text-cyan-400" />
        {totalCalls === 0 ? (
          <span className="hidden text-zinc-400 lg:inline">Router</span>
        ) : (
          <span className="hidden font-mono tabular-nums lg:inline">
            {formatCompactTokens(totalTokens)} tok · {formatDuration(totalMs / totalCalls)}
          </span>
        )}
        <ChevronDown className="h-3 w-3 text-zinc-500" />
      </button>

      <div
        id={popoverId}
        popover="auto"
        aria-label="Router 模型监控明细"
        className="ra-popover-panel w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl border border-white/15 bg-[#131724]/98 p-3.5 text-xs text-zinc-200 shadow-2xl shadow-black/75 backdrop-blur-xl"
      >
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-2">
          <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
            <Activity className="h-3.5 w-3.5 text-cyan-400" />
            Router 模型监控
          </div>
          {totalCalls > 0 ? (
            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-zinc-300">
              <span className="inline-flex items-center gap-1">
                <Cpu className="h-3 w-3 text-indigo-300" />
                {formatTokens(totalTokens)}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3 text-cyan-300" />
                均 {formatDuration(totalMs / totalCalls)}
              </span>
            </div>
          ) : (
            <span className="text-[11px] text-zinc-500">暂无调用</span>
          )}
        </div>

        <div className="mt-2.5 space-y-2">
          {GROUPS.map(({ kind, label }) => {
            const row = list.find((r) => r.kind === kind);
            return (
              <div
                key={kind}
                className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-1.5">
                    <span className="font-medium text-zinc-200">{label}</span>
                    {row?.lastModel && (
                      <span className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200/85">
                        {row.lastModel}
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                    {row
                      ? `${row.calls} 次${row.failedCalls > 0 ? ` · 失败 ${row.failedCalls}` : ''}`
                      : '暂无调用'}
                  </span>
                </div>

                {row && (
                  <div className="mt-1 space-y-0.5 text-[11px] tabular-nums text-zinc-400">
                    <div>
                      Token：<span className="font-mono text-zinc-200">{formatTokens(row.totalTokens)}</span>
                      <span>
                        （入 {formatTokens(row.inputTokens)} / 出 {formatTokens(row.outputTokens)}）
                      </span>
                    </div>
                    <div>
                      耗时：总 <span className="font-mono text-zinc-200">{formatDuration(row.totalMs)}</span>
                      {' · '}均 <span className="font-mono text-zinc-200">{formatDuration(row.totalMs / row.calls)}</span>
                      {row.lastMs != null && (
                        <>
                          {' · '}最近 <span className="font-mono text-zinc-200">{formatDuration(row.lastMs)}</span>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <p className="mt-2.5 text-[10.5px] text-zinc-500">
          {reportedCalls < totalCalls
            ? `仅计 Router 模型 · ${reportedCalls}/${totalCalls} 次返回 token`
            : `仅计 Router 模型调用（共 ${totalCalls} 次${totalFailed > 0 ? ` · 失败 ${totalFailed}` : ''}，不含下游 pi 执行）`}
        </p>
      </div>
    </div>
  );
}
