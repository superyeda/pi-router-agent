import {
  AlertTriangle,
  Archive,
  ArrowDown,
  CheckCircle2,
  Clock,
  FolderGit2,
  Loader2,
  Repeat2,
  Terminal,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  JobRecord,
  JobRoutingMeta,
  LiveJobState,
  ParsedJobLog,
  SessionCard,
  WorkspaceProfile,
} from '../../shared/ipc-types.js';
import { formatDuration, formatRelativeTime, getAdapterDisplayName } from '../lib/format.js';
import { EmbeddedTerminal } from './EmbeddedTerminal.js';
import { MarkdownView } from './MarkdownView.js';
import { PiSessionConsole } from './PiSessionConsole.js';
import { RoutingReceiptCard } from './RoutingReceiptCard.js';
import { ToolTimeline } from './ToolTimeline.js';

interface SessionDetailProps {
  session: SessionCard | null;
  workspace: WorkspaceProfile | null;
  jobs: JobRecord[];
  liveJobs: Record<string, LiveJobState>;
  parsedLogs: Record<string, ParsedJobLog>;
  routingByJobId: Record<string, JobRoutingMeta>;
  viewMode: 'chat' | 'terminal';
  onAttach: (sessionId: string) => void;
  onExitTerminal: () => void;
  onOpenExternalTerminal: (sessionId: string) => void;
  onArchive: (sessionId: string) => void;
  onFixJob: (job: JobRecord) => void;
  onNotice?: (tone: 'info' | 'success' | 'error', message: string) => void;
}

