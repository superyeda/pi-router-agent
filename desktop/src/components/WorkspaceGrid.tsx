import { FolderGit2, GitBranch, GitCommitHorizontal, Plus, RefreshCw } from 'lucide-react';
import { motion } from 'motion/react';
import type { SessionCard, WorkspaceProfile } from '../../shared/ipc-types.js';
import { formatRelativeTime } from '../lib/format.js';

interface WorkspaceGridProps {
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  onRefresh: () => void;
  onQuickPromptWorkspace: (workspaceId: string) => void;
  onSelectWorkspaceFilter: (workspaceId: string) => void;
}

export function WorkspaceGrid({
  workspaces,
  sessions,
  onRefresh,
  onQuickPromptWorkspace,
  onSelectWorkspaceFilter,
}: WorkspaceGridProps) {
  return (
    <div className="ra-scroll flex-1 overflow-y-auto px-5 py-5">
      <div className="mx-auto max-w-5xl">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">自动发现的工作区画像</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Router Layer 1 会基于这些项目元信息、技术栈与近期 Git 活跃记录进行精准语义匹配。
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-200 transition-colors hover:bg-white/[0.09]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重新扫描
          </button>
        </div>

        {workspaces.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/[0.1] py-14 text-center text-xs text-zinc-500">
            未扫描到任何工作区，请打开右上角「自检」确认 workspaceRoots 配置。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {workspaces.map((ws, idx) => {
              const activeCount = sessions.filter(
                (s) => s.workspaceId === ws.id && s.status !== 'archived',
              ).length;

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

                      {ws.gitBranch && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-fuchsia-400/25 bg-fuchsia-500/12 px-2 py-0.5 font-mono text-[10.5px] text-fuchsia-200">
                          <GitBranch className="h-3 w-3" />
                          {ws.gitBranch}
                        </span>
                      )}
                    </div>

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
