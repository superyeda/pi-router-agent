import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Loader2,
  Repeat2,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useMemo } from 'react';
import type {
  JobRecord,
  JobRoutingMeta,
  LiveJobState,
  RoutingLogRecord,
  SessionCard,
} from '../../shared/ipc-types.js';
import { formatDuration, formatRelativeTime, getConfidenceTone } from '../lib/format.js';
import { RoutingReceiptCard } from './RoutingReceiptCard.js';
import { ToolTimeline } from './ToolTimeline.js';

function cleanPreviewText(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, '[代码块]')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

interface MissionFeedProps {
  jobs: JobRecord[];
  sessions: SessionCard[];
  auditLogs: RoutingLogRecord[];
  liveJobs: Record<string, LiveJobState>;
  routingByJobId: Record<string, JobRoutingMeta>;
  recentlyCompletedJobIds: Record<string, boolean>;
  selectedWorkspaceId: string | null;
  onOpenSession: (sessionId: string) => void;
  onFixJob: (job: JobRecord) => void;
  onAttachSession: (sessionId: string) => void;
}

export function MissionFeed({
  jobs,
  sessions,
  auditLogs,
  liveJobs,
  routingByJobId,
  recentlyCompletedJobIds,
  selectedWorkspaceId,
  onOpenSession,
  onFixJob,
  onAttachSession,
}: MissionFeedProps) {
  const sessionMap = useMemo(
    () => new Map(sessions.map((s) => [s.id, s])),
    [sessions],
  );

  // 为历史任务匹配最近的路由审计记录（展示历史置信度与命中理由）
  const auditByJobKey = useMemo(() => {
    const map = new Map<string, RoutingLogRecord>();
    for (const log of auditLogs) {
      const key = `${log.sessionId ?? ''}::${log.prompt.trim()}`;
      if (!map.has(key)) map.set(key, log);
    }
    return map;
  }, [auditLogs]);

  const visibleJobs = useMemo(() => {
    const filtered = selectedWorkspaceId
      ? jobs.filter((j) => j.workspaceId === selectedWorkspaceId)
      : jobs;

    // 运行中与排队任务优先置顶，其次按最新顺序展示
    const priority = (status: JobRecord['status']) => {
      if (status === 'running') return 0;
      if (status === 'queued') return 1;
      return 2;
    };
    return [...filtered].sort((a, b) => {
      const pa = priority(liveJobs[a.id]?.status ?? a.status);
      const pb = priority(liveJobs[b.id]?.status ?? b.status);
      if (pa !== pb) return pa - pb;
      return b.seq - a.seq;
    });
  }, [jobs, liveJobs, selectedWorkspaceId]);

  if (visibleJobs.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="max-w-md space-y-3"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-indigo-400/25 bg-gradient-to-br from-indigo-500/20 to-cyan-500/15 shadow-lg shadow-indigo-950/50">
            <Sparkles className="h-6 w-6 text-indigo-300" />
          </div>
          <h2 className="text-base font-semibold text-zinc-100">
            多工作区 AI 研发指挥台已就绪
          </h2>
          <p className="text-xs leading-relaxed text-zinc-400">
            在下方直接输入自然语言需求，系统会自动识别目标项目与活跃会话并并发派发；也可以随时按{' '}
            <kbd className="rounded border border-white/15 bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-zinc-200">
              ⌘⇧R
            </kbd>{' '}
            呼出悬浮快搜条。
          </p>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="ra-scroll flex-1 overflow-y-auto px-5 py-4">
      <div className="mx-auto max-w-4xl space-y-3 pb-4">
        <AnimatePresence initial={false}>
          {visibleJobs.map((job) => {
            const live = liveJobs[job.id];
            const status = live?.status ?? job.status;
            const routing = live?.routing ?? routingByJobId[job.id];
            const session = sessionMap.get(job.sessionId);
            const matchedAudit = !routing
              ? auditByJobKey.get(`${job.sessionId}::${job.prompt.trim()}`)
              : undefined;
            const justCompleted = Boolean(recentlyCompletedJobIds[job.id]);
            const rawPreview =
              live?.output.trim() || job.replyPreview || live?.errorMessage || job.errorMessage;
            const previewText = status === 'failed' ? rawPreview : cleanPreviewText(rawPreview);
            const durationMs =
              live?.durationMs ??
              (job.startedAt && job.finishedAt
                ? Math.max(0, Date.parse(job.finishedAt) - Date.parse(job.startedAt))
                : undefined);

            return (
              <motion.article
                key={job.id}
                layout
                initial={{ opacity: 0, y: 12, scale: 0.99 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.97 }}
                transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                className={`group rounded-2xl border bg-[var(--surface-card)] p-4 backdrop-blur-md transition-colors ${
                  status === 'running'
                    ? 'border-cyan-400/30 shadow-lg shadow-cyan-950/20'
                    : status === 'queued'
                      ? 'border-amber-400/25'
                      : status === 'failed'
                        ? 'border-rose-500/30'
                        : 'border-white/[0.08] hover:border-white/[0.14]'
                } ${justCompleted ? 'ra-complete-flash' : ''}`}
              >
                {/* 头部状态与操作 */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {status === 'running' ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/30 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-medium text-cyan-200">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        执行中
                      </span>
                    ) : status === 'queued' ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200">
                        <Clock className="h-3 w-3" />
                        排队中{live?.queueDepth ? ` (#${live.queueDepth})` : ''}
                      </span>
                    ) : status === 'completed' ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        已完成
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/30 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-medium text-rose-300">
                        <AlertTriangle className="h-3 w-3" />
                        失败
                      </span>
                    )}

                    <span className="font-mono text-xs font-semibold text-zinc-300">{job.id}</span>
                    <button
                      type="button"
                      onClick={() => onOpenSession(job.sessionId)}
                      className="inline-flex items-center gap-1 rounded-md bg-white/[0.06] px-2 py-0.5 font-mono text-[11.5px] text-cyan-300 transition-colors hover:bg-cyan-500/20"
                    >
                      #{job.sessionId}
                    </button>
                    <span className="font-mono text-xs font-medium text-zinc-200">
                      @{job.workspaceId}
                    </span>
                    {session?.title && (
                      <span className="hidden truncate text-xs text-zinc-400 sm:inline">
                        · {session.title}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                    {durationMs !== undefined && (
                      <span className="font-mono tabular-nums text-zinc-400">
                        {formatDuration(durationMs)}
                      </span>
                    )}
                    <span>{formatRelativeTime(job.createdAt)}</span>

                    <button
                      type="button"
                      onClick={() => onFixJob(job)}
                      title="路由错了？一键纠偏重派 (/fix)"
                      className="ml-1 inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-amber-400/35 hover:bg-amber-500/10 hover:text-amber-200"
                    >
                      <Repeat2 className="h-3 w-3" />
                      纠偏
                    </button>

                    <button
                      type="button"
                      onClick={() => onAttachSession(job.sessionId)}
                      title="在终端接管原生 pi"
                      className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-cyan-400/35 hover:bg-cyan-500/10 hover:text-cyan-200"
                    >
                      <Terminal className="h-3 w-3" />
                    </button>

                    <button
                      type="button"
                      onClick={() => onOpenSession(job.sessionId)}
                      className="inline-flex items-center gap-0.5 rounded-lg border border-indigo-400/25 bg-indigo-500/12 px-2 py-1 text-[11px] font-medium text-indigo-200 transition-colors hover:bg-indigo-500/22"
                    >
                      详情
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* 用户需求 */}
                <p className="mt-2.5 text-[13.5px] font-medium leading-relaxed text-zinc-100">
                  {job.prompt}
                </p>

                {/* 路由决策回执（实时完整回执或历史审计摘要） */}
                {routing ? (
                  <div className="mt-2.5">
                    <RoutingReceiptCard
                      decision={routing.decision}
                      workspaceId={job.workspaceId}
                      sessionId={job.sessionId}
                      routingMeta={routing}
                      compact
                    />
                  </div>
                ) : matchedAudit ? (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-1.5 text-[11px]">
                    <span className="truncate text-zinc-400">
                      路由依据：{matchedAudit.reason}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      <div className="h-1.5 w-14 overflow-hidden rounded-full bg-white/10">
                        <div
                          style={{
                            width: `${Math.max(8, Math.round(matchedAudit.confidence * 100))}%`,
                          }}
                          className={`h-full rounded-full bg-gradient-to-r ${
                            getConfidenceTone(matchedAudit.confidence).barClass
                          }`}
                        />
                      </div>
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          getConfidenceTone(matchedAudit.confidence).textClass
                        }`}
                      >
                        {Math.round(matchedAudit.confidence * 100)}%
                      </span>
                    </div>
                  </div>
                ) : null}

                {/* 工具步进动态胶囊 */}
                {live && live.tools.length > 0 && (
                  <div className="mt-2.5">
                    <ToolTimeline tools={live.tools} compact />
                  </div>
                )}

                {/* 输出预览 / 流式正文片段 */}
                {previewText && (
                  <div
                    onClick={() => onOpenSession(job.sessionId)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') onOpenSession(job.sessionId);
                    }}
                    className={`mt-3 cursor-pointer rounded-xl border px-3 py-2.5 text-xs leading-relaxed transition-colors ${
                      status === 'failed'
                        ? 'border-rose-500/25 bg-rose-950/25 text-rose-200'
                        : 'border-white/[0.06] bg-black/30 text-zinc-300 hover:border-white/[0.12]'
                    }`}
                  >
                    <p className="line-clamp-3 whitespace-pre-wrap">
                      {previewText}
                      {status === 'running' && <span className="ra-stream-caret" aria-hidden="true" />}
                    </p>
                  </div>
                )}
              </motion.article>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
}
