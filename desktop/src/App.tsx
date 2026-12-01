import { FolderPlus, Settings, Sparkles, X } from 'lucide-react';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { useMemo, useState } from 'react';
import type { JobRecord } from '../shared/ipc-types.js';
import { ClarificationOverlay } from './components/ClarificationOverlay.js';
import { CommandComposer } from './components/CommandComposer.js';
import { DoctorDrawer } from './components/DoctorDrawer.js';
import { FixModal } from './components/FixModal.js';
import { MissionFeed } from './components/MissionFeed.js';
import { SessionDetail } from './components/SessionDetail.js';
import { SettingsModal } from './components/SettingsModal.js';
import { Sidebar } from './components/Sidebar.js';
import { TitleBar } from './components/TitleBar.js';
import { WorkspaceGrid } from './components/WorkspaceGrid.js';
import { useRouterStore } from './store/useRouterStore.js';

export function App() {
  const {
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
    dismissToast,
    pauseToast,
    resumeToast,
    pushToast,
  } = useRouterStore();

  const [doctorOpen, setDoctorOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [setupBannerDismissed, setSetupBannerDismissed] = useState(false);
  const [fixingJob, setFixingJob] = useState<JobRecord | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [draftPrefix, setDraftPrefix] = useState<string | null>(null);

  const selectedSession = useMemo(
    () => state.sessions.find((s) => s.id === selectedSessionId) ?? null,
    [state.sessions, selectedSessionId],
  );

  const selectedSessionWorkspace = useMemo(
    () =>
      selectedSession
        ? state.workspaces.find((w) => w.id === selectedSession.workspaceId) ?? null
        : null,
    [state.workspaces, selectedSession],
  );

  const selectedSessionJobs = useMemo(() => {
    if (!selectedSessionId) return [];
    const knownIds = state.sessionJobIds[selectedSessionId];
    if (knownIds && knownIds.length > 0) {
      const idSet = new Set(knownIds);
      return state.jobs.filter((j) => idSet.has(j.id) || j.sessionId === selectedSessionId);
    }
    return state.jobs.filter((j) => j.sessionId === selectedSessionId);
  }, [state.jobs, state.sessionJobIds, selectedSessionId]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshWorkspaces();
    } finally {
      setTimeout(() => setRefreshing(false), 350);
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-[var(--surface-base)] text-zinc-100">
        {/* 顶层微弱氛围高光 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-gradient-to-b from-indigo-500/[0.08] via-cyan-500/[0.03] to-transparent"
        />

        <TitleBar
          activeView={activeView}
          onChangeView={setActiveView}
          stats={state.stats}
          routerMetrics={state.routerMetrics}
          routingInFlight={state.routingInFlight}
          pendingClarifyCount={state.pendingClarifications.length}
          hasSelectedSession={Boolean(selectedSession)}
          refreshing={refreshing}
          onRefreshWorkspaces={() => void handleRefresh()}
          onOpenDoctor={() => setDoctorOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        <div className="relative z-10 flex min-h-0 flex-1">
          <Sidebar
            workspaces={state.workspaces}
            sessions={state.sessions}
            stats={state.stats}
            selectedWorkspaceId={selectedWorkspaceId}
            selectedSessionId={selectedSessionId}
            carryOverTurnLimit={state.carryOverTurnLimit}
            onSelectWorkspace={(wsId) => {
              setSelectedWorkspaceId(wsId);
              if (activeView === 'workspaces') setActiveView('feed');
            }}
            onSelectSession={openSession}
            onAddWorkspaces={() => void pickWorkspaces()}
            onArchiveSession={(id) => void archiveSession(id)}
            onAttachSession={openSessionTerminal}
          />

          <main className="flex min-w-0 flex-1 flex-col">
            {!state.loading && state.needsSetup && !setupBannerDismissed && (
              <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-xl border border-indigo-400/25 bg-indigo-500/10 px-3.5 py-2 text-xs text-indigo-100">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 shrink-0 text-cyan-300" />
                  <span>
                    {state.workspaces.length === 0
                      ? '尚未添加项目工作区：请先添加本地代码仓库，或打开设置配置默认 Agent 与路由模型。'
                      : '尚未配置直连路由模型 API Key：可在设置中 1-click 选择 OpenAI / Gemini / Anthropic / Ollama。'}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {state.workspaces.length === 0 && (
                    <button
                      type="button"
                      onClick={() => void pickWorkspaces()}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] font-medium hover:bg-white/15"
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                      添加工作区
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(true)}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-500 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-400"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    打开设置
                  </button>
                  <button
                    type="button"
                    aria-label="关闭引导提示"
                    onClick={() => setSetupBannerDismissed(true)}
                    className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
            {activeView === 'feed' && (
              <MissionFeed
                jobs={state.jobs}
                workspaces={state.workspaces}
                sessions={state.sessions}
                auditLogs={state.auditLogs}
                liveJobs={state.liveJobs}
                routingByJobId={state.routingByJobId}
                recentlyCompletedJobIds={state.recentlyCompletedJobIds}
                selectedWorkspaceId={selectedWorkspaceId}
                onClearWorkspaceFilter={() => setSelectedWorkspaceId(null)}
                onOpenSession={openSession}
                onFixJob={(job) => setFixingJob(job)}
                onAttachSession={openSessionTerminal}
                onQuickPrompt={(draft) => setDraftPrefix(draft)}
              />
            )}

            {activeView === 'session' && (
              <SessionDetail
                session={selectedSession}
                workspace={selectedSessionWorkspace}
                jobs={selectedSessionJobs}
                liveJobs={state.liveJobs}
                parsedLogs={state.parsedLogs}
                routingByJobId={state.routingByJobId}
                viewMode={sessionViewMode}
                onAttach={openSessionTerminal}
                onExitTerminal={closeSessionTerminal}
                onOpenExternalTerminal={(id) => void attachSession(id)}
                onArchive={(id) => void archiveSession(id)}
                onFixJob={(job) => setFixingJob(job)}
                onNotice={(tone, message) => pushToast(tone, message)}
              />
            )}

            {activeView === 'workspaces' && (
              <WorkspaceGrid
                workspaces={state.workspaces}
                sessions={state.sessions}
                onRefresh={() => void handleRefresh()}
                onAddWorkspaces={() => void pickWorkspaces()}
                onRemoveWorkspace={(wsId) => void removeWorkspace(wsId)}
                onQuickPromptWorkspace={(wsId) => {
                  setDraftPrefix(`@${wsId}`);
                  setActiveView('feed');
                }}
                onSelectWorkspaceFilter={(wsId) => {
                  setSelectedWorkspaceId(wsId);
                  setActiveView('feed');
                }}
              />
            )}

            {/* 歧义确认弹簧浮卡 */}
            <ClarificationOverlay
              items={state.pendingClarifications}
              onResolve={(id, cand) => void resolveClarification(id, cand)}
            />

            {/* 底部常驻指挥输入框（进入 Pi 原生会话控制台或内嵌终端时隐藏） */}
            {!(
              activeView === 'session' &&
              (selectedSession?.adapter === 'pi' || sessionViewMode === 'terminal')
            ) && (
              <CommandComposer
                workspaces={state.workspaces}
                sessions={state.sessions}
                routingInFlight={state.routingInFlight}
                externalDraft={draftPrefix}
                onConsumeExternalDraft={() => setDraftPrefix(null)}
                dryRunResult={state.dryRunResult}
                onClearDryRun={clearDryRun}
                onSubmit={submitPrompt}
              />
            )}
          </main>
        </div>

        {/* 纠偏重派原生 Modal Dialog */}
        <FixModal
          job={fixingJob}
          workspaces={state.workspaces}
          sessions={state.sessions}
          onClose={() => setFixingJob(null)}
          onConfirm={fixTarget}
        />

        {/* 环境自检原生 Modal Dialog */}
        <DoctorDrawer
          open={doctorOpen}
          onClose={() => setDoctorOpen(false)}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        {/* 全局引擎与路由设置 Modal Dialog */}
        <SettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onSaved={(saved) =>
            pushToast('success', `配置已生效：${saved.defaultAgent} · ${saved.routerResolution.label}`)
          }
          onWorkspacesImported={(count) => {
            if (count > 0) pushToast('success', `已批量导入 ${count} 个工作区`);
          }}
        />

        {/* 轻量右上角 Toast 反馈 */}
        <div
          role="region"
          aria-label="任务通知"
          aria-live="polite"
          className="pointer-events-none fixed top-14 right-4 z-50 flex flex-col gap-2"
        >
          <AnimatePresence>
            {state.toasts.map((toast) => (
              <motion.div
                key={toast.id}
                initial={{ opacity: 0, x: 24, scale: 0.96 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, x: 18, scale: 0.96 }}
                onMouseEnter={() => pauseToast(toast.id)}
                onMouseLeave={() => resumeToast(toast.id, Boolean(toast.sessionId))}
                onFocusCapture={() => pauseToast(toast.id)}
                onBlurCapture={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    resumeToast(toast.id, Boolean(toast.sessionId));
                  }
                }}
                className={`pointer-events-auto flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium shadow-xl backdrop-blur-xl ${
                  toast.tone === 'error'
                    ? 'border-rose-400/35 bg-rose-950/90 text-rose-100'
                    : toast.tone === 'success'
                      ? 'border-emerald-400/35 bg-emerald-950/90 text-emerald-100'
                      : 'border-white/15 bg-[#151a27]/95 text-zinc-100'
                }`}
              >
                {toast.sessionId ? (
                  <button
                    type="button"
                    onClick={() => {
                      openSession(toast.sessionId!);
                      dismissToast(toast.id);
                    }}
                    className="text-left hover:underline"
                  >
                    {toast.message} · 查看会话
                  </button>
                ) : (
                  <span>{toast.message}</span>
                )}
                <button
                  type="button"
                  aria-label="关闭通知"
                  onClick={() => dismissToast(toast.id)}
                  className="rounded p-0.5 text-current/70 transition-colors hover:bg-white/10 hover:text-current"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </div>
    </MotionConfig>
  );
}
