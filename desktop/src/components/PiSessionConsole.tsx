import {
  AlertTriangle,
  Archive,
  ArrowDown,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  Cpu,
  Download,
  FileCode2,
  Folder,
  FolderGit2,
  FolderOpen,
  Loader2,
  Minimize2,
  Pencil,
  PlugZap,
  RefreshCw,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wrench,
  Zap,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DesktopEvent,
  PiAgentMessage,
  PiCommandInfo,
  PiExtensionUiRequest,
  PiExtensionUiResponse,
  PiModelInfo,
  PiSessionSnapshot,
  SessionCard,
  WorkspaceFileSuggestion,
  WorkspaceProfile,
} from '../../shared/ipc-types.js';
import { getQuickQuery, insertQuickSuggestion, type Suggestion } from '../../shared/quick-suggestions.js';
import { MarkdownView } from './MarkdownView.js';

interface PiSessionConsoleProps {
  session: SessionCard;
  workspace: WorkspaceProfile | null;
  onAttach: (sessionId: string) => void;
  onArchive: (sessionId: string) => void;
  onNotice?: (tone: 'info' | 'success' | 'error', message: string) => void;
}

interface StreamToolItem {
  id: string;
  toolName: string;
  summary: string;
  status: 'running' | 'done' | 'error';
  partialText?: string;
  resultText?: string;
  durationMs?: number;
}

const COMMAND_SOURCE_STYLE: Record<PiCommandInfo['source'], { text: string; className: string }> = {
  skill: { text: 'Skill', className: 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200' },
  prompt: { text: '模板', className: 'border-amber-400/30 bg-amber-500/15 text-amber-200' },
  extension: { text: '扩展', className: 'border-fuchsia-400/30 bg-fuchsia-500/15 text-fuchsia-200' },
  builtin: { text: '内置', className: 'border-zinc-400/25 bg-white/[0.06] text-zinc-300' },
};

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (block && typeof block === 'object' && 'type' in block && block.type === 'text') {
        const txt = (block as { text?: unknown }).text;
        return typeof txt === 'string' ? txt : '';
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function summarizeToolCallArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const obj = args as Record<string, unknown>;
  for (const key of ['path', 'file_path', 'filePath', 'target', 'command']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) {
      const val = obj[key].trim();
      return val.length > 72 ? `${val.slice(0, 72)}…` : val;
    }
  }
  try {
    const raw = JSON.stringify(obj);
    return raw.length > 72 ? `${raw.slice(0, 72)}…` : raw;
  } catch {
    return '';
  }
}

function formatCompactTokens(n: number | null | undefined): string {
  if (n === null || n === undefined) return '0';
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return String(n);
}

function formatContextPercent(percent: number | null | undefined): string | null {
  if (percent === null || percent === undefined || Number.isNaN(percent)) return null;
  if (percent < 10) return `${Number(percent.toFixed(1))}%`;
  return `${Math.round(percent)}%`;
}

interface AtFileQuery {
  query: string;
  start: number;
  end: number;
  quoted: boolean;
}

function extractAtFileQuery(text: string, caret: number): AtFileQuery | null {
  const before = text.slice(0, caret);
  const quotedMatch = /(?:^|[^a-zA-Z0-9._-])(@"([^"\n]*))$/.exec(before);
  if (quotedMatch) {
    const start = caret - quotedMatch[1]!.length;
    const afterTail = text.slice(caret).match(/^[^\s"]*"?/)?.[0].length ?? 0;
    return {
      query: quotedMatch[2] ?? '',
      start,
      end: caret + afterTail,
      quoted: true,
    };
  }
  const plainMatch = /(?:^|[^a-zA-Z0-9._-])(@([^\s@]*))$/.exec(before);
  if (plainMatch) {
    const start = caret - plainMatch[1]!.length;
    const afterTail = text.slice(caret).match(/^\S*/)?.[0].length ?? 0;
    return {
      query: plainMatch[2] ?? '',
      start,
      end: caret + afterTail,
      quoted: false,
    };
  }
  return null;
}

function formatAtMention(item: WorkspaceFileSuggestion): string {
  const raw = item.isDirectory && !item.path.endsWith('/') ? `${item.path}/` : item.path;
  return raw.includes(' ') ? `@"${raw}"` : `@${raw}`;
}

function parseExpandedSkillMessage(text: string): {
  skillName: string;
  skillLocation: string;
  skillBody: string;
  userRequest: string;
} | null {
  const match =
    /^<skill\s+name="([^"]+)"(?:\s+location="([^"]*)")?>\s*([\s\S]*?)\s*<\/skill>(?:\s*([\s\S]*))?$/.exec(
      text.trim(),
    );
  if (!match) return null;
  return {
    skillName: match[1]!,
    skillLocation: match[2] ?? '',
    skillBody: match[3] ?? '',
    userRequest: (match[4] ?? '').trim(),
  };
}

