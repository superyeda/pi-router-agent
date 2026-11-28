import {
  Activity,
  FolderKanban,
  Layers,
  MessageSquareText,
  RefreshCw,
  Settings,
  Stethoscope,
} from 'lucide-react';
import { motion } from 'motion/react';
import type { JobManagerStats, RouterMetricsRow } from '../../shared/ipc-types.js';
import type { MainView } from '../store/useRouterStore.js';
import { RouterMetrics } from './RouterMetrics.js';

interface TitleBarProps {
  activeView: MainView;
  onChangeView: (view: MainView) => void;
  stats: JobManagerStats;
  routerMetrics: RouterMetricsRow[];
  routingInFlight: number;
  pendingClarifyCount: number;
  hasSelectedSession: boolean;
  refreshing: boolean;
  onRefreshWorkspaces: () => void;
  onOpenDoctor: () => void;
  onOpenSettings: () => void;
}

const TABS: Array<{ id: MainView; label: string; icon: typeof Activity }> = [
  { id: 'feed', label: '总览流', icon: Activity },
  { id: 'session', label: '会话详情', icon: MessageSquareText },
  { id: 'workspaces', label: '工作区画像', icon: FolderKanban },
];

export function TitleBar({
  activeView,
  onChangeView,
  stats,
  routerMetrics,
  routingInFlight,
  pendingClarifyCount,
  hasSelectedSession,
  refreshing,
  onRefreshWorkspaces,
  onOpenDoctor,
  onOpenSettings,
}: TitleBarProps) {
  const runningCount = stats.running.length;
  const queuedCount = stats.queued.length;

  return (
    <header className="app-drag flex h-12 shrink-0 items-center justify-between border-b border-white/[0.07] bg-black/25 pr-4 pl-[84px] select-none">
      {/* 左侧品牌标识 */}
      <div className="flex items-center gap-2.5">
        <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500/85 to-cyan-400/85 shadow-sm shadow-indigo-500/30">
          <Layers className="h-3.5 w-3.5 text-white" />
        </div>
        <span className="text-[13px] font-semibold tracking-tight text-zinc-100">
          RouterAgent
        </span>
        <span className="hidden rounded-md border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 sm:inline-block">
          ⌘⇧R 快搜
        </span>
      </div>

      {/* 中间共享元素弹性滑块导航 */}
      <nav
        aria-label="主视图切换"
        className="app-no-drag relative flex items-center rounded-xl border border-white/[0.08] bg-black/35 p-0.5"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeView === tab.id;
          const disabled = tab.id === 'session' && !hasSelectedSession;
          return (
            <button
              key={tab.id}
              type="button"
              disabled={disabled}
              onClick={() => onChangeView(tab.id)}
              className={`relative flex items-center gap-1.5 rounded-[10px] px-3 py-1 text-xs font-medium transition-colors ${
                isActive
                  ? 'text-white'
                  : disabled
                    ? 'cursor-not-allowed text-zinc-600'
                    : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId="titlebar-active-tab"
                  transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                  className="absolute inset-0 rounded-[10px] border border-white/[0.1] bg-white/[0.1] shadow-sm"
                />
              )}
              <Icon className="relative z-10 h-3.5 w-3.5" />
              <span className="relative z-10">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* 右侧状态胶囊与工具按钮 */}
      <div className="app-no-drag flex items-center gap-2">
        <div className="flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.035] px-2.5 py-1 text-[11px] text-zinc-300">
          {routingInFlight > 0 ? (
            <span className="inline-flex items-center gap-1.5 text-indigo-300">
              <span className="ra-pulse-dot h-2 w-2 rounded-full bg-indigo-400 text-indigo-400" />
              路由中 {routingInFlight}
            </span>
          ) : runningCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 text-cyan-300">
              <span className="ra-pulse-dot h-2 w-2 rounded-full bg-cyan-400 text-cyan-400" />
              <span className="tabular-nums">运行中 {runningCount}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-emerald-300/90">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              就绪
            </span>
          )}

          {queuedCount > 0 && (
            <span className="border-l border-white/10 pl-2 font-mono tabular-nums text-amber-300">
              排队 {queuedCount}
            </span>
          )}

          {pendingClarifyCount > 0 && (
            <span className="border-l border-white/10 pl-2 font-mono tabular-nums text-rose-300">
              待确认 {pendingClarifyCount}
            </span>
          )}
        </div>

        <RouterMetrics rows={routerMetrics} />

        <button
          type="button"
          onClick={onRefreshWorkspaces}
          title="强制刷新工作区画像"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-400 transition-colors hover:border-white/15 hover:bg-white/[0.08] hover:text-zinc-100"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-cyan-300' : ''}`} />
        </button>

        <button
          type="button"
          onClick={onOpenDoctor}
          title="环境自检 (Doctor)"
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 text-[11.5px] text-zinc-300 transition-colors hover:border-white/15 hover:bg-white/[0.08] hover:text-white"
        >
          <Stethoscope className="h-3.5 w-3.5 text-indigo-300" />
          <span className="hidden md:inline">自检</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title="引擎与路由模型设置"
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 text-[11.5px] text-zinc-300 transition-colors hover:border-white/15 hover:bg-white/[0.08] hover:text-white"
        >
          <Settings className="h-3.5 w-3.5 text-cyan-300" />
          <span className="hidden md:inline">设置</span>
        </button>
      </div>
    </header>
  );
}
