import {
  ChevronDown,
  ChevronRight,
  GitBranch,
  Loader2,
  Repeat2,
  Search,
  Sparkles,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { type KeyboardEvent, useMemo, useState } from 'react';
import type {
  JobRecord,
  JobRoutingMeta,
  LiveJobState,
  RoutingLogRecord,
  SessionCard,
  WorkspaceProfile,
} from '../../shared/ipc-types.js';
import { formatDuration, formatRelativeTime } from '../lib/format.js';
import {
  buildFeedSections,
  type FeedCounts,
  type FeedStatusFilter,
  type ResolvedFeedItem,
  type UnifiedRouteBadge,
} from '../../shared/mission-feed.js';

interface MissionFeedProps {
  jobs: JobRecord[];
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  auditLogs: RoutingLogRecord[];
  liveJobs: Record<string, LiveJobState>;
  routingByJobId: Record<string, JobRoutingMeta>;
  recentlyCompletedJobIds: Record<string, boolean>;
  selectedWorkspaceId: string | null;
  onClearWorkspaceFilter: () => void;
  onOpenSession: (sessionId: string) => void;
  onFixJob: (job: JobRecord) => void;
  onAttachSession: (sessionId: string) => void;
  onQuickPrompt: (draft: string) => void;
}

function handleCardKeyDown(e: KeyboardEvent<HTMLElement>, onActivate: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    onActivate();
  }
}

function LayerPill({
  badge,
  size = 'sm',
}: {
  badge: UnifiedRouteBadge;
  size?: 'sm' | 'xs';
}) {
  const detailParts = [
    badge.sourceLabel,
    `置信度 ${badge.confidencePct}%`,
    badge.actionLabel,
    badge.reason,
  ].filter(Boolean);

  return (
    <span
      title={detailParts.join(' · ')}
      className={`inline-flex shrink-0 items-center rounded border font-mono font-medium ${badge.layerClass} ${
        size === 'xs' ? 'px-1 py-0 text-[10px] leading-4' : 'px-1.5 py-0.5 text-[10.5px]'
      }`}
    >
      {badge.layerCode}
    </span>
  );
}

function HoverActionButtons({
  job,
  onFixJob,
  onAttachSession,
  visibilityClass = 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
}: {
  job: JobRecord;
  onFixJob: (job: JobRecord) => void;
  onAttachSession: (sessionId: string) => void;
  visibilityClass?: string;
}) {
  return (
    <div className={`flex items-center gap-1 transition-opacity ${visibilityClass}`}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onFixJob(job);
        }}
        title="路由错了？纠偏重派 (/fix)"
        aria-label={`纠偏重派任务 ${job.id}`}
        className="rounded-md border border-white/[0.08] bg-white/[0.04] p-1 text-zinc-300 transition-colors hover:border-amber-400/40 hover:bg-amber-500/15 hover:text-amber-200"
      >
        <Repeat2 className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onAttachSession(job.sessionId);
        }}
        title="在终端接管原生 pi"
        aria-label={`在终端接管会话 #${job.sessionId}`}
        className="rounded-md border border-white/[0.08] bg-white/[0.04] p-1 text-zinc-300 transition-colors hover:border-cyan-400/40 hover:bg-cyan-500/15 hover:text-cyan-200"
      >
        <Terminal className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function RouteDetailPanel({
  badge,
  sessionId,
}: {
  badge: UnifiedRouteBadge;
  sessionId: string;
}) {
  return (
    <div className="mt-2 space-y-1 rounded-lg bg-white/[0.035] px-3 py-2 text-[11.5px] text-zinc-300">
      <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-400">
        <div className="flex flex-wrap items-center gap-2">
          {badge.sourceLabel && <span className="font-mono text-zinc-200">{badge.sourceLabel}</span>}
          {badge.actionLabel && (
            <span className="inline-flex items-center gap-1 text-zinc-300">
              {badge.actionLabel}
              {badge.sourceSessionId ? (
                <span className="inline-flex items-center gap-1 font-mono text-amber-200">
                  <GitBranch className="h-3 w-3" />#{badge.sourceSessionId} → #{sessionId}
                </span>
              ) : null}
            </span>
          )}
          {badge.clarified && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10.5px] text-amber-200">
              人工确认
            </span>
          )}
        </div>
        {badge.latencyMs !== undefined && badge.latencyMs > 0 && (
          <span className="font-mono text-[11px] tabular-nums text-zinc-400">
            路由耗时 {formatDuration(badge.latencyMs)}
          </span>
        )}
      </div>

      <p className="leading-relaxed text-zinc-200">
        <span className="text-zinc-400">路由依据：</span>
        {badge.reason}
      </p>

      {badge.breakdown && (
        <code className="block truncate rounded bg-black/35 px-2 py-0.5 font-mono text-[10.5px] text-cyan-200/85">
          {badge.breakdown}
        </code>
      )}
    </div>
  );
}

