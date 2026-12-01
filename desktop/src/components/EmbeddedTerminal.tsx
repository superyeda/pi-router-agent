import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import {
  Archive,
  ArrowLeft,
  ExternalLink,
  FolderGit2,
  RotateCcw,
  Terminal,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopEvent, SessionCard, WorkspaceProfile } from '../../shared/ipc-types.js';

interface EmbeddedTerminalProps {
  session: SessionCard;
  workspace: WorkspaceProfile | null;
  onExitTerminal: () => void;
  onOpenExternal: (sessionId: string) => void;
  onArchive: (sessionId: string) => void;
  onNotice?: (tone: 'info' | 'success' | 'error', message: string) => void;
}

export function EmbeddedTerminal({
  session,
  workspace,
  onExitTerminal,
  onOpenExternal,
  onArchive,
  onNotice,
}: EmbeddedTerminalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'exited'>('connecting');
  const [exitCode, setExitCode] = useState<number | null>(null);

  const bootTerminal = useCallback(async () => {
    const term = termRef.current;
    const fitAddon = fitRef.current;
    if (!term || !fitAddon) return;

    fitAddon.fit();
    setStatus('connecting');
    setExitCode(null);

    try {
      const res = await window.routerDesktop.terminalOpen({
        sessionId: session.id,
        cols: term.cols || 100,
        rows: term.rows || 30,
      });
      if (res.replay) {
        term.write(res.replay);
      }
      setStatus('connected');
      term.focus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus('exited');
      term.writeln(`\r\n\x1b[31m无法启动内嵌终端: ${msg}\x1b[0m`);
      onNotice?.('error', msg);
    }
  }, [session.id, onNotice]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.35,
      fontFamily:
        "'JetBrains Mono', 'SF Mono', ui-monospace, Menlo, Monaco, Consolas, monospace",
      theme: {
        background: '#0b0e15',
        foreground: '#e4e4e7',
        cursor: '#22d3ee',
        cursorAccent: '#0b0e15',
        selectionBackground: 'rgba(99, 102, 241, 0.35)',
        black: '#18181b',
        red: '#f87171',
        green: '#34d399',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#f4f4f5',
        brightBlack: '#52525b',
        brightRed: '#fca5a5',
        brightGreen: '#6ee7b7',
        brightYellow: '#fcd34d',
        brightBlue: '#93c5fd',
        brightMagenta: '#d8b4fe',
        brightCyan: '#67e8f9',
        brightWhite: '#ffffff',
      },
      allowProposedApi: true,
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon((_event, uri) => {
      void window.routerDesktop.openExternal(uri);
    });

    term.loadAddon(fitAddon);
    term.loadAddon(webLinksAddon);
    term.open(el);

    termRef.current = term;
    fitRef.current = fitAddon;

    const dataDisposable = term.onData((data) => {
      void window.routerDesktop.terminalWrite({ sessionId: session.id, data });
    });

    const unsubEvent = window.routerDesktop.onEvent((evt: DesktopEvent) => {
      if (evt.type === 'terminal:data' && evt.payload.sessionId === session.id) {
        term.write(evt.payload.data);
      } else if (evt.type === 'terminal:exit' && evt.payload.sessionId === session.id) {
        setStatus('exited');
        setExitCode(evt.payload.exitCode);
        term.writeln(
          `\r\n\x1b[90m[终端进程已退出，exit=${evt.payload.exitCode}${evt.payload.error ? ` · ${evt.payload.error}` : ''}]\x1b[0m`,
        );
      }
    });

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const resizeObserver = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!fitRef.current || !termRef.current) return;
        fitRef.current.fit();
        void window.routerDesktop.terminalResize({
          sessionId: session.id,
          cols: termRef.current.cols,
          rows: termRef.current.rows,
        });
      }, 40);
    });
    resizeObserver.observe(el);

    void bootTerminal();

    return () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeObserver.disconnect();
      unsubEvent();
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [session.id, bootTerminal]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0b0e15]">
      {/* 内嵌终端顶部控制条 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] bg-black/35 px-5 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onExitTerminal}
            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1 text-xs text-zinc-200 hover:bg-white/[0.08]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回对话
          </button>

          <span className="rounded-md border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-cyan-200">
            #{session.id}
          </span>
          <span className="truncate text-sm font-semibold text-zinc-100">{session.title}</span>

          <span className="hidden items-center gap-1 font-mono text-[11px] text-zinc-400 sm:inline-flex">
            <FolderGit2 className="h-3 w-3 text-indigo-300" />
            {workspace?.name ?? session.workspaceId}
          </span>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
              status === 'connected'
                ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-200'
                : status === 'connecting'
                  ? 'border-cyan-400/35 bg-cyan-500/12 text-cyan-200'
                  : 'border-zinc-500/35 bg-zinc-700/30 text-zinc-300'
            }`}
          >
            <Terminal className="h-3 w-3" />
            {status === 'connected'
              ? `内嵌 ${session.adapter} 终端`
              : status === 'connecting'
                ? '正在接入...'
                : `已退出 (${exitCode ?? 0})`}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {status === 'exited' && (
            <button
              type="button"
              onClick={() => void bootTerminal()}
              className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重新接入
            </button>
          )}

          <button
            type="button"
            onClick={() => onOpenExternal(session.id)}
            title="在系统外部终端打开"
            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.08]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            外部终端
          </button>

          {session.status !== 'archived' && (
            <button
              type="button"
              onClick={() => onArchive(session.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-300 hover:border-amber-400/30 hover:text-amber-200"
            >
              <Archive className="h-3.5 w-3.5" />
              归档
            </button>
          )}
        </div>
      </div>

      {/* xterm.js 终端渲染容器 */}
      <div
        ref={containerRef}
        onClick={() => termRef.current?.focus()}
        className="min-h-0 flex-1 overflow-hidden p-3"
      />
    </div>
  );
}
