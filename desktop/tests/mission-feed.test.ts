import { describe, expect, it } from 'vitest';
import type {
  JobRecord,
  JobRoutingMeta,
  LiveJobState,
  RoutingLogRecord,
  SessionCard,
} from '../shared/ipc-types.js';
import {
  buildFeedSections,
  cleanFeedPreview,
  resolveRouteBadge,
} from '../shared/mission-feed.js';

function makeJob(partial: Partial<JobRecord> & Pick<JobRecord, 'id' | 'seq'>): JobRecord {
  return {
    sessionId: 's01',
    workspaceId: 'router-agent',
    prompt: '默认任务需求',
    status: 'completed',
    logPath: '/tmp/job.log',
    replyPreview: '默认输出摘要',
    errorMessage: '',
    createdAt: '2026-11-28T10:00:00.000Z',
    startedAt: '2026-11-28T10:00:01.000Z',
    finishedAt: '2026-11-28T10:00:11.000Z',
    ...partial,
  };
}

function makeSession(partial: Partial<SessionCard> & Pick<SessionCard, 'id'>): SessionCard {
  return {
    seq: 1,
    adapter: 'pi',
    workspaceId: 'router-agent',
    externalSessionId: 'ext-01',
    title: '优化总览流',
    summary: '重构桌面端总览流',
    status: 'active',
    runState: 'idle',
    turnCount: 3,
    touchedModules: [],
    lastActiveAt: '2026-11-28T10:00:00.000Z',
    createdAt: '2026-11-28T09:00:00.000Z',
    ...partial,
  };
}