export function SessionDetail({
  session,
  workspace,
  jobs,
  liveJobs,
  parsedLogs,
  routingByJobId,
  viewMode,
  onAttach,
  onExitTerminal,
  onOpenExternalTerminal,
  onArchive,
  onFixJob,
  onNotice,
}: SessionDetailProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pinnedBottom, setPinnedBottom] = useState(true);

  const orderedJobs = useMemo(() => [...jobs].sort((a, b) => a.seq - b.seq), [jobs]);

  const liveSignature = orderedJobs
    .map((j) => {
      const live = liveJobs[j.id];
      return `${j.id}:${live?.status ?? j.status}:${live?.output.length ?? 0}:${live?.tools.length ?? 0}`;
    })
    .join('|');

  useEffect(() => {
    if (!pinnedBottom) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [liveSignature, session?.id, pinnedBottom]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setPinnedBottom(dist < 72);
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setPinnedBottom(true);
  };

  if (!session) {
    return (
      <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">
        请在左侧选择一个会话查看完整对话与工具执行记录。
      </div>
    );
  }

  if (viewMode === 'terminal') {
    return (
      <EmbeddedTerminal
        session={session}
        workspace={workspace}
        onExitTerminal={onExitTerminal}
        onOpenExternal={onOpenExternalTerminal}
        onArchive={onArchive}
        onNotice={onNotice}
      />
    );
  }

  if (session.adapter === 'pi') {
    return (
      <PiSessionConsole
        session={session}
        workspace={workspace}
        onAttach={onAttach}
        onArchive={onArchive}
        onNotice={onNotice}
      />
    );
  }

  const adapterLabel = getAdapterDisplayName(session.adapter);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* 会话头部信息条 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] bg-black/20 px-5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="rounded-md border border-cyan-400/30 bg-cyan-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-cyan-200">
              #{session.id}
            </span>
            <h2 className="truncate text-sm font-semibold text-zinc-100">{session.title}</h2>
            <span className="rounded-md border border-indigo-400/25 bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-indigo-200">
              {adapterLabel}
            </span>
            {session.status === 'archived' && (
              <span className="rounded-md bg-zinc-700/50 px-1.5 py-0.5 text-[10.5px] text-zinc-400">
                已归档
              </span>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] text-zinc-400">
            <span className="inline-flex items-center gap-1 font-mono text-zinc-300">
              <FolderGit2 className="h-3 w-3 text-indigo-300" />
              {workspace?.name ?? session.workspaceId}
            </span>
            {workspace?.gitBranch && (
              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300">
                {workspace.gitBranch}
              </span>
            )}
            <span>· {session.turnCount} 轮对话</span>
            <span>· 最近活跃 {formatRelativeTime(session.lastActiveAt)}</span>
          </div>

          {session.touchedModules.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1">
              {session.touchedModules.slice(0, 6).map((mod) => (
                <span
                  key={mod}
                  className="rounded-md border border-white/[0.07] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-400"
                >
                  {mod}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => onAttach(session.id)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/30 bg-cyan-500/12 px-3 py-1.5 text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/22"
          >
            <Terminal className="h-3.5 w-3.5" />
            在终端接管 {adapterLabel}
          </button>

          {session.status !== 'archived' && (
            <button
              type="button"
              onClick={() => onArchive(session.id)}
              className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:border-amber-400/30 hover:bg-amber-500/10 hover:text-amber-200"
            >
              <Archive className="h-3.5 w-3.5" />
              归档
            </button>
          )}
        </div>
      </div>

      {/* 对话与任务记录滚动区 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="ra-scroll flex-1 overflow-y-auto px-5 py-5"
      >
        <div className="mx-auto max-w-4xl space-y-6 pb-6">
          {session.summary && (
            <div className="rounded-xl border border-indigo-400/20 bg-indigo-500/[0.07] px-3.5 py-2.5 text-xs text-indigo-100/90">
              <span className="mr-2 font-semibold text-indigo-300">会话摘要</span>
              {session.summary}
            </div>
          )}

          {orderedJobs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/[0.08] py-12 text-center text-xs text-zinc-500">
              该会话尚无桌面日志记录，发送消息或等待同步即可查看。
            </div>
          ) : (
            orderedJobs.map((job) => {
              const live = liveJobs[job.id];
              const parsed = parsedLogs[job.id];
              const routing = live?.routing ?? routingByJobId[job.id];
              const status = live?.status ?? job.status;
              const tools = live && live.tools.length > 0 ? live.tools : parsed?.tools ?? [];
              const content =
                live?.output.trim() || parsed?.reply || job.replyPreview || '';
              const errorText = live?.errorMessage || job.errorMessage;
              const durationMs =
                live?.durationMs ??
                (job.startedAt && job.finishedAt
                  ? Math.max(0, Date.parse(job.finishedAt) - Date.parse(job.startedAt))
                  : undefined);

              return (
                <section key={job.id} className="space-y-3">
                  {/* 用户 Prompt 气泡 */}
                  <div className="flex justify-end">
                    <div className="max-w-[82%] rounded-2xl rounded-tr-sm border border-indigo-400/25 bg-gradient-to-br from-indigo-500/22 to-indigo-600/12 px-4 py-3 text-[13.5px] leading-relaxed text-zinc-100 shadow-sm">
                      <div className="mb-1 flex items-center justify-between gap-3 text-[10.5px] text-indigo-200/75">
                        <span className="font-mono">{job.id}</span>
                        <span>{formatRelativeTime(job.createdAt)}</span>
                      </div>
                      <p className="whitespace-pre-wrap">{job.prompt}</p>
                    </div>
                  </div>

                  {/* 路由决策回执 */}
                  {routing && (
                    <RoutingReceiptCard
                      decision={routing.decision}
                      workspaceId={job.workspaceId}
                      sessionId={job.sessionId}
                      routingMeta={routing}
                    />
                  )}

                  {/* 助手执行与 Markdown 回复卡 */}
                  <div
                    className={`rounded-2xl border bg-[var(--surface-card)] p-4 ${
                      status === 'running'
                        ? 'border-cyan-400/30'
                        : status === 'failed'
                          ? 'border-rose-500/30'
                          : 'border-white/[0.08]'
                    }`}
                  >
                    <div className="mb-3 flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        {status === 'running' ? (
                          <span className="inline-flex items-center gap-1.5 text-cyan-300">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            {adapterLabel} 正在处理...
                          </span>
                        ) : status === 'queued' ? (
                          <span className="inline-flex items-center gap-1.5 text-amber-300">
                            <Clock className="h-3.5 w-3.5" />
                            同会话 FIFO 排队等待中...
                          </span>
                        ) : status === 'failed' ? (
                          <span className="inline-flex items-center gap-1.5 text-rose-300">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            执行失败
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-emerald-300">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {adapterLabel} 回复
                          </span>
                        )}
                        {durationMs !== undefined && (
                          <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                            {formatDuration(durationMs)}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => onFixJob(job)}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-[11px] text-zinc-400 transition-colors hover:border-amber-400/35 hover:text-amber-200"
                      >
                        <Repeat2 className="h-3 w-3" />
                        纠偏重派
                      </button>
                    </div>

                    {tools.length > 0 && (
                      <div className="mb-3">
                        <ToolTimeline tools={tools} defaultOpen={status === 'running'} />
                      </div>
                    )}

                    {content ? (
                      <MarkdownView content={content} streaming={status === 'running'} />
                    ) : status === 'running' ? (
                      <div className="flex items-center gap-2 py-2 text-xs text-zinc-400">
                        <span>正在思考与读取上下文</span>
                        <span className="ra-stream-caret" aria-hidden="true" />
                      </div>
                    ) : null}

                    {status === 'failed' && errorText && (
                      <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-950/35 px-3 py-2.5 font-mono text-xs text-rose-200">
                        {errorText}
                      </div>
                    )}
                  </div>
                </section>
              );
            })
          )}
        </div>
      </div>

      {/* 智能回到底部浮钮 */}
      <AnimatePresence>
        {!pinnedBottom && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 12, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.92 }}
            onClick={scrollToBottom}
            className="absolute right-6 bottom-5 inline-flex items-center gap-1.5 rounded-full border border-indigo-400/35 bg-[#121622]/95 px-3.5 py-1.5 text-xs font-medium text-indigo-200 shadow-lg shadow-black/50 backdrop-blur-md hover:bg-indigo-500/20"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            回到底部
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