function FeedHeader({
  selectedWorkspaceId,
  counts,
  statusFilter,
  searchQuery,
  onClearWorkspaceFilter,
  onChangeStatusFilter,
  onChangeSearchQuery,
}: {
  selectedWorkspaceId: string | null;
  counts: FeedCounts;
  statusFilter: FeedStatusFilter;
  searchQuery: string;
  onClearWorkspaceFilter: () => void;
  onChangeStatusFilter: (next: FeedStatusFilter) => void;
  onChangeSearchQuery: (next: string) => void;
}) {
  const filters: Array<{ id: FeedStatusFilter; label: string; count?: number }> = [
    { id: 'all', label: '全部' },
    { id: 'active', label: '进行中', count: counts.active > 0 ? counts.active : undefined },
    { id: 'failed', label: '失败', count: counts.failed > 0 ? counts.failed : undefined },
  ];

  return (
    <div className="shrink-0 border-b border-white/[0.07] bg-black/20 px-5 py-2.5">
      <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {selectedWorkspaceId ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-400/30 bg-indigo-500/15 px-2.5 py-1 text-xs font-medium text-indigo-100">
              <span className="font-mono">@{selectedWorkspaceId}</span>
              <button
                type="button"
                onClick={onClearWorkspaceFilter}
                aria-label="清除工作区筛选"
                title="查看全部工作区"
                className="rounded p-0.5 text-indigo-200/80 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ) : (
            <h1 className="text-xs font-semibold tracking-wide text-zinc-100">全部任务</h1>
          )}

          {counts.total > 0 && (
            <span className="font-mono text-[11px] tabular-nums text-zinc-500">
              {counts.total}
            </span>
          )}

          {counts.active > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-200">
              <span className="ra-pulse-dot h-1.5 w-1.5 rounded-full bg-cyan-400 text-cyan-400" />
              <span className="tabular-nums">{counts.active} 进行中</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="任务状态筛选"
            className="flex items-center rounded-lg border border-white/[0.08] bg-black/35 p-0.5"
          >
            {filters.map((item) => {
              const active = statusFilter === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeStatusFilter(item.id)}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                    active
                      ? 'bg-white/[0.12] text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.count !== undefined && (
                    <span
                      className={`font-mono text-[10.5px] tabular-nums ${
                        item.id === 'failed'
                          ? 'text-rose-300'
                          : active
                            ? 'text-cyan-200'
                            : 'text-zinc-500'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onChangeSearchQuery(e.target.value)}
              placeholder="搜索任务 / #会话..."
              aria-label="搜索任务"
              className="h-7 w-40 rounded-lg border border-white/[0.08] bg-white/[0.03] pr-7 pl-8 text-xs text-zinc-200 placeholder:text-zinc-500 transition-colors focus:w-52 focus:border-indigo-400/40 focus:bg-white/[0.05] focus:outline-none sm:w-44"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onChangeSearchQuery('')}
                aria-label="清空搜索"
                className="absolute right-1.5 rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function RunningJobCard({
  item,
  routeExpanded,
  onToggleRoute,
  onOpenSession,
  onFixJob,
  onAttachSession,
}: {
  item: ResolvedFeedItem;
  routeExpanded: boolean;
  onToggleRoute: () => void;
  onOpenSession: (sessionId: string) => void;
  onFixJob: (job: JobRecord) => void;
  onAttachSession: (sessionId: string) => void;
}) {
  const { job, session, routeBadge, previewText, durationMs, activeTool, toolCount } = item;

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 10, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 420, damping: 34 }}
      role="button"
      tabIndex={0}
      onClick={() => onOpenSession(job.sessionId)}
      onKeyDown={(e) => handleCardKeyDown(e, () => onOpenSession(job.sessionId))}
      className="group cursor-pointer rounded-2xl border border-cyan-400/30 bg-[var(--surface-card)] px-4 py-3.5 shadow-lg shadow-cyan-950/20 backdrop-blur-md transition-colors hover:border-cyan-400/45 focus-visible:outline-2 focus-visible:outline-cyan-400/60"
    >
      {/* 第一行（主角）：脉冲指示 + Prompt + 耗时与渐显快捷操作 */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="ra-pulse-dot mt-1.5 h-2 w-2 shrink-0 rounded-full bg-cyan-400 text-cyan-400" />
          <h3 className="line-clamp-2 text-[14px] font-semibold leading-snug text-zinc-100">
            {job.prompt}
          </h3>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <HoverActionButtons
            job={job}
            onFixJob={onFixJob}
            onAttachSession={onAttachSession}
          />
          <span className="font-mono text-xs tabular-nums text-cyan-300">
            {durationMs !== undefined ? formatDuration(durationMs) : formatRelativeTime(job.createdAt)}
          </span>
        </div>
      </div>

      {/* 第二行：轻元信息 + 统一路由标签 + 当前工具进度 */}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 pl-4.5 text-xs text-zinc-400">
        <span className="font-mono font-medium text-zinc-200">@{job.workspaceId}</span>
        <span className="text-zinc-600">·</span>
        <span className="font-mono text-cyan-300">#{job.sessionId}</span>
        {session?.title && (
          <>
            <span className="hidden text-zinc-600 sm:inline">·</span>
            <span className="hidden max-w-[200px] truncate text-zinc-400 sm:inline">
              {session.title}
            </span>
          </>
        )}

        {routeBadge && (
          <>
            <span className="text-zinc-600">·</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleRoute();
              }}
              aria-expanded={routeExpanded}
              className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-medium transition-all hover:brightness-110 ${routeBadge.layerClass}`}
            >
              <span>{routeBadge.shortLabel}</span>
              <ChevronDown
                className={`h-3 w-3 transition-transform duration-150 ${routeExpanded ? 'rotate-180' : ''}`}
              />
            </button>
          </>
        )}

        {activeTool && (
          <>
            <span className="text-zinc-600">·</span>
            <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[11.5px] text-cyan-200/90">
              {activeTool.status === 'running' ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-cyan-300" />
              ) : (
                <Wrench className="h-3 w-3 shrink-0 text-cyan-400/80" />
              )}
              <span className="truncate">
                {activeTool.toolName}
                {activeTool.summary && activeTool.summary !== activeTool.toolName
                  ? ` ${activeTool.summary}`
                  : ''}
              </span>
              {toolCount > 1 && <span className="shrink-0 text-zinc-500">({toolCount} 步)</span>}
            </span>
          </>
        )}
      </div>

      {routeExpanded && routeBadge && (
        <div className="pl-4.5">
          <RouteDetailPanel badge={routeBadge} sessionId={job.sessionId} />
        </div>
      )}

      {/* 第三行：无边框柔和流式预览 */}
      {previewText && (
        <div className="mt-2.5 pl-4.5">
          <p className="line-clamp-3 border-l-2 border-cyan-400/45 pl-3 text-xs leading-relaxed text-zinc-300">
            {previewText}
            <span className="ra-stream-caret" aria-hidden="true" />
          </p>
        </div>
      )}
    </motion.article>
  );
}