describe('mission-feed helpers', () => {
  it('resolveRouteBadge normalizes live routing and historical audit logs', () => {
    const liveRouting: JobRoutingMeta = {
      clarified: false,
      latencyMs: 185,
      isNewSession: false,
      decision: {
        workspaceId: 'router-agent',
        action: 'reuse',
        sessionId: 's04',
        sourceSessionId: null,
        confidence: 0.96,
        confidenceBreakdown: 'base=0.9 + recency=0.06',
        reason: '命中最近活跃会话 #s04',
        suggestedTitle: '优化总览流',
        needsClarification: false,
        candidates: [],
        cleanedPrompt: '重构 MissionFeed',
        source: 'decision',
      },
    };

    const liveBadge = resolveRouteBadge(liveRouting);
    expect(liveBadge).not.toBeNull();
    expect(liveBadge?.layerCode).toBe('L0.5');
    expect(liveBadge?.shortLabel).toBe('L0.5 96%');
    expect(liveBadge?.sourceLabel).toBe('Layer 0.5 快通道');
    expect(liveBadge?.actionLabel).toBe('复用会话');
    expect(liveBadge?.breakdown).toBe('base=0.9 + recency=0.06');

    const auditWithSource: RoutingLogRecord = {
      id: 12,
      prompt: '修复认证刷新锁',
      workspaceId: 'api-core',
      action: 'carry_over',
      sessionId: 's09',
      confidence: 0.78,
      reason: '语义匹配认证模块',
      clarified: true,
      fixed: false,
      correctedWorkspaceId: null,
      correctedAction: null,
      correctedSessionId: null,
      latencyMs: 420,
      source: 'llm',
      createdAt: '2026-11-28T09:30:00.000Z',
    };

    const auditBadge = resolveRouteBadge(undefined, auditWithSource);
    expect(auditBadge).not.toBeNull();
    expect(auditBadge?.layerCode).toBe('L2');
    expect(auditBadge?.shortLabel).toBe('L2 78%');
    expect(auditBadge?.actionLabel).toBe('带摘要延续');
    expect(auditBadge?.clarified).toBe(true);
    expect(auditBadge?.latencyMs).toBe(420);

    const legacyDecisionBadge = resolveRouteBadge(undefined, {
      ...auditWithSource,
      source: null,
      reason: 'SystemOne 命中 router-agent 并关联会话 #s04',
      confidence: 0.93,
    });
    expect(legacyDecisionBadge?.layerCode).toBe('L0.5');
    expect(legacyDecisionBadge?.shortLabel).toBe('L0.5 93%');

    const legacyExplicitBadge = resolveRouteBadge(undefined, {
      ...auditWithSource,
      source: null,
      reason: '显式指定复用 #s01',
      confidence: 1,
    });
    expect(legacyExplicitBadge?.layerCode).toBe('L0');
    expect(legacyExplicitBadge?.shortLabel).toBe('L0 100%');

    expect(resolveRouteBadge(undefined, undefined)).toBeNull();
  });

  it('cleanFeedPreview preserves error first line and strips markdown decorations', () => {
    expect(
      cleanFeedPreview('Error: AWS_ACCESS_KEY_ID missing\n    at provider.ts:12', true),
    ).toBe('Error: AWS_ACCESS_KEY_ID missing');

    const cleaned = cleanFeedPreview(
      '### 完成摘要\n- 已更新 **MissionFeed** 中的 `resolveRouteBadge`\n```ts\nconst a = 1;\n```\n查看 [文档](https://example.com)',
      false,
    );
    expect(cleaned).toBe('完成摘要 已更新 MissionFeed 中的 resolveRouteBadge [代码片段] 查看 文档');
  });

  it('buildFeedSections partitions, sorts descending by seq, and filters accurately', () => {
    const jobs: JobRecord[] = [
      makeJob({ id: 'j01', seq: 1, workspaceId: 'router-agent', status: 'completed', prompt: '完成基础布局' }),
      makeJob({ id: 'j02', seq: 2, workspaceId: 'api-core', status: 'failed', errorMessage: '401 Unauthorized', prompt: '修复 OAuth 刷新' }),
      makeJob({ id: 'j03', seq: 3, workspaceId: 'router-agent', status: 'queued', prompt: '排队任务一' }),
      makeJob({ id: 'j04', seq: 4, workspaceId: 'router-agent', status: 'completed', prompt: '正在运行的新任务' }),
      makeJob({ id: 'j05', seq: 5, workspaceId: 'router-agent', status: 'completed', prompt: '最新完成的历史任务' }),
    ];

    const liveJobs: Record<string, LiveJobState> = {
      j04: {
        jobId: 'j04',
        sessionId: 's04',
        workspaceId: 'router-agent',
        prompt: '正在运行的新任务',
        status: 'running',
        tools: [
          { id: 't1', toolName: 'read_file', summary: 'MissionFeed.tsx', status: 'done', startedAt: '2026-11-28T10:00:00.000Z', durationMs: 40 },
          { id: 't2', toolName: 'edit_file', summary: 'MissionFeed.tsx', status: 'running', startedAt: '2026-11-28T10:00:01.000Z' },
        ],
        output: '**正在更新** 组件',
        createdAt: '2026-11-28T10:00:00.000Z',
      },
    };

    const sessions = [
      makeSession({ id: 's01', workspaceId: 'router-agent', title: '常规重构' }),
      makeSession({ id: 's04', workspaceId: 'router-agent', title: 'MissionFeed 改版' }),
    ];

    const allSections = buildFeedSections({
      jobs,
      sessions,
      auditLogs: [],
      liveJobs,
      routingByJobId: {},
      recentlyCompletedJobIds: { j05: true },
      selectedWorkspaceId: null,
      statusFilter: 'all',
      searchQuery: '',
    });

    expect(allSections.counts).toEqual({
      total: 5,
      active: 2,
      running: 1,
      queued: 1,
      failed: 1,
    });
    expect(allSections.runningItems.map((i) => i.job.id)).toEqual(['j04']);
    expect(allSections.runningItems[0]?.activeTool?.toolName).toBe('edit_file');
    expect(allSections.runningItems[0]?.toolCount).toBe(2);
    expect(allSections.runningItems[0]?.previewText).toBe('正在更新 组件');
    expect(allSections.queuedItems.map((i) => i.job.id)).toEqual(['j03']);
    expect(allSections.historyItems.map((i) => i.job.id)).toEqual(['j05', 'j02', 'j01']);
    expect(allSections.historyItems[0]?.justCompleted).toBe(true);

    const activeOnly = buildFeedSections({
      jobs,
      sessions,
      auditLogs: [],
      liveJobs,
      routingByJobId: {},
      recentlyCompletedJobIds: {},
      selectedWorkspaceId: 'router-agent',
      statusFilter: 'active',
      searchQuery: '',
    });
    expect(activeOnly.counts.total).toBe(4);
    expect(activeOnly.counts.failed).toBe(0);
    expect(activeOnly.historyItems).toHaveLength(0);
    expect(activeOnly.runningItems).toHaveLength(1);
    expect(activeOnly.queuedItems).toHaveLength(1);

    const searchFailed = buildFeedSections({
      jobs,
      sessions,
      auditLogs: [],
      liveJobs,
      routingByJobId: {},
      recentlyCompletedJobIds: {},
      selectedWorkspaceId: null,
      statusFilter: 'failed',
      searchQuery: 'unauthorized',
    });
    expect(searchFailed.counts.total).toBe(5);
    expect(searchFailed.historyItems.map((i) => i.job.id)).toEqual(['j02']);
    expect(searchFailed.historyItems[0]?.previewText).toBe('401 Unauthorized');
  });

  it('splits recentHistoryItems to top 3 and moves older items into olderHistoryItems except in failed filter', () => {
    const jobs: JobRecord[] = [
      makeJob({ id: 'j01', seq: 1, status: 'completed', prompt: '最早任务' }),
      makeJob({ id: 'j02', seq: 2, status: 'failed', errorMessage: 'boom', prompt: '失败任务一' }),
      makeJob({ id: 'j03', seq: 3, status: 'completed', prompt: '第三旧任务' }),
      makeJob({ id: 'j04', seq: 4, status: 'completed', prompt: '较新任务' }),
      makeJob({ id: 'j05', seq: 5, status: 'failed', errorMessage: 'timeout', prompt: '失败任务二' }),
      makeJob({ id: 'j06', seq: 6, status: 'completed', prompt: '最新任务' }),
    ];

    const allSections = buildFeedSections({
      jobs,
      sessions: [],
      auditLogs: [],
      liveJobs: {},
      routingByJobId: {},
      recentlyCompletedJobIds: {},
      selectedWorkspaceId: null,
      statusFilter: 'all',
      searchQuery: '',
    });

    expect(allSections.recentHistoryItems.map((i) => i.job.id)).toEqual(['j06', 'j05', 'j04']);
    expect(allSections.olderHistoryItems.map((i) => i.job.id)).toEqual(['j03', 'j02', 'j01']);

    const failedOnly = buildFeedSections({
      jobs: [
        ...jobs,
        makeJob({ id: 'j07', seq: 7, status: 'failed', errorMessage: 'e3', prompt: '失败任务三' }),
        makeJob({ id: 'j08', seq: 8, status: 'failed', errorMessage: 'e4', prompt: '失败任务四' }),
      ],
      sessions: [],
      auditLogs: [],
      liveJobs: {},
      routingByJobId: {},
      recentlyCompletedJobIds: {},
      selectedWorkspaceId: null,
      statusFilter: 'failed',
      searchQuery: '',
    });

    expect(failedOnly.recentHistoryItems.map((i) => i.job.id)).toEqual(['j08', 'j07', 'j05', 'j02']);
    expect(failedOnly.olderHistoryItems).toHaveLength(0);
  });

  it('excludes all jobs belonging to archived sessions from feed items and counts', () => {
    const sessions: SessionCard[] = [
      makeSession({ id: 's-active', status: 'active', title: '活跃会话' }),
      makeSession({ id: 's-archived', status: 'archived', title: '已归档会话' }),
    ];

    const jobs: JobRecord[] = [
      makeJob({ id: 'j01', seq: 1, sessionId: 's-archived', status: 'completed', prompt: '归档已完成需求' }),
      makeJob({ id: 'j02', seq: 2, sessionId: 's-archived', status: 'failed', errorMessage: 'boom', prompt: '归档失败需求' }),
      makeJob({ id: 'j03', seq: 3, sessionId: 's-archived', status: 'queued', prompt: '归档排队需求' }),
      makeJob({ id: 'j04', seq: 4, sessionId: 's-archived', status: 'running', prompt: '归档运行中需求' }),
      makeJob({ id: 'j05', seq: 5, sessionId: 's-active', status: 'completed', prompt: '活跃历史需求' }),
      makeJob({ id: 'j06', seq: 6, sessionId: 's-active', status: 'failed', errorMessage: 'err', prompt: '活跃失败需求' }),
    ];

    const liveJobs: Record<string, LiveJobState> = {
      j04: {
        jobId: 'j04',
        sessionId: 's-archived',
        workspaceId: 'router-agent',
        prompt: '归档运行中需求',
        status: 'running',
        tools: [],
        output: 'streaming...',
        createdAt: '2026-11-28T10:00:00.000Z',
      },
    };

    const allSections = buildFeedSections({
      jobs,
      sessions,
      auditLogs: [],
      liveJobs,
      routingByJobId: {},
      recentlyCompletedJobIds: {},
      selectedWorkspaceId: null,
      statusFilter: 'all',
      searchQuery: '',
    });

    expect(allSections.counts).toEqual({
      total: 2,
      active: 0,
      running: 0,
      queued: 0,
      failed: 1,
    });
    expect(allSections.runningItems).toHaveLength(0);
    expect(allSections.queuedItems).toHaveLength(0);
    expect(allSections.historyItems.map((i) => i.job.id)).toEqual(['j06', 'j05']);

    const searchArchived = buildFeedSections({
      jobs,
      sessions,
      auditLogs: [],
      liveJobs,
      routingByJobId: {},
      recentlyCompletedJobIds: {},
      selectedWorkspaceId: null,
      statusFilter: 'all',
      searchQuery: '归档',
    });

    expect(searchArchived.runningItems).toHaveLength(0);
    expect(searchArchived.queuedItems).toHaveLength(0);
    expect(searchArchived.historyItems).toHaveLength(0);
  });
});
