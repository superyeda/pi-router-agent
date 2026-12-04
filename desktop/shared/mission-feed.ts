import type {
  JobRecord,
  JobRoutingMeta,
  LiveJobState,
  RoutingLogRecord,
  SessionCard,
  ToolStep,
} from './ipc-types.js';

export type FeedStatusFilter = 'all' | 'active' | 'failed';
export type RoutingLayerCode = 'L0' | 'L0.5' | 'L2';

export const RECENT_HISTORY_DETAIL_LIMIT = 3;

export interface UnifiedRouteBadge {
  layerCode: RoutingLayerCode;
  layerClass: string;
  shortLabel: string;
  sourceLabel: string;
  toneClass: string;
  confidencePct: number;
  reason: string;
  breakdown?: string;
  latencyMs?: number;
  actionLabel?: string;
  sourceSessionId?: string | null;
  clarified?: boolean;
}

export interface ResolvedFeedItem {
  job: JobRecord;
  status: JobRecord['status'];
  session?: SessionCard;
  live?: LiveJobState;
  routeBadge: UnifiedRouteBadge | null;
  previewText: string;
  durationMs?: number;
  justCompleted: boolean;
  activeTool?: ToolStep;
  toolCount: number;
}

export interface FeedCounts {
  total: number;
  active: number;
  running: number;
  queued: number;
  failed: number;
}

export interface FeedSections {
  counts: FeedCounts;
  runningItems: ResolvedFeedItem[];
  queuedItems: ResolvedFeedItem[];
  historyItems: ResolvedFeedItem[];
  recentHistoryItems: ResolvedFeedItem[];
  olderHistoryItems: ResolvedFeedItem[];
}

export interface BuildFeedSectionsInput {
  jobs: JobRecord[];
  sessions: SessionCard[];
  auditLogs: RoutingLogRecord[];
  liveJobs: Record<string, LiveJobState>;
  routingByJobId: Record<string, JobRoutingMeta>;
  recentlyCompletedJobIds: Record<string, boolean>;
  selectedWorkspaceId: string | null;
  statusFilter: FeedStatusFilter;
  searchQuery: string;
}

const LAYER_META: Record<
  'explicit' | 'decision' | 'llm',
  { code: RoutingLayerCode; full: string; className: string }
> = {
  explicit: {
    code: 'L0',
    full: 'Layer 0 短路',
    className: 'border-indigo-400/25 bg-indigo-500/12 text-indigo-200',
  },
  decision: {
    code: 'L0.5',
    full: 'Layer 0.5 快通道',
    className: 'border-emerald-400/25 bg-emerald-500/12 text-emerald-200',
  },
  llm: {
    code: 'L2',
    full: 'Layer 2 语义',
    className: 'border-cyan-400/25 bg-cyan-500/12 text-cyan-200',
  },
};

const ACTION_TEXT_MAP: Record<string, string> = {
  reuse: '复用会话',
  carry_over: '带摘要延续',
  new: '新建会话',
  clarify: '待确认',
};

function getConfidenceBadgeClass(score: number): string {
  if (score >= 0.85) {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25';
  }
  if (score >= 0.7) {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/25';
  }
  return 'bg-rose-500/15 text-rose-300 border-rose-500/25';
}

export function inferAuditSource(audit: RoutingLogRecord): 'explicit' | 'decision' | 'llm' {
  if (audit.source === 'explicit' || audit.source === 'decision' || audit.source === 'llm') {
    return audit.source;
  }
  if (audit.reason.includes('SystemOne')) {
    return 'decision';
  }
  if (/^(显式指定|根据延续指令|人工纠偏)/.test(audit.reason)) {
    return 'explicit';
  }
  return 'llm';
}

export function resolveRouteBadge(
  routing?: JobRoutingMeta,
  audit?: RoutingLogRecord,
): UnifiedRouteBadge | null {
  if (routing) {
    const { decision } = routing;
    const confidencePct = Math.round(decision.confidence * 100);
    const layerMeta = LAYER_META[decision.source] ?? LAYER_META.llm;
    return {
      layerCode: layerMeta.code,
      layerClass: layerMeta.className,
      shortLabel: `${layerMeta.code} ${confidencePct}%`,
      sourceLabel: layerMeta.full,
      toneClass: getConfidenceBadgeClass(decision.confidence),
      confidencePct,
      reason: decision.reason,
      breakdown: decision.confidenceBreakdown,
      latencyMs: routing.latencyMs,
      actionLabel: ACTION_TEXT_MAP[decision.action],
      sourceSessionId: decision.sourceSessionId,
      clarified: routing.clarified,
    };
  }

  if (audit) {
    const confidencePct = Math.round(audit.confidence * 100);
    const layerMeta = LAYER_META[inferAuditSource(audit)];
    return {
      layerCode: layerMeta.code,
      layerClass: layerMeta.className,
      shortLabel: `${layerMeta.code} ${confidencePct}%`,
      sourceLabel: layerMeta.full,
      toneClass: getConfidenceBadgeClass(audit.confidence),
      confidencePct,
      reason: audit.reason,
      latencyMs: audit.latencyMs > 0 ? audit.latencyMs : undefined,
      actionLabel: ACTION_TEXT_MAP[audit.action],
      clarified: audit.clarified,
    };
  }

  return null;
}

