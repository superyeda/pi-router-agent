import { FolderPlus, MessageSquare, Repeat2, X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import type {
  FixTargetRequest,
  JobRecord,
  SessionCard,
  WorkspaceProfile,
} from '../../shared/ipc-types.js';

interface FixModalProps {
  job: JobRecord | null;
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  onClose: () => void;
  onConfirm: (req: FixTargetRequest) => Promise<unknown>;
}

export function FixModal({
  job,
  workspaces,
  sessions,
  onClose,
  onConfirm,
}: FixModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (job && !dialog.open) {
      dialog.showModal();
    } else if (!job && dialog.open) {
      dialog.close();
    }
  }, [job]);

  const activeSessions = sessions.filter((s) => s.status !== 'archived').slice(0, 10);

  const handlePick = async (target: FixTargetRequest['target']) => {
    if (!job) return;
    await onConfirm({
      prompt: job.prompt,
      target,
    });
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      className="ra-dialog w-full max-w-xl overflow-hidden"
    >
      {job && (
        <>
          <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Repeat2 className="h-4 w-4 text-amber-300" />
                <h1 id={titleId} className="text-sm font-semibold text-zinc-100">
                  纠偏重派 (/fix)
                </h1>
              </div>
              <p className="mt-1 line-clamp-2 text-xs text-zinc-400">
                原需求：「{job.prompt}」
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="ra-scroll max-h-[60vh] space-y-4 overflow-y-auto px-5 py-4">
            {activeSessions.length > 0 && (
              <div>
                <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  复用已有活跃会话
                </h2>
                <div className="space-y-1.5">
                  {activeSessions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() =>
                        void handlePick({
                          workspaceId: s.workspaceId,
                          action: 'reuse',
                          sessionId: s.id,
                        })
                      }
                      className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2.5 text-left transition-colors hover:border-indigo-400/40 hover:bg-indigo-500/15"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs">
                          <MessageSquare className="h-3.5 w-3.5 text-cyan-300" />
                          <span className="font-mono font-semibold text-cyan-300">#{s.id}</span>
                          <span className="font-mono text-zinc-200">@{s.workspaceId}</span>
                          <span className="truncate font-medium text-zinc-100">{s.title}</span>
                        </div>
                        {s.summary && (
                          <p className="mt-0.5 truncate pl-5 text-[11px] text-zinc-400">
                            {s.summary}
                          </p>
                        )}
                      </div>
                      <span className="shrink-0 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10.5px] text-emerald-300">
                        复用
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                在指定工作区新建干净会话
              </h2>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() =>
                      void handlePick({
                        workspaceId: ws.id,
                        action: 'new',
                        sessionId: null,
                      })
                    }
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2 text-left transition-colors hover:border-cyan-400/40 hover:bg-cyan-500/12"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-zinc-100">
                        <FolderPlus className="h-3.5 w-3.5 text-indigo-300" />@{ws.id}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-zinc-400">
                        {ws.description || ws.path}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
