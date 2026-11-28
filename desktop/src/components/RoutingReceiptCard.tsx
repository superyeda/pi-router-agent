import { ArrowRight, ChevronDown, GitBranch, Sparkles, Zap } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import type { JobRoutingMeta, RoutingDecision } from '../../shared/ipc-types.js';
import { formatDuration, getActionLabel, getConfidenceTone } from '../lib/format.js';

const SOURCE_BADGES: Record<
  RoutingDecision['source'],
  { label: string; className: string; icon: 'zap' | 'sparkles' }
> = {
  explicit: {
    label: 'Layer 0 短路',
    className: 'border-indigo-400/30 bg-indigo-500/15 text-indigo-200',
    icon: 'zap',
  },
  decision: {
    label: 'Layer 0.5 快通道',
    className: 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200',
    icon: 'zap',
  },
  llm: {
    label: 'Layer 2 语义',
    className: 'border-cyan-400/25 bg-cyan-500/10 text-cyan-200',
    icon: 'sparkles',
  },
};

interface RoutingReceiptCardProps {
  decision: RoutingDecision;
  workspaceId: string;
  sessionId?: string | null;
  routingMeta?: JobRoutingMeta;
  defaultExpanded?: boolean;
  compact?: boolean;
}

export function RoutingReceiptCard({
  decision,
  workspaceId,
  sessionId,
  routingMeta,
  defaultExpanded = false,
  compact = false,
}: RoutingReceiptCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const pct = Math.round(decision.confidence * 100);
  const confTone = getConfidenceTone(decision.confidence);
  const actionTone = getActionLabel(decision.action);
  const sourceBadge = SOURCE_BADGES[decision.source] ?? SOURCE_BADGES.llm;

  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] transition-colors hover:border-white/[0.13]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className={`flex w-full items-center justify-between gap-3 text-left ${compact ? 'px-3 py-2' : 'px-3.5 py-2.5'}`}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] font-medium ${sourceBadge.className}`}
          >
            {sourceBadge.icon === 'zap' ? (
              <Zap className="h-2.5 w-2.5" />
            ) : (
              <Sparkles className="h-2.5 w-2.5" />
            )}
            {sourceBadge.label}
          </span>

          <span className="font-mono font-semibold text-zinc-100">@{workspaceId}</span>

          <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${actionTone.className}`}>
            {actionTone.text}
            {decision.action === 'carry_over' && decision.sourceSessionId ? (
              <span className="inline-flex items-center gap-1 font-mono">
                #{decision.sourceSessionId}
                <ArrowRight className="h-2.5 w-2.5" />
                #{sessionId ?? 'new'}
              </span>
            ) : sessionId ? (
              <span className="font-mono">#{sessionId}</span>
            ) : null}
          </span>

          {routingMeta?.clarified && (
            <span className="rounded-md border border-amber-400/25 bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] text-amber-200">
              人工确认
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {/* 动画信心进度条 */}
          <div className="flex items-center gap-2">
            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-white/10">
              <motion.div
                initial={{ width: 0 }}
                animate={{ width: `${Math.max(8, Math.min(100, pct))}%` }}
                transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
                className={`h-full rounded-full bg-gradient-to-r ${confTone.barClass}`}
              />
            </div>
            <span className={`font-mono text-[11px] font-semibold tabular-nums ${confTone.textClass}`}>
              {pct}%
            </span>
          </div>

          <ChevronDown
            className={`h-3.5 w-3.5 text-zinc-400 transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
          />
        </div>
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="space-y-2 border-t border-white/[0.06] px-3.5 py-2.5 text-xs text-zinc-300">
              <div className="flex items-start justify-between gap-4">
                <span className="text-zinc-400">路由理由</span>
                <span className="text-right text-zinc-200">{decision.reason}</span>
              </div>

              <div className="flex items-start justify-between gap-4">
                <span className="shrink-0 text-zinc-400">校准公式</span>
                <code className="break-all rounded bg-black/35 px-1.5 py-0.5 font-mono text-[11px] text-cyan-200/90">
                  {decision.confidenceBreakdown}
                </code>
              </div>

              {routingMeta && routingMeta.latencyMs > 0 && (
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">决策耗时</span>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-300">
                    {formatDuration(routingMeta.latencyMs)}
                  </span>
                </div>
              )}

              {decision.action === 'carry_over' && decision.sourceSessionId && (
                <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/20 bg-amber-500/[0.07] px-2.5 py-1.5 text-[11.5px] text-amber-200">
                  <GitBranch className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    已自动执行防上下文腐化延续：归档旧会话 #{decision.sourceSessionId} 并注入前情摘要。
                  </span>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