function QueuedJobRow({
  item,
  onOpenSession,
  onFixJob,
  onAttachSession,
}: {
  item: ResolvedFeedItem;
  onOpenSession: (sessionId: string) => void;
  onFixJob: (job: JobRecord) => void;
  onAttachSession: (sessionId: string) => void;
}) {
  const { job, live, routeBadge } = item;

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98 }}
      role="button"
      tabIndex={0}
      onClick={() => onOpenSession(job.sessionId)}
      onKeyDown={(e) => handleCardKeyDown(e, () => onOpenSession(job.sessionId))}
      className="group flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-amber-400/25 bg-[var(--surface-card)] px-3.5 py-2 text-xs transition-colors hover:border-amber-400/40 focus-visible:outline-2 focus-visible:outline-amber-400/60"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
        <span className="truncate font-medium text-zinc-200">{job.prompt}</span>
        <span className="hidden shrink-0 font-mono text-zinc-400 sm:inline">
          @{job.workspaceId} · #{job.sessionId}
        </span>
        {routeBadge && <LayerPill badge={routeBadge} />}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <HoverActionButtons
          job={job}
          onFixJob={onFixJob}
          onAttachSession={onAttachSession}
        />
        <span className="font-mono text-[11.5px] text-amber-300">
          排队{live?.queueDepth ? ` #${live.queueDepth}` : ''}
        </span>
      </div>
    </motion.div>
  );
}

