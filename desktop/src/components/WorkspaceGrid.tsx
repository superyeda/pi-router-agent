import {
  FolderGit2,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import type { SessionCard, WorkspaceProfile } from '../../shared/ipc-types.js';
import { formatRelativeTime } from '../lib/format.js';

interface WorkspaceGridProps {
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  onRefresh: () => void;
  onAddWorkspaces: () => void;
  onRemoveWorkspace: (workspaceId: string) => void;
  onQuickPromptWorkspace: (workspaceId: string) => void;
  onSelectWorkspaceFilter: (workspaceId: string) => void;
}

export function WorkspaceGrid({
  workspaces,
  sessions,
  onRefresh,
  onAddWorkspaces,
  onRemoveWorkspace,
  onQuickPromptWorkspace,
  onSelectWorkspaceFilter,
}: WorkspaceGridProps) {
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  return (
    <div className="ra-scroll flex-1 overflow-y-auto px-5 py-5">
      <div className="mx-auto max-w-5xl">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">已选择的工作区</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              基于你手动选择的本地目录，自动提取项目元信息、技术栈与近期 Git 记录供 Router 语义匹配。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onAddWorkspaces}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/20 px-3 py-1.5 text-xs font-medium text-indigo-100 transition-colors hover:bg-indigo-500/30"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              添加工作区
            </button>
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-200 transition-colors hover:bg-white/[0.09]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新画像
            </button>
          </div>
        </div>

        {workspaces.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.12] px-6 py-14 text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-2xl border border-indigo-400/25 bg-indigo-500/12">
              <FolderPlus className="h-5 w-5 text-indigo-300" />
            </div>
            <p className="text-sm font-medium text-zinc-200">尚未添加任何工作区</p>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-zinc-400">
              选择一个或多个本地代码目录后，Router-Agent 会自动提取技术栈、README 摘要与近期 Git 变更用于智能路由。
            </p>
            <button
              type="button"
              onClick={onAddWorkspaces}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/40 bg-indigo-500/25 px-4 py-2 text-xs font-medium text-indigo-100 transition-colors hover:bg-indigo-500/35"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              选择工作区目录
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {workspaces.map((ws, idx) => {
              const relatedSessions = sessions.filter((s) => s.workspaceId === ws.id);
              const activeCount = relatedSessions.filter((s) => s.status !== 'archived').length;
              const isConfirming = confirmRemoveId === ws.id;

              return (
                <motion.div
                  key={ws.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(idx * 0.03, 0.25), duration: 0.24 }}
                  className="flex flex-col justify-between rounded-2xl border border-white/[0.08] bg-[var(--surface-card)] p-4 transition-colors hover:border-white/[0.15]"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-indigo-400/25 bg-indigo-500/12">
                          <FolderGit2 className="h-4 w-4 text-indigo-300" />
                        </div>
                        <div className="min-w-0">
                          <h3 className="truncate font-mono text-sm font-semibold text-zinc-100">
                            {ws.name}
                          </h3>
                          <p className="truncate font-mono text-[10.5px] text-zinc-500">
                            {ws.path}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {ws.gitBranch && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-fuchsia-400/25 bg-fuchsia-500/12 px-2 py-0.5 font-mono text-[10.5px] text-fuchsia-200">
                            <GitBranch className="h-3 w-3" />
                            {ws.gitBranch}
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={`移除工作区 ${ws.id}`}
                          onClick={() => setConfirmRemoveId(isConfirming ? null : ws.id)}
                          className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.02] p-1 text-zinc-400 transition-colors hover:border-rose-400/35 hover:bg-rose-500/15 hover:text-rose-200"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {isConfirming && (
                      <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-950/35 px-3 py-2 text-[11px]">
                        <span className="text-rose-200">
                          {relatedSessions.length > 0
                            ? `移除后将同步清理该工作区的 ${relatedSessions.length} 个会话记录，确认？`
                            : `确认从工作区列表中移除 ${ws.id}？`}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveId(null)}
                            className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-zinc-300 hover:bg-white/[0.1]"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRemoveId(null);
                              onRemoveWorkspace(ws.id);
                            }}
                            className="rounded-lg border border-rose-400/40 bg-rose-500/25 px-2 py-1 font-medium text-rose-100 hover:bg-rose-500/35"
                          >
                            确认移除
                          </button>
                        </div>
                      </div>
                    )}

                    {ws.description && (
                      <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-zinc-300">
                        {ws.description}
                      </p>
                    )}

                    {ws.techStack.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {ws.techStack.slice(0, 6).map((tech) => (
                          <span
                            key={tech}
                            className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10.5px] text-zinc-300"
                          >
                            {tech}
                          </span>
                        ))}
                      </div>
                    )}

                    {ws.recentCommits.length > 0 && (
                      <div className="mt-3 flex items-center gap-1.5 rounded-lg bg-black/25 px-2.5 py-1.5 text-[11px] text-zinc-400">
                        <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-cyan-400/80" />
                        <span className="truncate">{ws.recentCommits[0]}</span>
                      </div>
                    )}
                  </div>

                  <div className="mt-3.5 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px]">
                    <span className="text-zinc-500">
                      活跃会话 {activeCount} · 扫描于 {formatRelativeTime(ws.scannedAt)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSelectWorkspaceFilter(ws.id)}
                        className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-zinc-300 transition-colors hover:bg-white/[0.08]"
                      >
                        筛选任务
                      </button>
                      <button
                        type="button"
                        onClick={() => onQuickPromptWorkspace(ws.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/30 bg-indigo-500/15 px-2.5 py-1 font-medium text-indigo-200 transition-colors hover:bg-indigo-500/25"
                      >
                        <Plus className="h-3 w-3" />
                        @{ws.id}
                      </button>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
