import {
  AlertCircle,
  CheckCircle2,
  CornerDownLeft,
  ExternalLink,
  Layers,
  Sparkles,
} from 'lucide-react';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import type {
  DesktopEvent,
  PendingClarification,
  RoutingCandidate,
} from '../shared/ipc-types.js';
import { getActionLabel } from './lib/format.js';

interface QuickReceipt {
  workspaceId: string;
  sessionId: string;
  action: 'reuse' | 'new' | 'carry_over' | 'clarify';
  confidence: number;
  reason: string;
}

export function QuickLaunchApp() {
  const [text, setText] = useState('');
  const [routing, setRouting] = useState(false);
  const [receipt, setReceipt] = useState<QuickReceipt | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [clarify, setClarify] = useState<PendingClarification | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 根据当前展开内容动态平滑调整悬浮窗高度
  useEffect(() => {
    let targetHeight = 104;
    if (clarify) {
      targetHeight = Math.min(440, 170 + clarify.decision.candidates.length * 64);
    } else if (receipt || errorMsg) {
      targetHeight = 166;
    }
    void window.routerDesktop.resizeQuickWindow(targetHeight);
  }, [clarify, receipt, errorMsg]);

  // 每次显示聚焦输入框
  useEffect(() => {
    const onFocus = () => {
      inputRef.current?.focus();
    };
    window.addEventListener('focus', onFocus);
    inputRef.current?.focus();
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    const unsub = window.routerDesktop.onEvent((evt: DesktopEvent) => {
      if (evt.type === 'clarification:required' && evt.payload.sourceWindow === 'quick') {
        setRouting(false);
        setErrorMsg(null);
        setReceipt(null);
        setClarify(evt.payload);
      } else if (evt.type === 'clarification:resolved') {
        setClarify((cur) => (cur?.id === evt.payload.clarifyId ? null : cur));
      } else if (evt.type === 'routing:receipt') {
        setRouting(false);
        setClarify(null);
        setErrorMsg(null);
        setReceipt({
          workspaceId: evt.payload.workspace.id,
          sessionId: evt.payload.session.id,
          action: evt.payload.routing.decision.action,
          confidence: evt.payload.routing.decision.confidence,
          reason: evt.payload.routing.decision.reason,
        });
        if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
        hideTimerRef.current = setTimeout(() => {
          setReceipt(null);
          void window.routerDesktop.hideQuickWindow();
        }, 1250);
      } else if (evt.type === 'routing:error' && evt.payload.sourceWindow === 'quick') {
        setRouting(false);
        setErrorMsg(evt.payload.message);
      }
    });
    return () => {
      unsub();
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, []);

  const handleSubmit = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setText('');
    setErrorMsg(null);
    setReceipt(null);
    setRouting(true);
    void window.routerDesktop.submitPrompt({
      prompt: trimmed,
      sourceWindow: 'quick',
    });
  };

  const handleResolveClarify = (candidate: RoutingCandidate | null) => {
    if (!clarify) return;
    const id = clarify.id;
    setClarify(null);
    void window.routerDesktop.resolveClarification({ clarifyId: id, candidate });
    if (!candidate) {
      void window.routerDesktop.hideQuickWindow();
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (clarify) {
        handleResolveClarify(null);
      } else {
        void window.routerDesktop.hideQuickWindow();
      }
      return;
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen w-screen flex-col p-2.5 select-none">
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: -6 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ type: 'spring', stiffness: 460, damping: 32 }}
          className={`flex flex-1 flex-col overflow-hidden rounded-2xl border bg-[#0e121b]/92 shadow-2xl shadow-black/75 backdrop-blur-2xl ${
            routing ? 'ra-routing-beam border-transparent' : 'border-white/[0.14]'
          }`}
        >
          {/* 主输入行 */}
          <div className="flex items-center gap-3 px-4 py-3.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-400 shadow-md shadow-indigo-500/25">
              {routing ? (
                <Sparkles className="h-4 w-4 animate-pulse text-white" />
              ) : (
                <Layers className="h-4 w-4 text-white" />
              )}
            </div>

            <input
              ref={inputRef}
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="快速派发需求到对应工作区...（支持 @项目名 / #s01）"
              className="flex-1 bg-transparent text-[15px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
            />

            <button
              type="button"
              onClick={() => {
                void window.routerDesktop.hideQuickWindow();
                void window.routerDesktop.openMainWindow();
              }}
              title="打开完整指挥台窗口"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.1] hover:text-zinc-100"
            >
              <ExternalLink className="h-3 w-3" />
              指挥台
            </button>

            <button
              type="button"
              disabled={!text.trim()}
              onClick={handleSubmit}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-indigo-500/85 px-2.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-35"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* 状态回执 / 错误 / 原地歧义候选展开 */}
          <AnimatePresence mode="wait">
            {receipt && (
              <motion.div
                key="receipt"
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="flex items-center justify-between border-t border-white/[0.07] bg-emerald-500/[0.08] px-4 py-2.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span className="font-medium text-emerald-200">已派发</span>
                  <span className="font-mono font-semibold text-white">@{receipt.workspaceId}</span>
                  <span className="font-mono text-cyan-300">#{receipt.sessionId}</span>
                  <span className="truncate text-zinc-400">· {receipt.reason}</span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-emerald-300">
                  {Math.round(receipt.confidence * 100)}%
                </span>
              </motion.div>
            )}

            {errorMsg && (
              <motion.div
                key="error"
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="flex items-center gap-2 border-t border-rose-500/25 bg-rose-950/40 px-4 py-2.5 text-xs text-rose-200"
              >
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                <span className="truncate">{errorMsg}</span>
              </motion.div>
            )}

            {clarify && (
              <motion.div
                key={clarify.id}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="ra-scroll flex-1 space-y-1.5 overflow-y-auto border-t border-white/[0.08] px-3 py-2.5"
              >
                <div className="flex items-center justify-between px-1 text-[11px] text-amber-200">
                  <span>路由存在歧义（{Math.round(clarify.decision.confidence * 100)}%），请选择目标：</span>
                  <button
                    type="button"
                    onClick={() => handleResolveClarify(null)}
                    className="text-zinc-400 hover:text-zinc-200"
                  >
                    取消 (Esc)
                  </button>
                </div>

                {clarify.decision.candidates.map((cand) => {
                  const actionMeta = getActionLabel(cand.action);
                  return (
                    <button
                      key={`${cand.workspaceId}-${cand.action}-${cand.sessionId ?? 'new'}`}
                      type="button"
                      onClick={() => handleResolveClarify(cand)}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-left text-xs transition-colors hover:border-indigo-400/45 hover:bg-indigo-500/18"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold text-zinc-100">
                            @{cand.workspaceId}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] ${actionMeta.className}`}
                          >
                            {actionMeta.text}
                          </span>
                          {cand.sessionId && (
                            <span className="font-mono text-cyan-300">#{cand.sessionId}</span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-zinc-400">
                          {cand.label}
                        </div>
                      </div>
                      <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>

          {!clarify && !receipt && !errorMsg && (
            <div className="flex items-center justify-between border-t border-white/[0.05] px-4 py-1.5 text-[10.5px] text-zinc-500">
              <span>Enter 派发 · Esc 隐藏</span>
              <span>高置信直发后台 · 歧义自动展开确认</span>
            </div>
          )}
        </motion.div>
      </div>
    </MotionConfig>
  );
}