function HistoryJobRow({
  item,
  onOpenSession,
  onFixJob,
  onAttachSession,
}: {
  item: ResolvedFeedItem;
  onOpenSession: (sessionId: string) => void;
  onFixJob: (job: JobRecord) => void;
  onAttachSession: (sessionId: string) => void;
}) {
  const { job, status, routeBadge, previewText, durationMs, justCompleted } = item;
  const isFailed = status === 'failed';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpenSession(job.sessionId)}
      onKeyDown={(e) => handleCardKeyDown(e, () => onOpenSession(job.sessionId))}
      className={`group cursor-pointer px-4 py-2.5 transition-colors hover:bg-white/[0.035] focus-visible:bg-white/[0.04] focus-visible:outline-none ${
        justCompleted ? 'ra-complete-flash' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span
            title={isFailed ? '执行失败' : '已完成'}
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
              isFailed ? 'bg-rose-400' : 'bg-emerald-400/85'
            }`}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium text-zinc-100">{job.prompt}</div>
            {previewText && (
              <p
                className={`mt-0.5 truncate text-xs ${
                  isFailed ? 'text-rose-300/90' : 'text-zinc-400'
                }`}
              >
                {previewText}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 pt-0.5 text-xs">
          {routeBadge && <LayerPill badge={routeBadge} />}
          <span className="hidden font-mono text-zinc-400 sm:inline">@{job.workspaceId}</span>

          <div className="flex items-center">
            <div className="hidden group-hover:flex group-focus-within:flex">
              <HoverActionButtons
                job={job}
                onFixJob={onFixJob}
                onAttachSession={onAttachSession}
                visibilityClass="opacity-100"
              />
            </div>
            <span className="font-mono text-[11.5px] tabular-nums text-zinc-500 group-hover:hidden group-focus-within:hidden">
              {durationMs !== undefined ? `${formatDuration(durationMs)} · ` : ''}
              {formatRelativeTime(job.createdAt)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function OlderHistoryChip({
  item,
  onOpenSession,
  onFixJob,
  onAttachSession,
}: {
  item: ResolvedFeedItem;
  onOpenSession: (sessionId: string) => void;
  onFixJob: (job: JobRecord) => void;
  onAttachSession: (sessionId: string) => void;
}) {
  const { job, status, routeBadge, previewText } = item;
  const isFailed = status === 'failed';
  const tooltip = previewText ? `${job.prompt}\n${previewText}` : job.prompt;

  return (
    <div
      role="button"
      tabIndex={0}
      title={tooltip}
      onClick={() => onOpenSession(job.sessionId)}
      onKeyDown={(e) => handleCardKeyDown(e, () => onOpenSession(job.sessionId))}
      className={`group flex cursor-pointer flex-col justify-between gap-1.5 rounded-xl border px-3 py-2 transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400/60 ${
        isFailed
          ? 'border-rose-500/25 bg-rose-950/15 hover:border-rose-400/40 hover:bg-rose-950/25'
          : 'border-white/[0.07] bg-white/[0.02] hover:border-white/[0.14] hover:bg-white/[0.05]'
      }`}
    >
      <div className="flex items-center gap-2">
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            isFailed ? 'bg-rose-400' : 'bg-emerald-400/80'
          }`}
        />
        <span className="truncate text-xs font-medium text-zinc-200">{job.prompt}</span>
      </div>

      <div className="flex items-center justify-between gap-2 pl-3.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {routeBadge && <LayerPill badge={routeBadge} size="xs" />}
          <span className="truncate font-mono text-[11px] text-zinc-500">
            @{job.workspaceId}
          </span>
        </div>

        <div className="flex shrink-0 items-center">
          <div className="hidden group-hover:flex group-focus-within:flex">
            <HoverActionButtons
              job={job}
              onFixJob={onFixJob}
              onAttachSession={onAttachSession}
              visibilityClass="opacity-100"
            />
          </div>
          <span className="font-mono text-[11px] tabular-nums text-zinc-500 group-hover:hidden group-focus-within:hidden">
            {formatRelativeTime(job.createdAt)}
          </span>
        </div>
      </div>
    </div>
  );
}

function EmptyFeedState({
  hasAnyInWorkspace,
  selectedWorkspaceId,
  workspaces,
  onResetFilters,
  onClearWorkspaceFilter,
  onQuickPrompt,
}: {
  hasAnyInWorkspace: boolean;
  selectedWorkspaceId: string | null;
  workspaces: WorkspaceProfile[];
  onResetFilters: () => void;
  onClearWorkspaceFilter: () => void;
  onQuickPrompt: (draft: string) => void;
}) {
  if (hasAnyInWorkspace) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
        <div className="max-w-sm space-y-3">
          <p className="text-sm font-medium text-zinc-200">没有符合当前筛选条件的历史或活跃任务</p>
          <p className="text-xs text-zinc-400">可以清除搜索关键词或切换回「全部」状态查看。</p>
          <button
            type="button"
            onClick={onResetFilters}
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3.5 py-1.5 text-xs font-medium text-indigo-100 transition-colors hover:bg-indigo-500/25"
          >
            重置筛选条件
          </button>
        </div>
      </div>
    );
  }

  const examples = selectedWorkspaceId
    ? [
        `@${selectedWorkspaceId} 检查近期 Git 变更并总结当前进展`,
        `@${selectedWorkspaceId} 跑一下现有测试并排查潜在报错`,
      ]
    : workspaces.length > 0
      ? workspaces
          .slice(0, 3)
          .map((ws) => `@${ws.id} 检查近期代码变更并总结项目结构`)
      : ['帮我梳理当前活跃项目的核心模块和近期改动', '运行单元测试并定位失败原因'];

  return (
    <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        className="max-w-lg space-y-4"
      >
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl border border-indigo-400/25 bg-gradient-to-br from-indigo-500/20 to-cyan-500/15 shadow-lg shadow-indigo-950/50">
          <Sparkles className="h-5 w-5 text-indigo-300" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-zinc-100">
            {selectedWorkspaceId
              ? `@${selectedWorkspaceId} 暂无任务记录`
              : '多工作区 AI 研发指挥台已就绪'}
          </h2>
          <p className="text-xs leading-relaxed text-zinc-400">
            在下方输入自然语言需求，系统会自动识别目标项目与活跃会话并并发派发；也可按{' '}
            <kbd className="rounded border border-white/15 bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-zinc-200">
              ⌘⇧R
            </kbd>{' '}
            呼出悬浮快搜条。
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          {examples.map((sample) => (
            <button
              key={sample}
              type="button"
              onClick={() => onQuickPrompt(sample)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-xl border border-white/[0.09] bg-white/[0.03] px-3 py-1.5 text-left text-xs text-zinc-300 transition-colors hover:border-indigo-400/40 hover:bg-indigo-500/12 hover:text-zinc-100"
            >
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-indigo-300" />
              <span className="truncate">{sample}</span>
            </button>
          ))}
        </div>

        {selectedWorkspaceId && (
          <div>
            <button
              type="button"
              onClick={onClearWorkspaceFilter}
              className="text-xs text-zinc-400 underline-offset-4 hover:text-zinc-200 hover:underline"
            >
              查看全部工作区任务
            </button>
          </div>
        )}
      </motion.div>
    </div>
  );
}

export function MissionFeed({
  jobs,
  workspaces,
  sessions,
  auditLogs,
  liveJobs,
  routingByJobId,
  recentlyCompletedJobIds,
  selectedWorkspaceId,
  onClearWorkspaceFilter,
  onOpenSession,
  onFixJob,
  onAttachSession,
  onQuickPrompt,
}: MissionFeedProps) {
  const [statusFilter, setStatusFilter] = useState<FeedStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedRouteJobIds, setExpandedRouteJobIds] = useState<Record<string, boolean>>({});

  const { counts, runningItems, queuedItems, recentHistoryItems, olderHistoryItems } = useMemo(
    () =>
      buildFeedSections({
        jobs,
        sessions,
        auditLogs,
        liveJobs,
        routingByJobId,
        recentlyCompletedJobIds,
        selectedWorkspaceId,
        statusFilter,
        searchQuery,
      }),
    [
      jobs,
      sessions,
      auditLogs,
      liveJobs,
      routingByJobId,
      recentlyCompletedJobIds,
      selectedWorkspaceId,
      statusFilter,
      searchQuery,
    ],
  );

  const toggleRoute = (jobId: string) => {
    setExpandedRouteJobIds((prev) => ({ ...prev, [jobId]: !prev[jobId] }));
  };

  const activeCount = runningItems.length + queuedItems.length;
  const isEmpty =
    activeCount === 0 && recentHistoryItems.length === 0 && olderHistoryItems.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FeedHeader
        selectedWorkspaceId={selectedWorkspaceId}
        counts={counts}
        statusFilter={statusFilter}
        searchQuery={searchQuery}
        onClearWorkspaceFilter={onClearWorkspaceFilter}
        onChangeStatusFilter={setStatusFilter}
        onChangeSearchQuery={setSearchQuery}
      />

      {isEmpty ? (
        <EmptyFeedState
          hasAnyInWorkspace={counts.total > 0}
          selectedWorkspaceId={selectedWorkspaceId}
          workspaces={workspaces}
          onResetFilters={() => {
            setStatusFilter('all');
            setSearchQuery('');
          }}
          onClearWorkspaceFilter={onClearWorkspaceFilter}
          onQuickPrompt={onQuickPrompt}
        />
      ) : (
        <div className="ra-scroll flex-1 overflow-y-auto px-5 py-4">
          <div className="mx-auto max-w-4xl space-y-5 pb-4">
            {activeCount > 0 && (
              <section aria-label="进行中任务" className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-medium text-cyan-300">进行中 ({activeCount})</h2>
                </div>

                <div className="space-y-2.5">
                  <AnimatePresence initial={false}>
                    {runningItems.map((item) => (
                      <RunningJobCard
                        key={item.job.id}
                        item={item}
                        routeExpanded={Boolean(expandedRouteJobIds[item.job.id])}
                        onToggleRoute={() => toggleRoute(item.job.id)}
                        onOpenSession={onOpenSession}
                        onFixJob={onFixJob}
                        onAttachSession={onAttachSession}
                      />
                    ))}
                    {queuedItems.map((item) => (
                      <QueuedJobRow
                        key={item.job.id}
                        item={item}
                        onOpenSession={onOpenSession}
                        onFixJob={onFixJob}
                        onAttachSession={onAttachSession}
                      />
                    ))}
                  </AnimatePresence>
                </div>
              </section>
            )}

            {recentHistoryItems.length > 0 && (
              <section aria-label="最近记录" className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-medium text-zinc-400">
                    {olderHistoryItems.length > 0
                      ? `最近记录 (${recentHistoryItems.length})`
                      : `近期记录 (${recentHistoryItems.length})`}
                  </h2>
                  <span className="text-[11px] text-zinc-500">点击整行查看会话</span>
                </div>

                <div className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-[var(--surface-card)]">
                  {recentHistoryItems.map((item) => (
                    <HistoryJobRow
                      key={item.job.id}
                      item={item}
                      onOpenSession={onOpenSession}
                      onFixJob={onFixJob}
                      onAttachSession={onAttachSession}
                    />
                  ))}
                </div>
              </section>
            )}

            {olderHistoryItems.length > 0 && (
              <section aria-label="更早记录" className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-medium text-zinc-500">
                    更早记录 ({olderHistoryItems.length})
                  </h2>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {olderHistoryItems.map((item) => (
                    <OlderHistoryChip
                      key={item.job.id}
                      item={item}
                      onOpenSession={onOpenSession}
                      onFixJob={onFixJob}
                      onAttachSession={onAttachSession}
                    />
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
