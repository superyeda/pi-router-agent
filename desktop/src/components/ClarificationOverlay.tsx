import { AlertCircle, ChevronRight, FolderPlus, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import type { PendingClarification, RoutingCandidate } from '../../shared/ipc-types.js';
import { getActionLabel, getConfidenceTone } from '../lib/format.js';

interface ClarificationOverlayProps {
  items: PendingClarification[];
  onResolve: (clarifyId: string, candidate: RoutingCandidate | null) => void;
}

export function ClarificationOverlay({ items, onResolve }: ClarificationOverlayProps) {
  const [pickingOtherFor, setPickingOtherFor] = useState<string | null>(null);
  const active = items[0] ?? null;

  // 支持 ⌘1 ~ ⌘4 快速选择候选目标
  useEffect(() => {
    if (!active || pickingOtherFor === active.id) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const num = Number.parseInt(e.key, 10);
      if (num >= 1 && num <= active.decision.candidates.length) {
        const picked = active.decision.candidates[num - 1];
        if (picked) {
          e.preventDefault();
          onResolve(active.id, picked);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, pickingOtherFor, onResolve]);

  return (
    <AnimatePresence>
      {active && (
        <motion.div
          key={active.id}
          initial={{ opacity: 0, y: 18, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.97 }}
          transition={{ type: 'spring', stiffness: 420, damping: 32 }}
          className="mx-5 mb-2.5 shrink-0"
        >
          <div className="mx-auto max-w-4xl overflow-hidden rounded-2xl border border-amber-400/35 bg-[#161925]/96 p-4 shadow-2xl shadow-black/60 backdrop-blur-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                    <AlertCircle className="h-3 w-3" />
                    需要确认路由目标
                  </span>
                  {items.length > 1 && (
                    <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10.5px] text-zinc-300">
                      还有 {items.length - 1} 条待确认
                    </span>
                  )}
                  <span
                    className={`rounded-md border px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                      getConfidenceTone(active.decision.confidence).badgeClass
                    }`}
                  >
                    置信度 {Math.round(active.decision.confidence * 100)}%
                  </span>
                </div>

                <p className="mt-1.5 text-[13px] font-medium text-zinc-100">
                  「{active.prompt}」
                </p>
                <p className="mt-0.5 text-xs text-zinc-400">{active.decision.reason}</p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setPickingOtherFor(null);
                  onResolve(active.id, null);
                }}
                title="取消本次派发"
                className="rounded-lg p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {pickingOtherFor === active.id ? (
              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <span>选择其他工作区（将新建干净会话）：</span>
                  <button
                    type="button"
                    onClick={() => setPickingOtherFor(null)}
                    className="text-indigo-300 hover:underline"
                  >
                    返回推荐候选
                  </button>
                </div>
                <div className="ra-scroll grid max-h-44 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                  {active.workspaces.map((ws) => (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => {
                        setPickingOtherFor(null);
                        onResolve(active.id, {
                          workspaceId: ws.id,
                          action: 'new',
                          sessionId: null,
                          label: `${ws.id} | 新建会话`,
                          hint: ws.description,
                        });
                      }}
                      className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-left text-xs transition-colors hover:border-indigo-400/40 hover:bg-indigo-500/15"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-semibold text-zinc-100">@{ws.id}</div>
                        <div className="truncate text-[11px] text-zinc-400">
                          {ws.description || ws.path}
                        </div>
                      </div>
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {active.decision.candidates.map((cand, idx) => {
                  const actionMeta = getActionLabel(cand.action);
                  return (
                    <button
                      key={`${cand.workspaceId}-${cand.action}-${cand.sessionId ?? 'new'}`}
                      type="button"
                      onClick={() => onResolve(active.id, cand)}
                      className="group flex items-start justify-between gap-2.5 rounded-xl border border-white/[0.09] bg-white/[0.035] px-3 py-2.5 text-left transition-all hover:border-indigo-400/45 hover:bg-indigo-500/15"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-zinc-100">
                            @{cand.workspaceId}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] ${actionMeta.className}`}
                          >
                            {actionMeta.text}
                          </span>
                          {cand.sessionId && (
                            <span className="font-mono text-[11px] text-cyan-300">
                              #{cand.sessionId}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 truncate text-xs text-zinc-300">{cand.label}</div>
                        {cand.hint && (
                          <div className="mt-0.5 truncate text-[11px] text-zinc-500">
                            {cand.hint}
                          </div>
                        )}
                      </div>
                      <kbd className="shrink-0 rounded border border-white/10 bg-black/40 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 group-hover:border-indigo-400/35 group-hover:text-indigo-200">
                        ⌘{idx + 1}
                      </kbd>
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setPickingOtherFor(active.id)}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/[0.14] bg-white/[0.02] px-3 py-2.5 text-xs text-zinc-400 transition-colors hover:border-white/25 hover:bg-white/[0.05] hover:text-zinc-200"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  选择其他工作区新建 ({active.workspaces.length})
                </button>
              </div>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
