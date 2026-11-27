import { CornerDownLeft, FlaskConical, Sparkles, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionCard, WorkspaceProfile } from '../../shared/ipc-types.js';
import type { DryRunResult } from '../store/useRouterStore.js';
import { RoutingReceiptCard } from './RoutingReceiptCard.js';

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

interface MentionOption {
  token: string;
  title: string;
  subtitle: string;
  kind: 'workspace' | 'session' | 'flag';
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
  const [dryRun, setDryRun] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (externalDraft) {
      setText((prev) => (prev.trim() ? `${externalDraft} ${prev}` : `${externalDraft} `));
      onConsumeExternalDraft?.();
      textareaRef.current?.focus();
    }
  }, [externalDraft, onConsumeExternalDraft]);

  // 检测末尾 @workspace 或 #session 自动补全
  const mentionQuery = useMemo(() => {
    const match = text.match(/(^|\s)([@#])([^\s]*)$/);
    if (!match) return null;
    return { trigger: match[2] as '@' | '#', query: (match[3] ?? '').toLowerCase() };
  }, [text]);

  const mentionOptions = useMemo<MentionOption[]>(() => {
    if (!mentionQuery) return [];
    const { trigger, query } = mentionQuery;
    if (trigger === '@') {
      return workspaces
        .filter(
          (w) =>
            w.id.toLowerCase().includes(query) ||
            w.name.toLowerCase().includes(query) ||
            w.aliases.some((a) => a.toLowerCase().includes(query)),
        )
        .slice(0, 6)
        .map((w) => ({
          token: `@${w.id}`,
          title: `@${w.id}`,
          subtitle: w.description || w.gitBranch || w.path,
          kind: 'workspace',
        }));
    }

    const base: MentionOption[] = [];
    if ('new'.includes(query)) {
      base.push({
        token: '#new',
        title: '#new',
        subtitle: '强制开启全新会话（跳过复用）',
        kind: 'flag',
      });
    }
    const active = sessions
      .filter(
        (s) =>
          s.status !== 'archived' &&
          (s.id.toLowerCase().includes(query) ||
            s.title.toLowerCase().includes(query) ||
            s.workspaceId.toLowerCase().includes(query)),
      )
      .slice(0, 5)
      .map((s) => ({
        token: `#${s.id}`,
        title: `#${s.id} · ${s.workspaceId}`,
        subtitle: s.title,
        kind: 'session' as const,
      }));
    return [...base, ...active];
  }, [mentionQuery, workspaces, sessions]);

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionQuery?.trigger, mentionQuery?.query]);

  const applyMention = (option: MentionOption) => {
    setText((prev) => prev.replace(/([@#])([^\s]*)$/, `${option.token} `));
    textareaRef.current?.focus();
  };

  const handleSend = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setText('');
    void onSubmit(trimmed, { dryRun });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionOptions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx((i) => (i - 1 + mentionOptions.length) % mentionOptions.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const picked = mentionOptions[mentionIdx];
        if (picked) applyMention(picked);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="shrink-0 border-t border-white/[0.07] bg-black/30 px-5 py-3.5 backdrop-blur-xl">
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
                  Dry-Run 路由演练结果（未实际执行 pi）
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

        {/* @workspace / #session 自动补全菜单 */}
        <AnimatePresence>
          {mentionOptions.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.98 }}
              transition={{ duration: 0.14 }}
              className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-white/[0.12] bg-[#131722]/98 p-1 shadow-2xl shadow-black/70 backdrop-blur-xl"
            >
              {mentionOptions.map((opt, idx) => (
                <button
                  key={opt.token}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyMention(opt);
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                    idx === mentionIdx
                      ? 'bg-indigo-500/20 text-white'
                      : 'text-zinc-300 hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="font-mono font-semibold text-cyan-300">{opt.title}</span>
                  <span className="truncate text-[11px] text-zinc-400">{opt.subtitle}</span>
                </button>
              ))}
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
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入自然语言需求，支持 @项目名 / #s01 / #new（后台真并行，可连续派发）..."
            className="ra-scroll max-h-36 w-full resize-none bg-transparent px-4 pt-3 pb-2 text-[13.5px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />

          <div className="flex items-center justify-between border-t border-white/[0.06] px-3 py-2">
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
                  输入 <code className="font-mono text-zinc-400">@</code> 指定项目，
                  <code className="font-mono text-zinc-400">#</code> 指定会话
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