function ToolCallHistoryCard({
  toolName,
  args,
  resultMsg,
}: {
  toolName: string;
  args: unknown;
  resultMsg?: PiAgentMessage;
}) {
  const [open, setOpen] = useState(false);
  const summary = summarizeToolCallArgs(args);
  const isError = Boolean(resultMsg?.isError);
  const resultText = resultMsg ? extractTextContent(resultMsg.content) : '';

  return (
    <div
      className={`rounded-xl border text-xs ${
        isError
          ? 'border-rose-500/30 bg-rose-950/20'
          : 'border-white/[0.08] bg-black/25'
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Wrench className={`h-3 w-3 shrink-0 ${isError ? 'text-rose-300' : 'text-cyan-300'}`} />
          <span className="font-mono font-medium text-zinc-200">{toolName}</span>
          {summary && <span className="truncate font-mono text-[11px] text-zinc-400">{summary}</span>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {resultMsg ? (
            <span className={`text-[10.5px] ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
              {isError ? '失败' : '完成'}
            </span>
          ) : (
            <span className="text-[10.5px] text-zinc-500">已调用</span>
          )}
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
          )}
        </div>
      </button>

      {open && (
        <div className="space-y-2 border-t border-white/[0.06] px-3 py-2 font-mono text-[11px] text-zinc-300">
          {args !== undefined && (
            <div>
              <div className="mb-1 text-[10px] text-zinc-500">参数</div>
              <pre className="ra-scroll max-h-40 overflow-auto rounded-lg bg-black/40 p-2 text-[11px] whitespace-pre-wrap">
                {typeof args === 'string' ? args : JSON.stringify(args, null, 2)}
              </pre>
            </div>
          )}
          {resultText && (
            <div>
              <div className="mb-1 text-[10px] text-zinc-500">输出</div>
              <pre className="ra-scroll max-h-56 overflow-auto rounded-lg bg-black/40 p-2 text-[11px] whitespace-pre-wrap">
                {resultText}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <div className="rounded-xl border border-indigo-400/20 bg-indigo-500/[0.05] text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[11px] text-indigo-200/80 hover:text-indigo-100"
      >
        <span className="inline-flex items-center gap-1.5">
          <Brain className="h-3 w-3 text-indigo-300" />
          思考过程 ({text.length} 字)
        </span>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      </button>
      {open && (
        <div className="ra-scroll max-h-60 overflow-auto border-t border-indigo-400/15 px-3 py-2 text-[11.5px] leading-relaxed whitespace-pre-wrap text-zinc-300">
          {text}
        </div>
      )}
    </div>
  );
}

function ExtensionUiCard({
  request,
  onRespond,
}: {
  request: PiExtensionUiRequest;
  onRespond: (resp: PiExtensionUiResponse) => void;
}) {
  const [val, setVal] = useState(request.prefill ?? '');

  return (
    <div className="rounded-2xl border border-amber-400/35 bg-amber-500/[0.08] p-3.5 text-xs shadow-lg">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-200">
          <Sparkles className="h-3.5 w-3.5" />
          {request.title || 'Pi 扩展请求交互'}
        </span>
        <button
          type="button"
          onClick={() => onRespond({ type: 'extension_ui_response', id: request.id, cancelled: true })}
          className="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
        >
          取消
        </button>
      </div>
      {request.message && <p className="mb-2.5 text-zinc-300">{request.message}</p>}

      {request.method === 'select' && (
        <div className="flex flex-wrap gap-2">
          {(request.options ?? []).map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => onRespond({ type: 'extension_ui_response', id: request.id, value: opt })}
              className="rounded-lg border border-amber-300/30 bg-black/35 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-500/25"
            >
              {opt}
            </button>
          ))}
        </div>
      )}

      {request.method === 'confirm' && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onRespond({ type: 'extension_ui_response', id: request.id, confirmed: true })}
            className="rounded-lg bg-amber-500 px-3 py-1.5 font-medium text-black hover:bg-amber-400"
          >
            确认
          </button>
          <button
            type="button"
            onClick={() => onRespond({ type: 'extension_ui_response', id: request.id, confirmed: false })}
            className="rounded-lg border border-white/15 bg-white/[0.05] px-3 py-1.5 text-zinc-200 hover:bg-white/10"
          >
            拒绝
          </button>
        </div>
      )}

      {(request.method === 'input' || request.method === 'editor') && (
        <div className="space-y-2">
          {request.method === 'editor' ? (
            <textarea
              rows={4}
              value={val}
              onChange={(e) => setVal(e.target.value)}
              className="w-full rounded-xl border border-white/15 bg-black/45 px-3 py-2 font-mono text-xs text-zinc-100 focus:outline-none"
            />
          ) : (
            <input
              type="text"
              value={val}
              placeholder={request.placeholder}
              onChange={(e) => setVal(e.target.value)}
              className="w-full rounded-xl border border-white/15 bg-black/45 px-3 py-1.5 text-xs text-zinc-100 focus:outline-none"
            />
          )}
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => onRespond({ type: 'extension_ui_response', id: request.id, value: val })}
              className="rounded-lg bg-amber-500 px-3 py-1 font-medium text-black hover:bg-amber-400"
            >
              提交给扩展
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function PiSessionConsole({
  session,
  workspace,
  onAttach,
  onArchive,
  onNotice,
}: PiSessionConsoleProps) {
  const [snapshot, setSnapshot] = useState<PiSessionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [connectError, setConnectError] = useState<string | null>(null);

  // 流式运行状态
  const [streamThinking, setStreamThinking] = useState('');
  const [streamText, setStreamText] = useState('');
  const [streamTools, setStreamTools] = useState<StreamToolItem[]>([]);
  const [bashLiveOutput, setBashLiveOutput] = useState('');
  const [retryNotice, setRetryNotice] = useState<string | null>(null);

  // 编辑器与自动补全
  const [input, setInput] = useState('');
  const [caret, setCaret] = useState(0);
  const [menuIdx, setMenuIdx] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [sendBehavior, setSendBehavior] = useState<'steer' | 'followUp'>('steer');
  const [sending, setSending] = useState(false);

  // 控制栏交互
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(session.title);
  const [compactingManual, setCompactingManual] = useState(false);
  const [fileSuggestions, setFileSuggestions] = useState<WorkspaceFileSuggestion[]>([]);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const [pinnedBottom, setPinnedBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const manualCompactRef = useRef(false);
  const fileReqSeqRef = useRef(0);

  const connect = useCallback(async () => {
    setLoading(true);
    setConnectError(null);
    try {
      const snap = await window.routerDesktop.piConnectSession(session.id);
      setSnapshot(snap);
      setStreamThinking('');
      setStreamText('');
      setStreamTools([]);
      setBashLiveOutput('');
      setRetryNotice(null);
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [session.id]);

  useEffect(() => {
    setTitleDraft(session.title);
  }, [session.title]);

  useEffect(() => {
    void connect();
    return () => {
      void window.routerDesktop.piDisconnectSession(session.id);
    };
  }, [connect, session.id]);

  useEffect(() => {
    const unsub = window.routerDesktop.onEvent((evt: DesktopEvent) => {
      if (evt.type !== 'pi:event' || evt.payload.sessionId !== session.id) return;
      const e = evt.payload.event;

      switch (e.type) {
        case 'disconnected':
          setSnapshot((prev) => (prev ? { ...prev, connected: false } : prev));
          if (e.reason) onNotice?.('info', e.reason);
          break;

        case 'state_changed':
          setSnapshot((prev) =>
            prev ? { ...prev, state: { ...prev.state, ...e.state } } : prev,
          );
          break;

        case 'messages_sync':
          setSnapshot((prev) => (prev ? { ...prev, messages: e.messages } : prev));
          setStreamThinking('');
          setStreamText('');
          setStreamTools([]);
          setBashLiveOutput('');
          break;

        case 'stats_updated':
          setSnapshot((prev) => (prev ? { ...prev, stats: e.stats } : prev));
          break;

        case 'commands_updated':
          setSnapshot((prev) => (prev ? { ...prev, commands: e.commands } : prev));
          break;

        case 'agent_start':
          setStreamThinking('');
          setStreamText('');
          setStreamTools([]);
          setRetryNotice(null);
          break;

        case 'agent_settled':
          setRetryNotice(null);
          break;

        case 'message_update': {
          const sub = e.assistantMessageEvent;
          if (sub.type === 'text_delta' && typeof sub.delta === 'string') {
            setStreamText((prev) => prev + sub.delta);
          } else if (sub.type === 'thinking_delta' && typeof sub.delta === 'string') {
            setStreamThinking((prev) => prev + sub.delta);
          } else if (sub.type === 'error' && sub.error?.errorMessage) {
            onNotice?.('error', sub.error.errorMessage);
          }
          break;
        }

        case 'tool_execution_start': {
          const id = e.toolCallId || `${e.toolName}-${Date.now()}`;
          const summary = summarizeToolCallArgs(e.args);
          setStreamTools((prev) => [
            ...prev,
            { id, toolName: e.toolName, summary, status: 'running' },
          ]);
          break;
        }

        case 'tool_execution_update': {
          const partial =
            e.partialResult && typeof e.partialResult === 'object' && 'content' in e.partialResult
              ? extractTextContent((e.partialResult as { content?: unknown }).content)
              : '';
          if (!partial) break;
          setStreamTools((prev) => {
            const next = [...prev];
            for (let i = next.length - 1; i >= 0; i -= 1) {
              const item = next[i]!;
              if (
                (e.toolCallId && item.id === e.toolCallId) ||
                (!e.toolCallId && item.toolName === e.toolName && item.status === 'running')
              ) {
                next[i] = { ...item, partialText: partial };
                break;
              }
            }
            return next;
          });
          break;
        }

        case 'tool_execution_end': {
          const resultText =
            e.result && typeof e.result === 'object' && 'content' in e.result
              ? extractTextContent((e.result as { content?: unknown }).content)
              : '';
          setStreamTools((prev) => {
            const next = [...prev];
            for (let i = next.length - 1; i >= 0; i -= 1) {
              const item = next[i]!;
              if (
                (e.toolCallId && item.id === e.toolCallId) ||
                (!e.toolCallId && item.toolName === e.toolName && item.status === 'running')
              ) {
                next[i] = {
                  ...item,
                  status: e.isError ? 'error' : 'done',
                  durationMs: e.durationMs,
                  resultText: resultText || item.partialText,
                };
                break;
              }
            }
            return next;
          });
          break;
        }

        case 'bash_execution_update':
          setBashLiveOutput((prev) => prev + e.delta);
          break;

        case 'compaction_start':
          if (!manualCompactRef.current) {
            onNotice?.('info', 'Pi 正在压缩上下文...');
          }
          break;

        case 'compaction_end':
          if (manualCompactRef.current) break;
          if (e.errorMessage) {
            if (/nothing to compact/i.test(e.errorMessage)) {
              onNotice?.('info', '当前会话内容较少，暂无需压缩上下文');
            } else if (/already compacted/i.test(e.errorMessage)) {
              onNotice?.('info', '当前会话刚刚已压缩，暂无需重复压缩');
            } else {
              onNotice?.('error', `压缩失败：${e.errorMessage}`);
            }
          } else if (!e.aborted) {
            onNotice?.('success', 'Pi 上下文压缩完成');
          }
          break;

        case 'auto_retry_start':
          setRetryNotice(
            `遇到瞬时错误，正在第 ${e.attempt}/${e.maxAttempts} 次自动重试${e.errorMessage ? `（${e.errorMessage}）` : ''}...`,
          );
          break;

        case 'auto_retry_end':
          if (e.success) setRetryNotice(null);
          else setRetryNotice(`重试失败：${e.finalError ?? '请检查模型或网络'}`);
          break;

        case 'queue_update':
          setSnapshot((prev) =>
            prev
              ? { ...prev, queuedSteering: e.steering, queuedFollowUp: e.followUp }
              : prev,
          );
          break;

        case 'extension_ui_request': {
          const req = e.request;
          if (req.method === 'notify' && req.message) {
            const tone = req.notifyType === 'error' ? 'error' : req.notifyType === 'warning' ? 'info' : 'success';
            onNotice?.(tone, req.message);
          } else if (req.method === 'set_editor_text' && typeof req.text === 'string') {
            setInput(req.text);
            setCaret(req.text.length);
          } else if (req.method === 'setStatus' && req.statusKey) {
            setSnapshot((prev) => {
              if (!prev) return prev;
              const nextStatus = { ...prev.statusEntries };
              if (req.statusText) nextStatus[req.statusKey!] = req.statusText;
              else delete nextStatus[req.statusKey!];
              return { ...prev, statusEntries: nextStatus };
            });
          } else if (req.method === 'setWidget' && req.widgetKey) {
            setSnapshot((prev) => {
              if (!prev) return prev;
              const nextWidgets = { ...prev.widgets };
              if (Array.isArray(req.widgetLines) && req.widgetLines.length > 0) {
                nextWidgets[req.widgetKey!] = {
                  lines: req.widgetLines,
                  placement: req.widgetPlacement ?? 'aboveEditor',
                };
              } else {
                delete nextWidgets[req.widgetKey!];
              }
              return { ...prev, widgets: nextWidgets };
            });
          } else if (
            req.method === 'select' ||
            req.method === 'confirm' ||
            req.method === 'input' ||
            req.method === 'editor'
          ) {
            setSnapshot((prev) =>
              prev
                ? {
                    ...prev,
                    pendingUiRequests: [
                      ...prev.pendingUiRequests.filter((r) => r.id !== req.id),
                      req,
                    ],
                  }
                : prev,
            );
          }
          break;
        }

        case 'extension_ui_resolved':
          setSnapshot((prev) =>
            prev
              ? {
                  ...prev,
                  pendingUiRequests: prev.pendingUiRequests.filter(
                    (r) => r.id !== e.requestId,
                  ),
                }
              : prev,
          );
          break;

        case 'extension_error':
          onNotice?.('error', `Pi 扩展错误：${e.error}`);
          break;
      }
    });
    return unsub;
  }, [session.id, onNotice]);

  // 自动滚动到底部
  const scrollSignature = `${snapshot?.messages.length ?? 0}:${streamText.length}:${streamThinking.length}:${streamTools.length}:${bashLiveOutput.length}`;
  useEffect(() => {
    if (!pinnedBottom) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollSignature, pinnedBottom]);

  // 构建 toolCallId -> toolResult 映射，将工具入参和结果聚合展示
  const toolResultsByCallId = useMemo(() => {
    const map = new Map<string, PiAgentMessage>();
    for (const msg of snapshot?.messages ?? []) {
      if (msg.role === 'toolResult' && typeof msg.toolCallId === 'string') {
        map.set(msg.toolCallId, msg);
      }
    }
    return map;
  }, [snapshot?.messages]);

  // `/` 自动补全（Pi 指令）与 `@` 自动补全（工作区文件/目录）
  const slashQuery = useMemo(() => {
    if (menuDismissed) return null;
    const q = getQuickQuery(input, caret);
    return q?.trigger === '/' ? q : null;
  }, [menuDismissed, input, caret]);

  const atFileQuery = useMemo(() => {
    if (menuDismissed || slashQuery) return null;
    return extractAtFileQuery(input, caret);
  }, [menuDismissed, slashQuery, input, caret]);

  useEffect(() => {
    if (!atFileQuery) {
      setFileSuggestions([]);
      setFileLoading(false);
      setFileError(null);
      return;
    }
    const seq = ++fileReqSeqRef.current;
    setFileLoading(true);
    setFileError(null);
    void window.routerDesktop
      .piListFiles({ sessionId: session.id, query: atFileQuery.query, limit: 15 })
      .then((list) => {
        if (fileReqSeqRef.current === seq) {
          setFileSuggestions(list);
          setFileLoading(false);
        }
      })
      .catch((err) => {
        if (fileReqSeqRef.current === seq) {
          setFileSuggestions([]);
          setFileLoading(false);
          setFileError(err instanceof Error ? err.message : String(err));
        }
      });
  }, [atFileQuery, session.id]);

  const slashOptions = useMemo<Array<Suggestion & { commandInfo: PiCommandInfo }>>(() => {
    if (!slashQuery || !snapshot) return [];
    const query = slashQuery.query;
    const order: Record<PiCommandInfo['source'], number> = {
      skill: 0,
      prompt: 1,
      extension: 2,
      builtin: 3,
    };
    return [...snapshot.commands]
      .sort((a, b) => order[a.source] - order[b.source])
      .filter(
        (cmd) =>
          cmd.name.toLowerCase().includes(query) ||
          cmd.command.toLowerCase().includes(query) ||
          cmd.description.toLowerCase().includes(query),
      )
      .slice(0, 10)
      .map((cmd) => ({
        token: cmd.command,
        label: cmd.command,
        detail: cmd.description,
        category: cmd.source,
        commandInfo: cmd,
      }));
  }, [slashQuery, snapshot]);

  const activePopupKind: 'slash' | 'file' | null =
    slashOptions.length > 0 ? 'slash' : atFileQuery ? 'file' : null;
  // file 弹窗底部固定附带一项「浏览本机文件 / 文件夹…」
  const popupLength =
    activePopupKind === 'slash'
      ? slashOptions.length
      : activePopupKind === 'file'
        ? fileSuggestions.length + 1
        : 0;
  const activeMenuIdx = Math.min(menuIdx, Math.max(0, popupLength - 1));

  const applyCommandOption = (opt: Suggestion) => {
    if (!slashQuery) return;
    const next = insertQuickSuggestion(input, slashQuery, opt);
    setInput(next.text);
    setCaret(next.caret);
    setMenuIdx(0);
    setMenuDismissed(true);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const applyFileOption = (item: WorkspaceFileSuggestion) => {
    if (!atFileQuery) return;
    const hasSpace = item.path.includes(' ');
    const prefix = input.slice(0, atFileQuery.start);
    const tail = input.slice(atFileQuery.end);

    let inserted: string;
    let shouldClose: boolean;
    if (item.isDirectory) {
      const dirPath = item.path.endsWith('/') ? item.path : `${item.path}/`;
      inserted = hasSpace || atFileQuery.quoted ? `@"${dirPath}` : `@${dirPath}`;
      shouldClose = false;
    } else {
      inserted = `${formatAtMention(item)} `;
      shouldClose = true;
    }

    const nextTail = shouldClose && tail.startsWith(' ') ? tail.slice(1) : tail;
    const nextText = `${prefix}${inserted}${nextTail}`;
    const nextCaret = prefix.length + inserted.length;

    setInput(nextText);
    setCaret(nextCaret);
    setMenuIdx(0);
    setMenuDismissed(shouldClose);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const handleBrowseSystemFiles = async () => {
    try {
      const res = await window.routerDesktop.piPickFiles(session.id);
      if (res.cancelled || res.files.length === 0) return;

      const tokens = res.files.map((item) => formatAtMention(item)).join(' ');
      const inserted = `${tokens} `;

      let nextText: string;
      let nextCaret: number;
      if (atFileQuery) {
        const prefix = input.slice(0, atFileQuery.start);
        const tail = input.slice(atFileQuery.end);
        const nextTail = tail.startsWith(' ') ? tail.slice(1) : tail;
        nextText = `${prefix}${inserted}${nextTail}`;
        nextCaret = prefix.length + inserted.length;
      } else {
        const prefix = input.slice(0, caret);
        const tail = input.slice(caret);
        const needSpaceBefore = prefix.length > 0 && !/\s$/.test(prefix);
        const fullInsert = `${needSpaceBefore ? ' ' : ''}${inserted}`;
        nextText = `${prefix}${fullInsert}${tail}`;
        nextCaret = prefix.length + fullInsert.length;
      }

      setInput(nextText);
      setCaret(nextCaret);
      setMenuIdx(0);
      setMenuDismissed(true);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
      });
    } catch (err) {
      onNotice?.('error', err instanceof Error ? err.message : String(err));
    }
  };

  const isStreaming = Boolean(snapshot?.state.isStreaming);
  const isCompacting = Boolean(snapshot?.state.isCompacting) || compactingManual;

  const handleSend = async () => {
    const trimmed = input.trim();
    if (!trimmed || sending) return;
    setInput('');
    setCaret(0);
    setMenuDismissed(false);
    setSending(true);
    try {
      const res = await window.routerDesktop.piSendInput({
        sessionId: session.id,
        input: trimmed,
        mode: isStreaming ? sendBehavior : 'prompt',
      });
      if (!res.ok) {
        onNotice?.('error', res.message || 'Pi 执行失败');
        setInput(trimmed);
      } else if (res.handledBy === 'control' && res.message) {
        onNotice?.('success', res.message);
      }
    } catch (err) {
      onNotice?.('error', err instanceof Error ? err.message : String(err));
      setInput(trimmed);
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (popupLength > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMenuIdx((activeMenuIdx + 1) % popupLength);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMenuIdx((activeMenuIdx - 1 + popupLength) % popupLength);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        if (activePopupKind === 'slash') {
          const picked = slashOptions[activeMenuIdx];
          if (picked) applyCommandOption(picked);
        } else if (activePopupKind === 'file') {
          if (activeMenuIdx < fileSuggestions.length) {
            const picked = fileSuggestions[activeMenuIdx];
            if (picked) applyFileOption(picked);
          } else {
            void handleBrowseSystemFiles();
          }
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuDismissed(true);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleSelectModel = async (m: PiModelInfo) => {
    setModelPickerOpen(false);
    try {
      await window.routerDesktop.piSetModel({
        sessionId: session.id,
        provider: m.provider,
        modelId: m.id,
      });
      onNotice?.('success', `已切换模型为 ${m.provider}/${m.id}`);
    } catch (err) {
      onNotice?.('error', err instanceof Error ? err.message : String(err));
    }
  };

  const handleChangeThinking = async (level: string) => {
    try {
      await window.routerDesktop.piSetThinkingLevel({ sessionId: session.id, level });
      onNotice?.('info', `Thinking 深度已设为 ${level}`);
    } catch (err) {
      onNotice?.('error', err instanceof Error ? err.message : String(err));
    }
  };

  const handleCompact = async () => {
    manualCompactRef.current = true;
    setCompactingManual(true);
    try {
      const res = await window.routerDesktop.piCompact({ sessionId: session.id });
      if (res.ok) {
        onNotice?.('success', 'Pi 上下文压缩完成');
      } else if (res.skipped) {
        onNotice?.('info', res.message || '当前会话内容较少，暂无需压缩上下文');
      } else {
        onNotice?.('error', res.message || '上下文压缩失败');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotice?.('error', msg);
    } finally {
      manualCompactRef.current = false;
      setCompactingManual(false);
    }
  };

  const handleExportHtml = async () => {
    try {
      const res = await window.routerDesktop.piExportHtml({ sessionId: session.id });
      onNotice?.('success', `已导出会话 HTML：${res.path}`);
    } catch (err) {
      onNotice?.('error', err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveTitle = async () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === (snapshot?.state.sessionName || session.title)) return;
    try {
      await window.routerDesktop.piSetSessionName({ sessionId: session.id, name: trimmed });
      onNotice?.('success', `已重命名会话为「${trimmed}」`);
    } catch (err) {
      onNotice?.('error', err instanceof Error ? err.message : String(err));
    }
  };

  const filteredModels = useMemo(() => {
    const models = snapshot?.availableModels ?? [];
    const q = modelSearch.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q) ||
        (m.name ?? '').toLowerCase().includes(q),
    );
  }, [snapshot?.availableModels, modelSearch]);

  const widgetsAbove = useMemo(
    () =>
      Object.entries(snapshot?.widgets ?? {}).filter(([, w]) => w.placement !== 'belowEditor'),
    [snapshot?.widgets],
  );
  const widgetsBelow = useMemo(
    () =>
      Object.entries(snapshot?.widgets ?? {}).filter(([, w]) => w.placement === 'belowEditor'),
    [snapshot?.widgets],
  );

  const quickExamples = useMemo(() => {
    const cmds = snapshot?.commands ?? [];
    const skills = cmds.filter((c) => c.source === 'skill' || c.source === 'prompt').slice(0, 4);
    return [
      ...skills.map((c) => ({ label: c.command, fill: `${c.command} ` })),
      { label: '/compact', fill: '/compact' },
      { label: '!git status', fill: '!git status' },
    ];
  }, [snapshot?.commands]);

  const currentModelLabel = snapshot?.state.model
    ? `${snapshot.state.model.provider}/${snapshot.state.model.id}`
    : '默认模型';
  const contextUsage = snapshot?.stats?.contextUsage;
  const displayName = snapshot?.state.sessionName || session.title;
  const isShellInput = input.trimStart().startsWith('!');

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* 顶部 Pi 原生会话控制栏 */}
      <div className="shrink-0 border-b border-white/[0.07] bg-black/25 px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="rounded-md border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-cyan-200">
                #{session.id}
              </span>

              {editingTitle ? (
                <div className="flex items-center gap-1">
                  <input
                    autoFocus
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveTitle();
                      if (e.key === 'Escape') setEditingTitle(false);
                    }}
                    onBlur={() => void handleSaveTitle()}
                    className="rounded-md border border-indigo-400/40 bg-black/50 px-2 py-0.5 text-sm font-semibold text-zinc-100 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveTitle()}
                    className="rounded p-0.5 text-emerald-300 hover:bg-white/10"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditingTitle(true)}
                  title="点击重命名 Pi 会话"
                  className="group inline-flex min-w-0 items-center gap-1.5 text-left"
                >
                  <h2 className="truncate text-sm font-semibold text-zinc-100">{displayName}</h2>
                  <Pencil className="h-3 w-3 shrink-0 text-zinc-500 opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
              )}

              {/* 实时连接状态 */}
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                  snapshot?.connected
                    ? isStreaming
                      ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
                      : 'border-emerald-400/30 bg-emerald-500/12 text-emerald-200'
                    : 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    snapshot?.connected
                      ? isStreaming
                        ? 'animate-ping bg-cyan-400'
                        : 'bg-emerald-400'
                      : 'bg-amber-400'
                  }`}
                />
                {snapshot?.connected
                  ? isStreaming
                    ? 'Pi 运行中'
                    : isCompacting
                      ? '正在压缩'
                      : 'Pi RPC 已直连'
                  : loading
                    ? '连接中...'
                    : '未连接'}
              </span>
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
              <span className="inline-flex items-center gap-1 font-mono text-zinc-300">
                <FolderGit2 className="h-3 w-3 text-indigo-300" />
                {workspace?.name ?? session.workspaceId}
              </span>
              {workspace?.gitBranch && (
                <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300">
                  {workspace.gitBranch}
                </span>
              )}
              <span className="font-mono text-[10.5px] text-zinc-500">
                {snapshot?.commands.length ?? 0} 个可用指令
              </span>
              {snapshot?.stats && (
                <span className="font-mono text-[10.5px] text-zinc-400">
                  · ${snapshot.stats.cost.toFixed(4)}
                </span>
              )}
            </div>
          </div>

          {/* 右侧顶部精简操作条（模型/思考强度/上下文已移至底部控制台工具栏） */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!snapshot?.connected}
              onClick={() => void handleExportHtml()}
              title="导出会话 HTML (/export)"
              className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-white/[0.03] px-2 py-1.5 text-[11px] text-zinc-300 hover:bg-white/[0.08] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => void connect()}
              title="刷新 / 重连 Pi RPC"
              className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-white/[0.03] px-2 py-1.5 text-[11px] text-zinc-300 hover:bg-white/[0.08]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => onAttach(session.id)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/30 bg-cyan-500/12 px-2.5 py-1.5 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/22"
            >
              <Terminal className="h-3.5 w-3.5" />
              终端接管
            </button>

            {session.status !== 'archived' && (
              <button
                type="button"
                onClick={() => onArchive(session.id)}
                className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-[11px] text-zinc-300 hover:border-amber-400/30 hover:text-amber-200"
              >
                <Archive className="h-3.5 w-3.5" />
                归档
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 主消息流滚动区 */}
      <div
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (!el) return;
          setPinnedBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 72);
        }}
        className="ra-scroll flex-1 overflow-y-auto px-5 py-5"
      >
        <div className="mx-auto max-w-4xl space-y-5 pb-4">
          {connectError && (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-rose-500/35 bg-rose-950/35 px-4 py-3 text-xs text-rose-200">
              <span className="inline-flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                连接 Pi 会话失败：{connectError}
              </span>
              <button
                type="button"
                onClick={() => void connect()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-500/25 px-2.5 py-1 font-medium hover:bg-rose-500/35"
              >
                <PlugZap className="h-3.5 w-3.5" />
                重试连接
              </button>
            </div>
          )}

          {loading && !snapshot && (
            <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-cyan-300" />
              正在启动并接入原生 Pi 会话...
            </div>
          )}

          {snapshot && snapshot.messages.length === 0 && !isStreaming && (
            <div className="rounded-2xl border border-dashed border-white/[0.1] bg-white/[0.015] p-6 text-center">
              <div className="text-xs font-medium text-zinc-300">
                已直连原生 Pi 会话 · 支持所有 Skill、模板、扩展指令、Bash 与流式控制
              </div>
              <div className="mt-1.5 text-[11px] text-zinc-500">
                在下方输入需求，或点击下方快捷指令填入输入框：
              </div>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {quickExamples.map((ex) => (
                  <button
                    key={ex.label}
                    type="button"
                    onClick={() => {
                      setInput(ex.fill);
                      setCaret(ex.fill.length);
                      textareaRef.current?.focus();
                    }}
                    className="rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 font-mono text-[11px] text-cyan-200 hover:border-cyan-400/40 hover:bg-cyan-500/12"
                  >
                    {ex.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 历史消息列表 */}
          {(snapshot?.messages ?? []).map((msg, idx) => {
            if (msg.role === 'toolResult') {
              // 已内联在 assistant toolCall 卡片中展示
              return null;
            }

            if (msg.role === 'user') {
              const rawText = extractTextContent(msg.content);
              const skillParsed = parseExpandedSkillMessage(rawText);
              return (
                <div key={`u-${idx}`} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-tr-sm border border-indigo-400/25 bg-gradient-to-br from-indigo-500/22 to-indigo-600/12 px-4 py-3 text-[13.5px] leading-relaxed text-zinc-100">
                    {skillParsed ? (
                      <div className="space-y-2">
                        <div className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-200">
                          <Zap className="h-3 w-3" />
                          /skill:{skillParsed.skillName}
                        </div>
                        {skillParsed.userRequest && (
                          <p className="whitespace-pre-wrap">{skillParsed.userRequest}</p>
                        )}
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap">{rawText}</p>
                    )}
                  </div>
                </div>
              );
            }

            if (msg.role === 'bashExecution') {
              return (
                <div
                  key={`b-${idx}`}
                  className="rounded-2xl border border-white/[0.09] bg-[#0b0e15] p-3.5 font-mono text-xs"
                >
                  <div className="mb-2 flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="text-cyan-300">$ {msg.command}</span>
                    <span>exit {msg.exitCode ?? 0}</span>
                  </div>
                  {msg.output && (
                    <pre className="ra-scroll max-h-64 overflow-auto whitespace-pre-wrap text-[11.5px] text-zinc-200">
                      {msg.output}
                    </pre>
                  )}
                </div>
              );
            }

            if (msg.role === 'compactionSummary' || msg.role === 'branchSummary') {
              return (
                <div
                  key={`c-${idx}`}
                  className="rounded-xl border border-indigo-400/20 bg-indigo-500/[0.06] px-3.5 py-2.5 text-xs text-indigo-100/90"
                >
                  <span className="mr-2 font-semibold text-indigo-300">
                    {msg.role === 'compactionSummary' ? '上下文压缩摘要' : '分支摘要'}
                  </span>
                  <span>{msg.summary || extractTextContent(msg.content)}</span>
                </div>
              );
            }

            if (msg.role === 'assistant') {
              const blocks = Array.isArray(msg.content)
                ? (msg.content as Array<Record<string, unknown>>)
                : [{ type: 'text', text: extractTextContent(msg.content) }];

              return (
                <div
                  key={`a-${idx}`}
                  className="space-y-3 rounded-2xl border border-white/[0.08] bg-[var(--surface-card)] p-4"
                >
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="inline-flex items-center gap-1.5 text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Pi 回复
                    </span>
                    {msg.stopReason && msg.stopReason !== 'stop' && (
                      <span className="font-mono text-amber-300">stopReason: {msg.stopReason}</span>
                    )}
                  </div>

                  {blocks.map((block, bIdx) => {
                    if (block.type === 'thinking' && typeof block.thinking === 'string') {
                      return <ThinkingBlock key={`th-${bIdx}`} text={block.thinking} />;
                    }
                    if (block.type === 'toolCall') {
                      const callId = typeof block.id === 'string' ? block.id : '';
                      const name = typeof block.name === 'string' ? block.name : 'tool';
                      return (
                        <ToolCallHistoryCard
                          key={`tc-${bIdx}`}
                          toolName={name}
                          args={block.arguments}
                          resultMsg={callId ? toolResultsByCallId.get(callId) : undefined}
                        />
                      );
                    }
                    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
                      return <MarkdownView key={`tx-${bIdx}`} content={block.text} />;
                    }
                    return null;
                  })}

                  {msg.errorMessage && (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-950/35 px-3 py-2 font-mono text-xs text-rose-200">
                      {msg.errorMessage}
                    </div>
                  )}
                </div>
              );
            }

            // custom / 其他扩展消息兜底
            const fallbackText = extractTextContent(msg.content);
            if (!fallbackText) return null;
            return (
              <div
                key={`x-${idx}`}
                className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 text-xs text-zinc-300"
              >
                <MarkdownView content={fallbackText} />
              </div>
            );
          })}

          {/* 实时流式响应区 */}
          {(isStreaming || streamText || streamThinking || streamTools.length > 0 || bashLiveOutput) && (
            <div className="space-y-3 rounded-2xl border border-cyan-400/35 bg-[var(--surface-card)] p-4">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 text-cyan-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Pi 正在处理...
                </span>
                {retryNotice && <span className="text-[11px] text-amber-300">{retryNotice}</span>}
              </div>

              {streamThinking && <ThinkingBlock text={streamThinking} />}

              {streamTools.length > 0 && (
                <div className="space-y-1.5">
                  {streamTools.map((tool) => (
                    <div
                      key={tool.id}
                      className="rounded-xl border border-white/[0.08] bg-black/25 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          {tool.status === 'running' ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-cyan-300" />
                          ) : (
                            <Wrench
                              className={`h-3 w-3 shrink-0 ${
                                tool.status === 'error' ? 'text-rose-300' : 'text-emerald-300'
                              }`}
                            />
                          )}
                          <span className="font-mono font-medium text-zinc-200">{tool.toolName}</span>
                          {tool.summary && (
                            <span className="truncate font-mono text-[11px] text-zinc-400">
                              {tool.summary}
                            </span>
                          )}
                        </div>
                        {tool.durationMs !== undefined && (
                          <span className="font-mono text-[10.5px] text-zinc-500">
                            {tool.durationMs}ms
                          </span>
                        )}
                      </div>
                      {(tool.partialText || tool.resultText) && (
                        <pre className="ra-scroll mt-1.5 max-h-32 overflow-auto rounded-lg bg-black/40 p-2 font-mono text-[11px] whitespace-pre-wrap text-zinc-300">
                          {tool.resultText || tool.partialText}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {bashLiveOutput && (
                <pre className="ra-scroll max-h-48 overflow-auto rounded-xl bg-black/50 p-3 font-mono text-[11.5px] whitespace-pre-wrap text-zinc-200">
                  {bashLiveOutput}
                </pre>
              )}

              {streamText ? (
                <MarkdownView content={streamText} streaming />
              ) : (
                <div className="flex items-center gap-2 py-1 text-xs text-zinc-400">
                  <span>等待输出</span>
                  <span className="ra-stream-caret" aria-hidden="true" />
                </div>
              )}
            </div>
          )}

          {/* Extension UI 交互弹窗列表 */}
          {(snapshot?.pendingUiRequests ?? []).map((req) => (
            <ExtensionUiCard
              key={req.id}
              request={req}
              onRespond={(resp) => {
                void window.routerDesktop.piRespondExtensionUi({
                  sessionId: session.id,
                  response: resp,
                });
              }}
            />
          ))}
        </div>
      </div>

      {/* 回到底部按钮 */}
      <AnimatePresence>
        {!pinnedBottom && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            onClick={() => {
              const el = scrollRef.current;
              if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
              setPinnedBottom(true);
            }}
            className="absolute right-6 bottom-36 z-20 inline-flex items-center gap-1.5 rounded-full border border-indigo-400/35 bg-[#121622]/95 px-3.5 py-1.5 text-xs font-medium text-indigo-200 shadow-lg backdrop-blur-md hover:bg-indigo-500/20"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            回到底部
          </motion.button>
        )}
      </AnimatePresence>

      {/* 底部 Pi 原生交互控制台 */}
      <div className="shrink-0 border-t border-white/[0.07] bg-black/35 px-5 py-3 backdrop-blur-xl">
        <div className="relative mx-auto max-w-4xl space-y-2">
          {/* aboveEditor 扩展 Widgets */}
          {widgetsAbove.map(([key, widget]) => (
            <div
              key={key}
              className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 font-mono text-[11px] text-zinc-300"
            >
              {widget.lines.map((l, i) => (
                <div key={i}>{l}</div>
              ))}
            </div>
          ))}

          {/* 待处理队列条 */}
          {((snapshot?.queuedSteering.length ?? 0) > 0 ||
            (snapshot?.queuedFollowUp.length ?? 0) > 0) && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-amber-500/[0.08] px-3 py-1.5 text-[11px] text-amber-200">
              <div className="truncate">
                排队中：Steer {snapshot?.queuedSteering.length ?? 0} 条 · Follow-up{' '}
                {snapshot?.queuedFollowUp.length ?? 0} 条
              </div>
              <button
                type="button"
                onClick={() => void window.routerDesktop.piClearQueue(session.id)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 hover:bg-amber-400/20"
              >
                <Trash2 className="h-3 w-3" />
                清空
              </button>
            </div>
          )}

          {/* `/` Pi 命令或 `@` 工作区文件自动补全弹出菜单 */}
          <AnimatePresence>
            {activePopupKind && (
              <motion.div
                role="listbox"
                aria-label={activePopupKind === 'slash' ? 'Pi 指令补全' : '工作区文件引用'}
                initial={{ opacity: 0, y: 6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.98 }}
                transition={{ duration: 0.12 }}
                className="ra-scroll absolute right-0 bottom-full left-0 z-30 mb-2 max-h-64 overflow-y-auto rounded-xl border border-white/[0.12] bg-[#131722]/98 p-1 shadow-2xl shadow-black/75 backdrop-blur-xl"
              >
                {activePopupKind === 'slash'
                  ? slashOptions.map((opt, idx) => {
                      const badge = COMMAND_SOURCE_STYLE[opt.commandInfo.source];
                      return (
                        <button
                          key={`${opt.commandInfo.source}-${opt.token}`}
                          type="button"
                          role="option"
                          aria-selected={idx === activeMenuIdx}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyCommandOption(opt);
                          }}
                          className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                            idx === activeMenuIdx
                              ? 'bg-indigo-500/20 text-white'
                              : 'text-zinc-300 hover:bg-white/[0.05]'
                          }`}
                        >
                          <div className="flex min-w-0 shrink-0 items-center gap-2">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}
                            >
                              {badge.text}
                            </span>
                            <span className="font-mono font-semibold text-cyan-300">{opt.label}</span>
                            {opt.commandInfo.argumentHint && (
                              <span className="font-mono text-[10.5px] text-zinc-500">
                                {opt.commandInfo.argumentHint}
                              </span>
                            )}
                          </div>
                          <span className="truncate text-[11px] text-zinc-400">{opt.detail}</span>
                        </button>
                      );
                    })
                  : (
                    <>
                      {fileLoading ? (
                        <div className="flex items-center gap-2 px-3 py-2 text-xs text-zinc-400">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
                          <span>正在扫描工作区文件...</span>
                        </div>
                      ) : fileError ? (
                        <div className="px-3 py-2 text-xs text-rose-300">
                          读取文件列表失败：{fileError}
                        </div>
                      ) : fileSuggestions.length === 0 ? (
                        <div className="px-3 py-2 text-[11px] text-zinc-400">
                          当前目录暂无匹配文件，可输入 <code className="font-mono text-cyan-300">@~/</code> 或{' '}
                          <code className="font-mono text-cyan-300">@/</code> 浏览任意路径，或选择本机文件：
                        </div>
                      ) : (
                        fileSuggestions.map((file, idx) => (
                          <button
                            key={file.path}
                            type="button"
                            role="option"
                            aria-selected={idx === activeMenuIdx}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              applyFileOption(file);
                            }}
                            className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-left text-xs transition-colors ${
                              idx === activeMenuIdx
                                ? 'bg-indigo-500/20 text-white'
                                : 'text-zinc-300 hover:bg-white/[0.05]'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              {file.isDirectory ? (
                                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                              ) : (
                                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
                              )}
                              <span className="truncate font-mono text-zinc-100">
                                {file.isDirectory && !file.path.endsWith('/') ? `${file.path}/` : file.path}
                              </span>
                            </div>
                            <span className="shrink-0 text-[10.5px] text-zinc-500">
                              {file.isDirectory ? '目录 · 继续选择' : '文件'}
                            </span>
                          </button>
                        ))
                      )}

                      <button
                        type="button"
                        role="option"
                        aria-selected={activeMenuIdx === fileSuggestions.length}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          void handleBrowseSystemFiles();
                        }}
                        className={`mt-0.5 flex w-full items-center justify-between gap-3 rounded-lg border-t border-white/[0.06] px-3 py-2 text-left text-xs transition-colors ${
                          activeMenuIdx === fileSuggestions.length
                            ? 'bg-indigo-500/20 text-white'
                            : 'text-cyan-200 hover:bg-white/[0.05]'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 font-medium">
                          <FolderOpen className="h-3.5 w-3.5 text-cyan-300" />
                          浏览本机文件 / 文件夹...
                        </span>
                        <span className="text-[10.5px] text-zinc-400">支持多选任意路径</span>
                      </button>
                    </>
                  )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* 主输入卡片 */}
          <div className="rounded-2xl border border-white/[0.1] bg-[#121621]/95 focus-within:border-cyan-400/45">
            <textarea
              ref={textareaRef}
              rows={2}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setCaret(e.target.selectionStart ?? e.target.value.length);
                setMenuIdx(0);
                setMenuDismissed(false);
              }}
              onSelect={(e) => {
                const pos = e.currentTarget.selectionStart ?? input.length;
                if (pos !== caret) {
                  setCaret(pos);
                  setMenuIdx(0);
                  setMenuDismissed(false);
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder="直接对当前 Pi 会话发送消息 · / 调用技能与指令 · @ 引用工作区文件 · ! 执行 Shell..."
              className="ra-scroll max-h-40 w-full resize-none bg-transparent px-4 pt-3 pb-2 text-[13.5px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] px-3 py-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
                {/* 模型选择下拉（向上展开） */}
                <div className="relative">
                  <button
                    type="button"
                    disabled={!snapshot?.connected}
                    onClick={() => setModelPickerOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2 py-1 font-mono text-[11px] text-zinc-200 hover:bg-white/[0.08] disabled:opacity-50"
                  >
                    <Cpu className="h-3 w-3 text-indigo-300" />
                    <span className="max-w-[165px] truncate">{currentModelLabel}</span>
                    <ChevronDown className="h-3 w-3 text-zinc-400" />
                  </button>

                  {modelPickerOpen && (
                    <div className="absolute bottom-full left-0 z-40 mb-2 w-72 rounded-xl border border-white/[0.12] bg-[#131722] p-2 shadow-2xl">
                      <input
                        autoFocus
                        value={modelSearch}
                        onChange={(e) => setModelSearch(e.target.value)}
                        placeholder="搜索 provider / model..."
                        className="mb-1.5 w-full rounded-lg border border-white/10 bg-black/50 px-2.5 py-1 text-xs text-zinc-100 focus:outline-none"
                      />
                      <div className="ra-scroll max-h-56 space-y-0.5 overflow-y-auto">
                        {filteredModels.length === 0 ? (
                          <div className="py-3 text-center text-[11px] text-zinc-500">无匹配模型</div>
                        ) : (
                          filteredModels.map((m) => {
                            const active =
                              snapshot?.state.model?.provider === m.provider &&
                              snapshot?.state.model?.id === m.id;
                            return (
                              <button
                                key={`${m.provider}/${m.id}`}
                                type="button"
                                onClick={() => void handleSelectModel(m)}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[11px] ${
                                  active
                                    ? 'bg-indigo-500/25 text-white'
                                    : 'text-zinc-300 hover:bg-white/[0.06]'
                                }`}
                              >
                                <span className="truncate font-mono">
                                  {m.provider}/{m.id}
                                </span>
                                {active && <Check className="h-3 w-3 shrink-0 text-cyan-300" />}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Thinking 深度选择 */}
                <select
                  aria-label="思考深度"
                  disabled={!snapshot?.connected}
                  value={snapshot?.state.thinkingLevel ?? 'medium'}
                  onChange={(e) => void handleChangeThinking(e.target.value)}
                  className="rounded-lg border border-white/[0.1] bg-white/[0.04] px-2 py-1 font-mono text-[11px] text-zinc-200 focus:outline-none disabled:opacity-50"
                >
                  {(snapshot?.availableThinkingLevels ?? ['off', 'low', 'medium', 'high']).map(
                    (lvl) => (
                      <option key={lvl} value={lvl} className="bg-[#131722]">
                        thinking: {lvl}
                      </option>
                    ),
                  )}
                </select>

                {/* Context 用量 + 一键压缩 */}
                <button
                  type="button"
                  disabled={!snapshot?.connected || isCompacting || isStreaming}
                  onClick={() => void handleCompact()}
                  title={
                    contextUsage
                      ? `上下文 ${formatCompactTokens(contextUsage.tokens)} / ${formatCompactTokens(contextUsage.contextWindow)} · 点击执行 /compact 压缩上下文`
                      : '点击执行 /compact 压缩上下文'
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2 py-1 text-[11px] text-zinc-200 hover:bg-white/[0.08] disabled:opacity-50"
                >
                  {isCompacting ? (
                    <Loader2 className="h-3 w-3 animate-spin text-cyan-300" />
                  ) : (
                    <Minimize2 className="h-3 w-3 text-cyan-300" />
                  )}
                  <span className="font-mono">
                    {formatContextPercent(contextUsage?.percent) ?? 'Compact'}
                  </span>
                </button>

                {isShellInput && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-cyan-200">
                    <Terminal className="h-3 w-3" />
                    {input.trimStart().startsWith('!!') ? 'Shell（不入上下文）' : 'Shell'}
                  </span>
                )}

                {Object.entries(snapshot?.statusEntries ?? {}).map(([k, v]) => (
                  <span
                    key={k}
                    className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300"
                  >
                    {k}: {v}
                  </span>
                ))}
              </div>

              <div className="flex items-center gap-2">
                {isStreaming && (
                  <>
                    <div className="inline-flex overflow-hidden rounded-lg border border-white/10 bg-black/40 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setSendBehavior('steer')}
                        className={`px-2 py-1 ${
                          sendBehavior === 'steer'
                            ? 'bg-indigo-500/30 text-indigo-100'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        Steer 插话
                      </button>
                      <button
                        type="button"
                        onClick={() => setSendBehavior('followUp')}
                        className={`px-2 py-1 ${
                          sendBehavior === 'followUp'
                            ? 'bg-indigo-500/30 text-indigo-100'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        Follow-up
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => void window.routerDesktop.piAbort(session.id)}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/30"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      停止
                    </button>
                  </>
                )}

                <button
                  type="button"
                  disabled={!input.trim() || sending}
                  onClick={() => void handleSend()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-md shadow-indigo-500/20 hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span>{isStreaming ? (sendBehavior === 'steer' ? 'Steer' : '追加') : '发送'}</span>
                  <CornerDownLeft className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between px-1 text-[10.5px] text-zinc-500">
            <span>
              <code className="font-mono text-zinc-400">/</code> 技能与指令 ·{' '}
              <code className="font-mono text-zinc-400">@</code> 文件引用 ·{' '}
              <code className="font-mono text-zinc-400">!</code> Shell ·{' '}
              <code className="font-mono text-zinc-400">Shift+Enter</code> 换行
            </span>
            {contextUsage && (
              <span className="font-mono">
                上下文 {formatCompactTokens(contextUsage.tokens)} / {formatCompactTokens(contextUsage.contextWindow)}
              </span>
            )}
          </div>

          {widgetsBelow.map(([key, widget]) => (
            <div
              key={key}
              className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 font-mono text-[11px] text-zinc-300"
            >
              {widget.lines.map((l, i) => (
                <div key={i}>{l}</div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
