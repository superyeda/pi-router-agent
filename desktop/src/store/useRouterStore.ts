import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentAdapterName,
  DesktopEvent,
  FixTargetRequest,
  InitialSnapshot,
  JobManagerStats,
  JobRecord,
  JobRoutingMeta,
  LiveJobState,
  ParsedJobLog,
  PendingClarification,
  RoutingCandidate,
  RoutingDecision,
  RouterMetricsRow,
  RoutingLogRecord,
  SessionCard,
  WorkspaceProfile,
} from '../../shared/ipc-types.js';

export type MainView = 'feed' | 'session' | 'workspaces';

export interface DryRunResult {
  prompt: string;
  decision: RoutingDecision;
  workspace: WorkspaceProfile | null;
  session: SessionCard | null;
  timestamp: string;
}

export interface ToastNotice {
  id: string;
  tone: 'info' | 'success' | 'error';
  message: string;
  sessionId?: string;
}

export interface RouterUiState {
  loading: boolean;
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  jobs: JobRecord[];
  auditLogs: RoutingLogRecord[];
  routerMetrics: RouterMetricsRow[];
  stats: JobManagerStats;
  liveJobs: Record<string, LiveJobState>;
  routingByJobId: Record<string, JobRoutingMeta>;
  parsedLogs: Record<string, ParsedJobLog>;
  sessionJobIds: Record<string, string[]>;
  pendingClarifications: PendingClarification[];
  routingInFlight: number;
  quickLaunchShortcut: string;
  carryOverTurnLimit: number;
  defaultAgent: AgentAdapterName;
  routerModelLabel: string;
  needsSetup: boolean;
  recentlyCompletedJobIds: Record<string, boolean>;
  dryRunResult: DryRunResult | null;
  toasts: ToastNotice[];
}

const EMPTY_STATS: JobManagerStats = {
  running: [],
  queued: [],
  completedCount: 0,
  failedCount: 0,
};

function upsertSession(list: SessionCard[], incoming: SessionCard): SessionCard[] {
  const idx = list.findIndex((s) => s.id === incoming.id);
  if (idx === -1) return [incoming, ...list];
  const next = [...list];
  next[idx] = incoming;
  return next.sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt));
}

function upsertJob(list: JobRecord[], incoming: JobRecord): JobRecord[] {
  const idx = list.findIndex((j) => j.id === incoming.id);
  if (idx === -1) return [incoming, ...list];
  const next = [...list];
  next[idx] = incoming;
  return next;
}

