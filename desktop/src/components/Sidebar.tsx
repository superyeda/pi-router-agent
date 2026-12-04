import {
  Archive,
  FolderGit2,
  GitBranch,
  Inbox,
  Plus,
  Terminal,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useState } from 'react';
import type { JobManagerStats, SessionCard, WorkspaceProfile } from '../../shared/ipc-types.js';
import { formatRelativeTime, getAdapterDisplayName } from '../lib/format.js';

interface SidebarProps {
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  stats: JobManagerStats;
  selectedWorkspaceId: string | null;
  selectedSessionId: string | null;
  carryOverTurnLimit: number;
  onSelectWorkspace: (workspaceId: string | null) => void;
  onSelectSession: (sessionId: string) => void;
  onAddWorkspaces: () => void;
  onArchiveSession: (sessionId: string) => void;
  onAttachSession: (sessionId: string) => void;
}

export function Sidebar({
  workspaces,
  sessions,
  stats,
  selectedWorkspaceId,
  selectedSessionId,
  carryOverTurnLimit,
  onSelectWorkspace,
  onSelectSession,
  onAddWorkspaces,
  onArchiveSession,
  onAttachSession,
}: SidebarProps) {
  const [showArchived, setShowArchived] = useState(false);

  const runningSessions = useMemo(
    () => new Set(stats.running.map((r) => r.sessionId)),
    [stats.running],
  );
  const queuedBySession = useMemo(() => {
    const map = new Map<string, number>();
    for (const q of stats.queued) {
      map.set(q.sessionId, (map.get(q.sessionId) ?? 0) + 1);
    }
    return map;
  }, [stats.queued]);

  const activeCountsByWs = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sessions) {
      if (s.status !== 'archived') {
        map.set(s.workspaceId, (map.get(s.workspaceId) ?? 0) + 1);
      }
    }
    return map;
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      if (!showArchived && s.status === 'archived') return false;
      if (selectedWorkspaceId && s.workspaceId !== selectedWorkspaceId) return false;
      return true;
    });
  }, [sessions, showArchived, selectedWorkspaceId]);

  const archivedCount = useMemo(
    () =>
      sessions.filter(
        (s) =>
          s.status === 'archived' && (!selectedWorkspaceId || s.workspaceId === selectedWorkspaceId),
      ).length,
    [sessions, selectedWorkspaceId],
  );

  return (
    <aside className="flex w-[272px] shrink-0 flex-col border-r border-white/[0.07] bg-[var(--surface-sidebar)] select-none">
      {/* 工作区筛选区 */}
      <div className="border-b border-white/[0.06] px-3 py-3">
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            工作区 ({workspaces.length})
          </span>
          <button
            type="button"
            onClick={onAddWorkspaces}
            aria-label="添加工作区"
            className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.04] p-1 text-zinc-300 transition-colors hover:border-indigo-400/35 hover:bg-indigo-500/20 hover:text-indigo-100"
          >
            <Plus className="h-3 w-3" />
          </button>
        </div>

        <div className="ra-scroll max-h-[188px] space-y-0.5 overflow-y-auto pr-0.5">
          {workspaces.length === 0 ? (
            <button
              type="button"
              onClick={onAddWorkspaces}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-white/[0.12] bg-white/[0.02] px-2.5 py-2.5 text-xs text-zinc-300 transition-colors hover:border-indigo-400/40 hover:bg-indigo-500/12 hover:text-indigo-100"
            >
              <Plus className="h-3.5 w-3.5" />
              选择工作区目录
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onSelectWorkspace(null)}
              className={`relative flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                selectedWorkspaceId === null
                  ? 'text-white'
                  : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
              }`}
            >
              {selectedWorkspaceId === null && (
                <motion.span
                  layoutId="sidebar-ws-pill"
                  transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                  className="absolute inset-0 rounded-lg border border-indigo-400/25 bg-indigo-500/15"
                />
              )}
              <span className="relative z-10 flex items-center gap-2 font-medium">
                <Inbox className="h-3.5 w-3.5 text-indigo-300" />
                全部工作区
              </span>
              <span className="relative z-10 font-mono text-[10.5px] tabular-nums text-zinc-400">
                {sessions.filter((s) => s.status !== 'archived').length}
              </span>
            </button>
          )}

          {workspaces.map((ws) => {
            const isSelected = selectedWorkspaceId === ws.id;
            const count = activeCountsByWs.get(ws.id) ?? 0;
            const hasRunning = stats.running.some((r) => r.workspaceId === ws.id);
            return (
              <button
                key={ws.id}
                type="button"
                onClick={() => onSelectWorkspace(ws.id)}
                className={`relative flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                  isSelected
                    ? 'text-white'
                    : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                }`}
              >
                {isSelected && (
                  <motion.span
                    layoutId="sidebar-ws-pill"
                    transition={{ type: 'spring', stiffness: 450, damping: 35 }}
                    className="absolute inset-0 rounded-lg border border-indigo-400/25 bg-indigo-500/15"
                  />
                )}
                <div className="relative z-10 flex min-w-0 items-center gap-2">
                  <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span className="truncate font-medium">{ws.name}</span>
                  {hasRunning && (
                    <span className="ra-pulse-dot h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-400 text-cyan-400" />
                  )}
                </div>
                <div className="relative z-10 flex shrink-0 items-center gap-1.5">
                  {ws.gitBranch && (
                    <span className="hidden max-w-[68px] items-center gap-0.5 truncate rounded bg-white/[0.05] px-1 py-0.5 font-mono text-[9.5px] text-zinc-400 xl:inline-flex">
                      <GitBranch className="h-2.5 w-2.5 shrink-0" />
                      {ws.gitBranch}
                    </span>
                  )}
                  {count > 0 && (
                    <span className="font-mono text-[10.5px] tabular-nums text-zinc-400">
                      {count}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 会话状态卡列表 */}
      <div className="flex min-h-0 flex-1 flex-col px-3 pt-3">
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            会话状态卡 ({filteredSessions.length})
          </span>
          {archivedCount > 0 && (
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className="text-[11px] text-zinc-500 transition-colors hover:text-zinc-300"
            >
              {showArchived ? '隐藏归档' : `归档 (${archivedCount})`}
            </button>
          )}
        </div>

        <div className="ra-scroll flex-1 space-y-1.5 overflow-y-auto pb-4 pr-0.5">
          {filteredSessions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/[0.08] px-3 py-6 text-center text-xs text-zinc-500">
              暂无会话，直接在底部输入需求即可自动路由创建。
            </div>
          ) : (
            <AnimatePresence initial={false}>
              {filteredSessions.map((session) => {
                const isRunning =
                  runningSessions.has(session.id) || session.runState === 'running';
                const queuedCount = queuedBySession.get(session.id) ?? 0;
                const isSelected = selectedSessionId === session.id;
                const turnRatio = Math.min(1, session.turnCount / Math.max(1, carryOverTurnLimit));
                const nearCarryOver = session.turnCount >= carryOverTurnLimit - 2;

                return (
                  <motion.div
                    key={session.id}
                    layout
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    transition={{ duration: 0.2 }}
                    onClick={() => onSelectSession(session.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectSession(session.id);
                      }
                    }}
                    className={`group relative cursor-pointer rounded-xl border p-2.5 transition-all ${
                      isSelected
                        ? 'border-indigo-400/35 bg-indigo-500/[0.13] shadow-sm shadow-indigo-950/40'
                        : 'border-white/[0.06] bg-white/[0.025] hover:border-white/[0.12] hover:bg-white/[0.05]'
                    } ${session.status === 'archived' ? 'opacity-60' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isRunning ? (
                          <span className="ra-pulse-dot h-2 w-2 shrink-0 rounded-full bg-cyan-400 text-cyan-400" />
                        ) : session.status === 'archived' ? (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-600" />
                        ) : (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400/80" />
                        )}
                        <span className="font-mono text-[11px] font-semibold text-cyan-300">
                          #{session.id}
                        </span>
                        <span className="truncate text-[11px] text-zinc-400">
                          {session.workspaceId}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {queuedCount > 0 && (
                          <span className="rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[10px] text-amber-300">
                            +{queuedCount}
                          </span>
                        )}
                        <span className="text-[10.5px] text-zinc-500 group-hover:hidden">
                          {formatRelativeTime(session.lastActiveAt)}
                        </span>
                        <div className="hidden items-center gap-1 group-hover:flex">
                          <button
                            type="button"
                            title={`在终端接管 ${getAdapterDisplayName(session.adapter)}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onAttachSession(session.id);
                            }}
                            className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-cyan-300"
                          >
                            <Terminal className="h-3 w-3" />
                          </button>
                          {session.status !== 'archived' && (
                            <button
                              type="button"
                              title="归档会话"
                              onClick={(e) => {
                                e.stopPropagation();
                                onArchiveSession(session.id);
                              }}
                              className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-amber-300"
                            >
                              <Archive className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="mt-1 truncate text-[12.5px] font-medium text-zinc-100">
                      {session.title}
                    </div>

                    {session.summary && (
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-zinc-400">
                        {session.summary}
                      </p>
                    )}

                    {/* 轮次进度微条 */}
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                        <div
                          style={{ width: `${Math.max(6, Math.round(turnRatio * 100))}%` }}
                          className={`h-full rounded-full transition-all duration-300 ${
                            nearCarryOver
                              ? 'bg-gradient-to-r from-amber-400 to-rose-400'
                              : 'bg-gradient-to-r from-indigo-400/70 to-cyan-400/70'
                          }`}
                        />
                      </div>
                      <span
                        className={`font-mono text-[10px] tabular-nums ${
                          nearCarryOver ? 'text-amber-300' : 'text-zinc-500'
                        }`}
                      >
                        {session.turnCount}/{carryOverTurnLimit} 轮
                      </span>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          )}
        </div>
      </div>
    </aside>
  );
}
