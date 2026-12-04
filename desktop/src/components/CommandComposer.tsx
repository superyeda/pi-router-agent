import { CornerDownLeft, FlaskConical, Sparkles, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { PiCommandInfo, SessionCard, WorkspaceProfile } from '../../shared/ipc-types.js';
import {
  extractExplicitWorkspaceId,
  getQuickQuery,
  getQuickSuggestions,
  insertQuickSuggestion,
  type Suggestion,
  type SuggestionCategory,
} from '../../shared/quick-suggestions.js';
import type { DryRunResult } from '../store/useRouterStore.js';
import { RoutingReceiptCard } from './RoutingReceiptCard.js';

const CATEGORY_BADGE: Record<SuggestionCategory, { text: string; className: string }> = {
  workspace: { text: '项目', className: 'border-indigo-400/30 bg-indigo-500/15 text-indigo-200' },
  session: { text: '会话', className: 'border-cyan-400/30 bg-cyan-500/15 text-cyan-200' },
  skill: { text: 'Skill', className: 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200' },
  prompt: { text: '模板', className: 'border-amber-400/30 bg-amber-500/15 text-amber-200' },
  extension: { text: '扩展', className: 'border-fuchsia-400/30 bg-fuchsia-500/15 text-fuchsia-200' },
  builtin: { text: 'Pi指令', className: 'border-zinc-400/25 bg-white/[0.06] text-zinc-300' },
};

interface CommandComposerProps {
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  routingInFlight: number;
  externalDraft?: string | null;
  onConsumeExternalDraft?: () => void;
  dryRunResult: DryRunResult | null;
  onClearDryRun: () => void;
  onSubmit: (prompt: string, opts?: { dryRun?: boolean }) => Promise<unknown>;
}

export function CommandComposer({
  workspaces,
  sessions,
  routingInFlight,
  externalDraft,
  onConsumeExternalDraft,
  dryRunResult,
  onClearDryRun,
  onSubmit,
}: CommandComposerProps) {
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [dryRun, setDryRun] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [piCommandsByWs, setPiCommandsByWs] = useState<Record<string, PiCommandInfo[]>>({});
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (externalDraft) {
      setText((prev) => {
        const trimmedDraft = externalDraft.trim();
        const isFullExample = trimmedDraft.includes(' ');
        const next = prev.trim()
          ? isFullExample
            ? `${prev.trimEnd()}\n${trimmedDraft}`
            : `${trimmedDraft} ${prev}`
          : isFullExample
            ? trimmedDraft
            : `${trimmedDraft} `;
        setCaret(next.length);
        return next;
      });
      setDismissed(true);
      onConsumeExternalDraft?.();
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [externalDraft, onConsumeExternalDraft]);

  const explicitWorkspaceId = useMemo(
    () => extractExplicitWorkspaceId(text, workspaces),
    [text, workspaces],
  );

  // 检测光标处 @workspace / #session / /pi-command 自动补全
  const mentionQuery = useMemo(
    () => (dismissed ? null : getQuickQuery(text, caret)),
    [dismissed, text, caret],
  );

  useEffect(() => {
    if (mentionQuery?.trigger !== '/') return;
    const cacheKey = explicitWorkspaceId ?? '__global__';
    if (piCommandsByWs[cacheKey]) return;
    let active = true;
    void window.routerDesktop
      .getPiCommands(explicitWorkspaceId ?? undefined)
      .then((list) => {
        if (!active) return;
        setPiCommandsByWs((prev) => ({ ...prev, [cacheKey]: list }));
      })
      .catch(() => {
        // 扫描失败时静默降级
      });
    return () => {
      active = false;
    };
  }, [mentionQuery?.trigger, explicitWorkspaceId, piCommandsByWs]);

  const mentionOptions = useMemo<Suggestion[]>(() => {
    if (!mentionQuery) return [];
    const cacheKey = explicitWorkspaceId ?? '__global__';
    const commands = piCommandsByWs[cacheKey] ?? piCommandsByWs.__global__ ?? [];
    return getQuickSuggestions(
      mentionQuery,
      workspaces,
      sessions,
      mentionQuery.trigger !== '@' ? explicitWorkspaceId : null,
      commands,
    );
  }, [mentionQuery, explicitWorkspaceId, piCommandsByWs, workspaces, sessions]);

  const activeIdx = Math.min(mentionIdx, Math.max(0, mentionOptions.length - 1));

  const applyMention = (option: Suggestion) => {
    if (!mentionQuery) return;
    const next = insertQuickSuggestion(text, mentionQuery, option);
    setText(next.text);
    setCaret(next.caret);
    setMentionIdx(0);
    setDismissed(true);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const handleSend = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setText('');
    setCaret(0);
    setDismissed(false);
    void onSubmit(trimmed, { dryRun });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (mentionOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((activeIdx + 1) % mentionOptions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx((activeIdx - 1 + mentionOptions.length) % mentionOptions.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const picked = mentionOptions[activeIdx];
        if (picked) applyMention(picked);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissed(true);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="shrink-0 border-t border-white/[0.07] bg-black/30 px-5 py-2.5 backdrop-blur-xl">
      <div className="relative mx-auto max-w-4xl">
        {/* Dry-Run 演练结果浮卡 */}
        <AnimatePresence>
          {dryRunResult && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              className="mb-2.5 rounded-2xl border border-indigo-400/30 bg-[#121726]/95 p-3 shadow-xl"
            >
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-indigo-200">
                  <FlaskConical className="h-3.5 w-3.5 text-cyan-300" />
                  Dry-Run 路由演练结果（未实际执行 Agent）
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const p = dryRunResult.prompt;
                      onClearDryRun();
                      void onSubmit(p, { dryRun: false });
                    }}
                    className="rounded-lg bg-indigo-500/25 px-2.5 py-0.5 text-[11px] font-medium text-indigo-100 hover:bg-indigo-500/35"
                  >
                    立即真实派发
                  </button>
                  <button
                    type="button"
                    onClick={onClearDryRun}
                    className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <RoutingReceiptCard
                decision={dryRunResult.decision}
                workspaceId={dryRunResult.workspace?.id ?? dryRunResult.decision.workspaceId ?? '未命中'}
                sessionId={dryRunResult.session?.id ?? dryRunResult.decision.sessionId}
                defaultExpanded
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* @workspace / / 或 #session 自动补全菜单 */}
        <AnimatePresence>
          {mentionOptions.length > 0 && (
            <motion.div
              role="listbox"
              aria-label="派发候选"
              initial={{ opacity: 0, y: 6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.98 }}
              transition={{ duration: 0.14 }}
              className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-white/[0.12] bg-[#131722]/98 p-1 shadow-2xl shadow-black/70 backdrop-blur-xl"
            >
              {mentionOptions.map((opt, idx) => {
                const badge = opt.category ? CATEGORY_BADGE[opt.category] : null;
                return (
                  <button
                    key={`${opt.category ?? 'opt'}-${opt.token}`}
                    type="button"
                    role="option"
                    aria-selected={idx === activeIdx}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyMention(opt);
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                      idx === activeIdx
                        ? 'bg-indigo-500/20 text-white'
                        : 'text-zinc-300 hover:bg-white/[0.05]'
                    }`}
                  >
                    <div className="flex min-w-0 shrink-0 items-center gap-2">
                      {badge && (
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}>
                          {badge.text}
                        </span>
                      )}
                      <span className="font-mono font-semibold text-cyan-300">{opt.label}</span>
                    </div>
                    <span className="truncate text-[11px] text-zinc-400">{opt.detail}</span>
                  </button>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>

        {/* 主输入卡片（路由期间激活流光边框 ra-routing-beam） */}
        <div
          className={`rounded-2xl border bg-[#121621]/90 transition-all focus-within:border-indigo-400/45 focus-within:shadow-lg focus-within:shadow-indigo-950/40 ${
            routingInFlight > 0
              ? 'ra-routing-beam border-transparent'
              : 'border-white/[0.1]'
          }`}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              setMentionIdx(0);
              setDismissed(false);
            }}
            onSelect={(e) => {
              const pos = e.currentTarget.selectionStart ?? text.length;
              if (pos !== caret) {
                setCaret(pos);
                setMentionIdx(0);
                setDismissed(false);
              }
            }}
            onKeyDown={handleKeyDown}
            placeholder="输入自然语言需求 · @ 选项目 · # 选会话/新建 · / 调用 Pi 技能与指令..."
            className="ra-scroll ra-composer-input resize-none bg-transparent px-4 pt-2.5 pb-1.5 text-[13.5px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />

          <div className="flex items-center justify-between border-t border-white/[0.06] px-3 py-1.5">
            <div className="flex items-center gap-2 text-[11px] text-zinc-500">
              <button
                type="button"
                onClick={() => setDryRun((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                  dryRun
                    ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <FlaskConical className="h-3 w-3" />
                演练模式
              </button>

              {routingInFlight > 0 ? (
                <span className="inline-flex items-center gap-1.5 text-indigo-300">
                  <Sparkles className="h-3 w-3 animate-pulse" />
                  正在智能路由 ({routingInFlight})...
                </span>
              ) : (
                <span className="hidden sm:inline">
                  <code className="font-mono text-zinc-400">@</code> 项目 ·{' '}
                  <code className="font-mono text-zinc-400">#</code> 会话 ·{' '}
                  <code className="font-mono text-zinc-400">/</code> Pi 技能/指令
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={!text.trim()}
              onClick={handleSend}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-md shadow-indigo-500/20 transition-all hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span>{dryRun ? '演练路由' : '派发任务'}</span>
              <CornerDownLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