export function useRouterStore() {
  const [state, setState] = useState<RouterUiState>({
    loading: true,
    workspaces: [],
    sessions: [],
    jobs: [],
    auditLogs: [],
    routerMetrics: [],
    stats: EMPTY_STATS,
    liveJobs: {},
    routingByJobId: {},
    parsedLogs: {},
    sessionJobIds: {},
    pendingClarifications: [],
    routingInFlight: 0,
    quickLaunchShortcut: 'CommandOrControl+Shift+R',
    carryOverTurnLimit: 12,
    defaultAgent: 'pi',
    routerModelLabel: '',
    needsSetup: false,
    recentlyCompletedJobIds: {},
    dryRunResult: null,
    toasts: [],
  });

  const [activeView, setActiveView] = useState<MainView>('feed');
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionViewMode, setSessionViewMode] = useState<'chat' | 'terminal'>('chat');

  // 高频 text_delta 采用 requestAnimationFrame 批量合帧，保障 60/120fps 流畅度
  const deltaBufferRef = useRef<Map<string, string>>(new Map());
  const rafRef = useRef<number | null>(null);
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setState((prev) => ({
      ...prev,
      toasts: prev.toasts.filter((t) => t.id !== id),
    }));
  }, []);

  const scheduleToastDismiss = useCallback(
    (id: string, delayMs: number) => {
      const existing = toastTimersRef.current.get(id);
      if (existing) clearTimeout(existing);
      toastTimersRef.current.set(
        id,
        setTimeout(() => {
          toastTimersRef.current.delete(id);
          setState((prev) => ({
            ...prev,
            toasts: prev.toasts.filter((t) => t.id !== id),
          }));
        }, delayMs),
      );
    },
    [],
  );

  const pauseToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
  }, []);

  const resumeToast = useCallback(
    (id: string, hasAction: boolean) => {
      scheduleToastDismiss(id, hasAction ? 4500 : 2500);
    },
    [scheduleToastDismiss],
  );

  const pushToast = useCallback(
    (tone: ToastNotice['tone'], message: string, sessionId?: string) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setState((prev) => ({
        ...prev,
        toasts: [...prev.toasts.slice(-3), { id, tone, message, sessionId }],
      }));
      scheduleToastDismiss(id, sessionId ? 7000 : 3600);
    },
    [scheduleToastDismiss],
  );

  const applySnapshot = useCallback((snap: InitialSnapshot) => {
    setState((prev) => {
      const mergedRouting = { ...prev.routingByJobId };
      for (const [id, live] of Object.entries(snap.liveJobs ?? {})) {
        if (live.routing) mergedRouting[id] = live.routing;
      }
      return {
        ...prev,
        loading: false,
        workspaces: Array.isArray(snap.workspaces) ? snap.workspaces : [],
        sessions: Array.isArray(snap.sessions) ? snap.sessions : [],
        jobs: Array.isArray(snap.jobs) ? snap.jobs : [],
        auditLogs: Array.isArray(snap.auditLogs) ? snap.auditLogs : [],
        routerMetrics: Array.isArray(snap.routerMetrics) ? snap.routerMetrics : [],
        stats: snap.stats ?? EMPTY_STATS,
        liveJobs: { ...prev.liveJobs, ...(snap.liveJobs ?? {}) },
        routingByJobId: mergedRouting,
        pendingClarifications: Array.isArray(snap.pendingClarifications) ? snap.pendingClarifications : [],
        routingInFlight: snap.routingInFlight ?? 0,
        quickLaunchShortcut: snap.quickLaunchShortcut ?? prev.quickLaunchShortcut,
        carryOverTurnLimit: snap.carryOverTurnLimit ?? prev.carryOverTurnLimit,
        defaultAgent: snap.defaultAgent ?? prev.defaultAgent,
        routerModelLabel: snap.routerModelLabel ?? prev.routerModelLabel,
        needsSetup: Boolean(snap.needsSetup),
      };
    });
  }, []);

  const loadSessionDetail = useCallback(async (sessionId: string) => {
    const res = await window.routerDesktop.getSessionJobs(sessionId);
    setState((prev) => ({
      ...prev,
      sessionJobIds: {
        ...prev.sessionJobIds,
        [sessionId]: res.jobs.map((j) => j.id),
      },
      jobs: res.jobs.reduce((acc, j) => upsertJob(acc, j), prev.jobs),
      parsedLogs: {
        ...prev.parsedLogs,
        ...res.logs,
      },
    }));
  }, []);

  const openSession = useCallback(
    (sessionId: string) => {
      if (selectedSessionId && selectedSessionId !== sessionId && sessionViewMode === 'terminal') {
        void window.routerDesktop.terminalClose(selectedSessionId);
      }
      setSelectedSessionId(sessionId);
      setSessionViewMode('chat');
      setActiveView('session');
      void loadSessionDetail(sessionId);
    },
    [loadSessionDetail, selectedSessionId, sessionViewMode],
  );

  const openSessionTerminal = useCallback(
    (sessionId: string) => {
      if (selectedSessionId && selectedSessionId !== sessionId && sessionViewMode === 'terminal') {
        void window.routerDesktop.terminalClose(selectedSessionId);
      }
      setSelectedSessionId(sessionId);
      setSessionViewMode('terminal');
      setActiveView('session');
      void loadSessionDetail(sessionId);
    },
    [loadSessionDetail, selectedSessionId, sessionViewMode],
  );

  const closeSessionTerminal = useCallback(() => {
    if (selectedSessionId) {
      void window.routerDesktop.terminalClose(selectedSessionId);
    }
    setSessionViewMode('chat');
  }, [selectedSessionId]);

  useEffect(() => {
    let active = true;

    void window.routerDesktop
      .getSnapshot(true)
      .then((snap) => {
        if (active) applySnapshot(snap);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setState((prev) => ({ ...prev, loading: false }));
        pushToast('error', `初始化数据加载失败：${err instanceof Error ? err.message : String(err)}`);
      });

    const flushDeltas = () => {
      rafRef.current = null;
      const entries = Array.from(deltaBufferRef.current.entries());
      deltaBufferRef.current.clear();
      if (entries.length === 0) return;

      setState((prev) => {
        const nextLive = { ...prev.liveJobs };
        for (const [jobId, chunk] of entries) {
          const cur = nextLive[jobId];
          if (cur) {
            nextLive[jobId] = { ...cur, output: cur.output + chunk };
          }
        }
        return { ...prev, liveJobs: nextLive };
      });
    };

    const unsubscribe = window.routerDesktop.onEvent((event: DesktopEvent) => {
      switch (event.type) {
        case 'snapshot:sync':
          applySnapshot(event.payload);
          break;

        case 'routing:state':
          setState((prev) => ({ ...prev, routingInFlight: event.payload.inFlight }));
          break;

        case 'routing:metrics':
          setState((prev) => ({ ...prev, routerMetrics: event.payload }));
          break;

        case 'routing:receipt': {
          const { jobId, session, routing } = event.payload;
          setState((prev) => ({
            ...prev,
            sessions: upsertSession(prev.sessions, session),
            routingByJobId: { ...prev.routingByJobId, [jobId]: routing },
            liveJobs: prev.liveJobs[jobId]
              ? {
                  ...prev.liveJobs,
                  [jobId]: { ...prev.liveJobs[jobId]!, routing },
                }
              : prev.liveJobs,
          }));
          break;
        }

        case 'routing:error':
          pushToast('error', `路由失败：${event.payload.message}`);
          break;

        case 'clarification:required':
          setState((prev) => ({
            ...prev,
            pendingClarifications: [
              ...prev.pendingClarifications.filter((c) => c.id !== event.payload.id),
              event.payload,
            ],
          }));
          break;

        case 'clarification:resolved':
          setState((prev) => ({
            ...prev,
            pendingClarifications: prev.pendingClarifications.filter(
              (c) => c.id !== event.payload.clarifyId,
            ),
          }));
          break;

        case 'job:queued':
        case 'job:started': {
          const { job, live } = event.payload;
          setState((prev) => {
            const existingIds = prev.sessionJobIds[job.sessionId] ?? [];
            const nextSessionIds = existingIds.includes(job.id)
              ? existingIds
              : [...existingIds, job.id];
            return {
              ...prev,
              jobs: upsertJob(prev.jobs, job),
              sessionJobIds: { ...prev.sessionJobIds, [job.sessionId]: nextSessionIds },
              liveJobs: {
                ...prev.liveJobs,
                [job.id]: {
                  ...live,
                  routing: live.routing ?? prev.routingByJobId[job.id],
                },
              },
            };
          });
          break;
        }

        case 'job:tool_start': {
          const { jobId, step } = event.payload;
          setState((prev) => {
            const cur = prev.liveJobs[jobId];
            if (!cur) return prev;
            return {
              ...prev,
              liveJobs: {
                ...prev.liveJobs,
                [jobId]: { ...cur, tools: [...cur.tools, step] },
              },
            };
          });
          break;
        }

        case 'job:tool_end': {
          const { jobId, toolName, isError, durationMs } = event.payload;
          setState((prev) => {
            const cur = prev.liveJobs[jobId];
            if (!cur) return prev;
            const tools = [...cur.tools];
            for (let i = tools.length - 1; i >= 0; i -= 1) {
              if (tools[i]!.toolName === toolName && tools[i]!.status === 'running') {
                tools[i] = {
                  ...tools[i]!,
                  status: isError ? 'error' : 'done',
                  durationMs,
                };
                break;
              }
            }
            return {
              ...prev,
              liveJobs: {
                ...prev.liveJobs,
                [jobId]: { ...cur, tools },
              },
            };
          });
          break;
        }

        case 'job:text_delta': {
          const { jobId, delta } = event.payload;
          const curBuf = deltaBufferRef.current.get(jobId) ?? '';
          deltaBufferRef.current.set(jobId, curBuf + delta);
          if (rafRef.current === null) {
            rafRef.current = window.requestAnimationFrame(flushDeltas);
          }
          break;
        }

        case 'job:completed': {
          const { job, session, durationMs, reply } = event.payload;
          pushToast('success', `任务已完成 · ${job.workspaceId} #${job.sessionId}`, job.sessionId);
          // 冲刷残留流式缓存
          const trailing = deltaBufferRef.current.get(job.id) ?? '';
          deltaBufferRef.current.delete(job.id);
          setState((prev) => {
            const cur = prev.liveJobs[job.id];
            const finalOutput = reply || (cur ? cur.output + trailing : '');
            return {
              ...prev,
              jobs: upsertJob(prev.jobs, job),
              sessions: session ? upsertSession(prev.sessions, session) : prev.sessions,
              recentlyCompletedJobIds: { ...prev.recentlyCompletedJobIds, [job.id]: true },
              liveJobs: cur
                ? {
                    ...prev.liveJobs,
                    [job.id]: {
                      ...cur,
                      status: 'completed',
                      durationMs,
                      output: finalOutput,
                    },
                  }
                : prev.liveJobs,
            };
          });
          setTimeout(() => {
            setState((prev) => {
              const next = { ...prev.recentlyCompletedJobIds };
              delete next[job.id];
              return { ...prev, recentlyCompletedJobIds: next };
            });
          }, 2200);
          break;
        }

        case 'job:failed': {
          const { job, errorMessage, durationMs } = event.payload;
          pushToast('error', `任务失败 · ${job.workspaceId} #${job.sessionId}`, job.sessionId);
          deltaBufferRef.current.delete(job.id);
          setState((prev) => {
            const cur = prev.liveJobs[job.id];
            return {
              ...prev,
              jobs: upsertJob(prev.jobs, job),
              liveJobs: cur
                ? {
                    ...prev.liveJobs,
                    [job.id]: {
                      ...cur,
                      status: 'failed',
                      errorMessage,
                      durationMs,
                    },
                  }
                : prev.liveJobs,
            };
          });
          break;
        }

        case 'stats:changed':
          setState((prev) => ({ ...prev, stats: event.payload }));
          break;

        case 'ui:focus_session':
          openSession(event.payload.sessionId);
          break;
      }
    });

    return () => {
      active = false;
      unsubscribe();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      for (const timer of toastTimersRef.current.values()) {
        clearTimeout(timer);
      }
      toastTimersRef.current.clear();
    };
  }, [applySnapshot, openSession, pushToast]);

  const submitPrompt = useCallback(
    async (prompt: string, opts?: { dryRun?: boolean }) => {
      const res = await window.routerDesktop.submitPrompt({
        prompt,
        dryRun: opts?.dryRun,
        sourceWindow: 'main',
      });
      if (!res.accepted && res.error) {
        pushToast('error', res.error);
        return res;
      }
      if (res.dryRun && res.decision) {
        setState((prev) => ({
          ...prev,
          dryRunResult: {
            prompt,
            decision: res.decision!,
            workspace: res.workspace ?? null,
            session: res.session ?? null,
            timestamp: new Date().toISOString(),
          },
        }));
      }
      return res;
    },
    [pushToast],
  );

  const clearDryRun = useCallback(() => {
    setState((prev) => ({ ...prev, dryRunResult: null }));
  }, []);

  const resolveClarification = useCallback(
    async (clarifyId: string, candidate: RoutingCandidate | null) => {
      await window.routerDesktop.resolveClarification({ clarifyId, candidate });
    },
    [],
  );

  const fixTarget = useCallback(
    async (req: FixTargetRequest) => {
      const res = await window.routerDesktop.fixTarget(req);
      pushToast('success', `已纠偏并重派至 ${res.session.workspaceId} · #${res.session.id}`);
      return res;
    },
    [pushToast],
  );

  const refreshWorkspaces = useCallback(async () => {
    const list = await window.routerDesktop.refreshWorkspaces();
    pushToast('info', `工作区画像已刷新（共 ${list.length} 个）`);
  }, [pushToast]);

  const pickWorkspaces = useCallback(async () => {
    try {
      const res = await window.routerDesktop.pickWorkspaces();
      if (res.cancelled) return res;
      if (res.added.length > 0 && res.skipped.length > 0) {
        pushToast(
          'success',
          `已添加 ${res.added.length} 个工作区，跳过 ${res.skipped.length} 个已存在目录`,
        );
      } else if (res.added.length > 0) {
        pushToast(
          'success',
          `已添加工作区：${res.added.map((w) => w.id).join('、')}`,
        );
      } else if (res.skipped.length > 0) {
        pushToast('info', '所选目录均已在工作区列表中');
      }
      return res;
    } catch (err) {
      pushToast('error', `添加工作区失败：${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }, [pushToast]);

  const removeWorkspace = useCallback(
    async (workspaceId: string) => {
      try {
        const res = await window.routerDesktop.removeWorkspace(workspaceId);
        if (!res.ok) {
          pushToast('error', `未找到工作区：${workspaceId}`);
          return res;
        }
        setSelectedWorkspaceId((cur) => (cur === workspaceId ? null : cur));
        setSelectedSessionId((curSessionId) => {
          if (!curSessionId) return null;
          const targetSession = state.sessions.find((s) => s.id === curSessionId);
          if (targetSession?.workspaceId === workspaceId) {
            setActiveView((view) => (view === 'session' ? 'feed' : view));
            return null;
          }
          return curSessionId;
        });
        pushToast('info', `已移除工作区：${res.removedId ?? workspaceId}`);
        return res;
      } catch (err) {
        pushToast('error', `移除工作区失败：${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    },
    [pushToast, state.sessions],
  );

  const archiveSession = useCallback(
    async (sessionId: string) => {
      await window.routerDesktop.archiveSession(sessionId);
      pushToast('info', `已归档会话 #${sessionId}`);
    },
    [pushToast],
  );

  const attachSession = useCallback(
    async (sessionId: string) => {
      try {
        const res = await window.routerDesktop.attachSession(sessionId);
        pushToast('success', `已在 ${res.terminal} 中接管会话 #${sessionId}`);
      } catch (err) {
        pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [pushToast],
  );

  const loadJobLogIfMissing = useCallback(async (jobId: string) => {
    const parsed = await window.routerDesktop.getJobLog(jobId);
    if (!parsed) return;
    setState((prev) => ({
      ...prev,
      parsedLogs: { ...prev.parsedLogs, [jobId]: parsed },
    }));
  }, []);

  return {
    state,
    activeView,
    setActiveView,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    selectedSessionId,
    sessionViewMode,
    openSession,
    openSessionTerminal,
    closeSessionTerminal,
    submitPrompt,
    clearDryRun,
    resolveClarification,
    fixTarget,
    refreshWorkspaces,
    pickWorkspaces,
    removeWorkspace,
    archiveSession,
    attachSession,
    loadSessionDetail,
    loadJobLogIfMissing,
    pushToast,
    dismissToast,
    pauseToast,
    resumeToast,
  };
}
