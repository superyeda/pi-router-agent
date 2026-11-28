import {
  CheckCircle2,
  Cpu,
  Database,
  FolderTree,
  Keyboard,
  Loader2,
  RefreshCw,
  Settings,
  Sparkles,
  Stethoscope,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { DoctorReport } from '../../shared/ipc-types.js';

interface DoctorDrawerProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings?: () => void;
}

export function DoctorDrawer({ open, onClose, onOpenSettings }: DoctorDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runCheck = useCallback(async (probe = false) => {
    if (probe) setProbing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await window.routerDesktop.runDoctor({ probe });
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setProbing(false);
    }
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      void runCheck(false);
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, runCheck]);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      className="ra-dialog w-full max-w-lg overflow-hidden"
    >
      <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
        <div className="flex items-center gap-2">
          <Stethoscope className="h-4 w-4 text-indigo-300" />
          <h1 id={titleId} className="text-sm font-semibold text-zinc-100">
            环境自检与配置状态 (Doctor)
          </h1>
        </div>
        <div className="flex items-center gap-1.5">
          {onOpenSettings && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-xs text-cyan-200 hover:bg-white/[0.08]"
            >
              <Settings className="h-3 w-3" />
              去设置
            </button>
          )}
          <button
            type="button"
            disabled={loading || probing}
            onClick={() => void runCheck(false)}
            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/[0.08] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            重新自检
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭自检窗口"
            className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="ra-scroll max-h-[65vh] space-y-3 overflow-y-auto px-5 py-4 text-xs">
        {loading && !report ? (
          <div className="flex items-center justify-center gap-2 py-10 text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
            <span>正在检测本地 Agent CLI、工作区与路由模型...</span>
          </div>
        ) : error ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-950/35 p-3 text-rose-200">
            {error}
          </div>
        ) : report ? (
          <>
            <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-3">
              <div className="flex items-center gap-2.5">
                {report.agentHealth.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                ) : (
                  <XCircle className="h-4 w-4 text-rose-400" />
                )}
                <div>
                  <div className="font-medium text-zinc-100">
                    默认执行引擎 ({report.defaultAgent})
                  </div>
                  <div className="font-mono text-[11px] text-zinc-400">
                    {report.agentHealth.detail}
                  </div>
                </div>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                  report.agentHealth.ok
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {report.agentHealth.ok ? '正常' : '异常'}
              </span>
            </div>

            {/* 本地已检测到的 Agent 列表 */}
            <div className="space-y-1.5 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3">
              <div className="text-[11px] font-medium text-zinc-300">本地 AI 编程 CLI 探测</div>
              <div className="grid grid-cols-2 gap-1.5">
                {report.detectedAgents.map((a) => (
                  <div
                    key={a.name}
                    className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-black/25 px-2.5 py-1.5"
                  >
                    <span className="truncate text-zinc-200">
                      {a.displayName}
                      {a.isDefault ? ' ★' : ''}
                    </span>
                    <span
                      className={`ml-1.5 shrink-0 text-[10px] ${
                        a.installed ? 'text-emerald-300' : 'text-zinc-500'
                      }`}
                    >
                      {a.installed ? 'OK' : '未装'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3.5">
              <div className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-1.5 text-zinc-400">
                  <Cpu className="h-3.5 w-3.5 text-indigo-300" />
                  路由模型
                </span>
                <span className="font-mono text-cyan-300">{report.routerModel}</span>
              </div>
              <div className="flex items-center justify-between gap-4 text-[11px]">
                <span className="text-zinc-500">凭据来源</span>
                <span className="font-mono text-zinc-300">
                  {report.routerResolution.source}
                  {report.routerResolution.baseUrl ? ` · ${report.routerResolution.baseUrl}` : ''}
                </span>
              </div>
              {report.routerResolution.hint && (
                <div className="rounded-lg border border-amber-500/25 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200">
                  {report.routerResolution.hint}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={probing}
                  onClick={() => void runCheck(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/30 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                >
                  {probing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3" />
                  )}
                  探测路由连通性
                </button>
                {(report.llmProbe || report.decisionProbe) && (
                  <div className="flex flex-col items-end gap-0.5 text-[11px]">
                    {report.llmProbe && (
                      <span className={report.llmProbe.ok ? 'text-emerald-300' : 'text-rose-300'}>
                        主模型: {report.llmProbe.detail}
                      </span>
                    )}
                    {report.decisionProbe && (
                      <span
                        className={report.decisionProbe.ok ? 'text-emerald-300' : 'text-rose-300'}
                      >
                        决策模型 ({report.decisionProbe.label.replace(/^systemone:/, '')}):{' '}
                        {report.decisionProbe.detail}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-4 border-t border-white/[0.06] pt-2">
                <span className="inline-flex items-center gap-1.5 text-zinc-400">
                  <FolderTree className="h-3.5 w-3.5 text-indigo-300" />
                  已选工作区
                </span>
                <span className="font-mono text-zinc-200">{report.workspaceCount} 个</span>
              </div>

              <div className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-1.5 text-zinc-400">
                  <Terminal className="h-3.5 w-3.5 text-indigo-300" />
                  默认接管终端
                </span>
                <span className="font-mono text-zinc-200">{report.detectedTerminal}</span>
              </div>

              <div className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-1.5 text-zinc-400">
                  <Keyboard className="h-3.5 w-3.5 text-indigo-300" />
                  悬浮快搜快捷键
                </span>
                <kbd className="rounded border border-white/15 bg-black/40 px-2 py-0.5 font-mono text-[11px] text-zinc-200">
                  {report.quickLaunchShortcut}
                </kbd>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-black/30 p-3.5 text-[11px]">
              <div className="flex items-center gap-1.5 font-medium text-zinc-300">
                <Database className="h-3.5 w-3.5 text-zinc-400" />
                与命令行 `ra` 共享数据路径
              </div>
              <div className="space-y-1 font-mono text-zinc-400">
                <div className="truncate">配置: {report.configPath}</div>
                <div className="truncate">密钥: {report.envPath}</div>
                <div className="truncate">状态库: {report.dbPath}</div>
                <div className="truncate">
                  工作区目录:{' '}
                  {report.workspacePaths.length > 0 ? report.workspacePaths.join(', ') : '尚未选择'}
                </div>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </dialog>
  );
}