export function cleanFeedPreview(raw: string, isFailed: boolean): string {
  if (!raw) return '';
  if (isFailed) {
    const firstLine = raw
      .trim()
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0);
    return firstLine?.trim() ?? '';
  }

  return raw
    .replace(/```[\s\S]*?```/g, ' [代码片段] ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildFeedSections({
  jobs,
  sessions,
  auditLogs,
  liveJobs,
  routingByJobId,
  recentlyCompletedJobIds,
  selectedWorkspaceId,
  statusFilter,
  searchQuery,
}: BuildFeedSectionsInput): FeedSections {
  const sessionMap = new Map(sessions.map((s) => [s.id, s]));

  const auditByJobKey = new Map<string, RoutingLogRecord>();
  for (const log of auditLogs) {
    const key = `${log.sessionId ?? ''}::${log.prompt.trim()}`;
    if (!auditByJobKey.has(key)) {
      auditByJobKey.set(key, log);
    }
  }

  const visibleJobs = jobs.filter((job) => {
    if (selectedWorkspaceId && job.workspaceId !== selectedWorkspaceId) {
      return false;
    }
    const session = sessionMap.get(job.sessionId);
    return session?.status !== 'archived';
  });

  const counts: FeedCounts = {
    total: visibleJobs.length,
    active: 0,
    running: 0,
    queued: 0,
    failed: 0,
  };

  const query = searchQuery.trim().toLowerCase();
  const runningItems: ResolvedFeedItem[] = [];
  const queuedItems: ResolvedFeedItem[] = [];
  const historyItems: ResolvedFeedItem[] = [];

  for (const job of visibleJobs) {
    const live = liveJobs[job.id];
    const status = live?.status ?? job.status;

    if (status === 'running') {
      counts.running += 1;
      counts.active += 1;
    } else if (status === 'queued') {
      counts.queued += 1;
      counts.active += 1;
    } else if (status === 'failed') {
      counts.failed += 1;
    }

    if (statusFilter === 'active' && status !== 'running' && status !== 'queued') {
      continue;
    }
    if (statusFilter === 'failed' && status !== 'failed') {
      continue;
    }

    const session = sessionMap.get(job.sessionId);
    const routing = live?.routing ?? routingByJobId[job.id];
    const matchedAudit = !routing
      ? auditByJobKey.get(`${job.sessionId}::${job.prompt.trim()}`)
      : undefined;
    const routeBadge = resolveRouteBadge(routing, matchedAudit);

    const rawPreview =
      status === 'failed'
        ? live?.errorMessage || job.errorMessage || live?.output.trim() || job.replyPreview
        : live?.output.trim() || job.replyPreview || live?.errorMessage || job.errorMessage;
    const previewText = cleanFeedPreview(rawPreview, status === 'failed');

    if (query) {
      const haystacks = [
        job.prompt,
        job.workspaceId,
        job.sessionId,
        session?.title ?? '',
        previewText,
      ];
      const hit = haystacks.some((part) => part.toLowerCase().includes(query));
      if (!hit) continue;
    }

    const durationMs =
      live?.durationMs ??
      (job.startedAt && job.finishedAt
        ? Math.max(0, Date.parse(job.finishedAt) - Date.parse(job.startedAt))
        : undefined);

    const tools = live?.tools ?? [];
    const toolCount = tools.length;
    const activeTool =
      [...tools].reverse().find((step) => step.status === 'running') ??
      (toolCount > 0 ? tools[toolCount - 1] : undefined);

    const item: ResolvedFeedItem = {
      job,
      status,
      session,
      live,
      routeBadge,
      previewText,
      durationMs,
      justCompleted: Boolean(recentlyCompletedJobIds[job.id]),
      activeTool,
      toolCount,
    };

    if (status === 'running') {
      runningItems.push(item);
    } else if (status === 'queued') {
      queuedItems.push(item);
    } else {
      historyItems.push(item);
    }
  }

  const bySeqDesc = (a: ResolvedFeedItem, b: ResolvedFeedItem) => b.job.seq - a.job.seq;
  runningItems.sort(bySeqDesc);
  queuedItems.sort(bySeqDesc);
  historyItems.sort(bySeqDesc);

  const recentHistoryItems =
    statusFilter === 'failed'
      ? historyItems
      : historyItems.slice(0, RECENT_HISTORY_DETAIL_LIMIT);
  const olderHistoryItems =
    statusFilter === 'failed'
      ? []
      : historyItems.slice(RECENT_HISTORY_DETAIL_LIMIT);

  return {
    counts,
    runningItems,
    queuedItems,
    historyItems,
    recentHistoryItems,
    olderHistoryItems,
  };
}
