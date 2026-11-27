import { AlertCircle, CheckCircle2, ChevronDown, Loader2, Wrench } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import type { ToolStep } from '../../shared/ipc-types.js';
import { formatDuration } from '../lib/format.js';

interface ToolTimelineProps {
  tools: ToolStep[];
  compact?: boolean;
  defaultOpen?: boolean;
}

export function ToolTimeline({ tools, compact = false, defaultOpen = true }: ToolTimelineProps) {
  const [open, setOpen] = useState(defaultOpen);
  if (tools.length === 0) return null;

  const runningCount = tools.filter((t) => t.status === 'running').length;
  const errorCount = tools.filter((t) => t.status === 'error').length;

  if (compact) {
    // 紧凑胶囊模式（用于总览流卡片）：展示最近 4 个步进胶囊
    const visible = tools.slice(-4);
    const hiddenCount = Math.max(0, tools.length - visible.length);

    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {hiddenCount > 0 && (
          <span className="rounded-md bg-white/[0.05] px-2 py-0.5 font-mono text-[10.5px] text-zinc-400">
            +{hiddenCount} 步
          </span>
        )}
        <AnimatePresence initial={false}>
          {visible.map((step) => (
            <motion.span
              key={step.id}
              layout
              initial={{ opacity: 0, x: -8, scale: 0.94 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.92 }}
              transition={{ type: 'spring', stiffness: 440, damping: 32 }}
              className={`inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${
                step.status === 'running'
                  ? 'border-cyan-400/35 bg-cyan-500/12 text-cyan-200'
                  : step.status === 'error'
                    ? 'border-rose-400/35 bg-rose-500/12 text-rose-200'
                    : 'border-white/[0.08] bg-white/[0.04] text-zinc-300'
              }`}
              title={`${step.toolName}: ${step.summary}`}
            >
              {step.status === 'running' ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-cyan-300" />
              ) : step.status === 'error' ? (
                <AlertCircle className="h-3 w-3 shrink-0 text-rose-400" />
              ) : (
                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400/90" />
              )}
              <span className="shrink-0 font-mono font-medium">{step.toolName}</span>
              {step.summary && step.summary !== step.toolName && (
                <span className="truncate text-zinc-400">{step.summary}</span>
              )}
              {step.durationMs !== undefined && (
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-zinc-500">
                  {formatDuration(step.durationMs)}
                </span>
              )}
            </motion.span>
          ))}
        </AnimatePresence>
      </div>
    );
  }

  // 详情折叠时间线模式（用于会话详情）
  return (
    <div className="rounded-xl border border-white/[0.07] bg-black/25">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-3 py-2 text-xs text-zinc-300 hover:text-zinc-100"
      >
        <div className="flex items-center gap-2">
          <Wrench className="h-3.5 w-3.5 text-indigo-300" />
          <span className="font-medium">工具执行链路</span>
          <span className="rounded-full bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-zinc-300">
            {tools.length} 步
          </span>
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 text-cyan-300">
              <Loader2 className="h-3 w-3 animate-spin" />
              执行中
            </span>
          )}
          {errorCount > 0 && <span className="text-rose-400">{errorCount} 项失败</span>}
        </div>
        <ChevronDown
          className={`h-3.5 w-3.5 text-zinc-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden border-t border-white/[0.06]"
          >
            <div className="divide-y divide-white/[0.04] px-3 py-1.5">
              {tools.map((step) => (
                <motion.div
                  key={step.id}
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  className="flex items-center justify-between gap-3 py-1.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {step.status === 'running' ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-400" />
                    ) : step.status === 'error' ? (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    )}
                    <span className="shrink-0 rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[11px] text-zinc-200">
                      {step.toolName}
                    </span>
                    <span className="truncate font-mono text-[11.5px] text-zinc-400">
                      {step.summary}
                    </span>
                  </div>
                  {step.durationMs !== undefined && (
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-500">
                      {formatDuration(step.durationMs)}
                    </span>
                  )}
                </motion.div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
