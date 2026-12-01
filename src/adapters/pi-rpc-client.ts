import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import type { AppConfig } from '../config/config.js';
import { mergePiCommands, scanLocalPiCommands } from '../discovery/pi-command-scanner.js';
import { JsonlFramer } from './jsonl-framer.js';
import type { PiCommandInfo } from './pi-command-parser.js';

export type PiConfig = Omit<AppConfig['pi'], 'approveProjectResources' | 'rpcIdleTimeoutMs'> & {
  approveProjectResources?: boolean;
  rpcIdleTimeoutMs?: number;
};

export interface PiModelInfo {
  id: string;
  name?: string;
  api?: string;
  provider: string;
  baseUrl?: string;
  reasoning?: boolean;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  cost?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
}

export interface PiSessionState {
  model?: PiModelInfo;
  thinkingLevel: string;
  isStreaming: boolean;
  isCompacting: boolean;
  steeringMode?: 'all' | 'one-at-a-time';
  followUpMode?: 'all' | 'one-at-a-time';
  sessionFile?: string;
  sessionId: string;
  sessionName?: string;
  autoCompactionEnabled?: boolean;
  messageCount?: number;
  pendingMessageCount?: number;
}

export interface PiSessionStats {
  sessionFile?: string;
  sessionId: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  };
}

export interface PiAgentMessage {
  role: string;
  content?: unknown;
  timestamp?: number;
  stopReason?: string;
  errorMessage?: string;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  command?: string;
  output?: string;
  exitCode?: number;
  cancelled?: boolean;
  truncated?: boolean;
  summary?: string;
  [key: string]: unknown;
}

export interface PiCompactionResult {
  summary: string;
  firstKeptEntryId?: string;
  tokensBefore?: number;
  estimatedTokensAfter?: number;
}

export interface PiBashResult {
  output: string;
  exitCode: number;
  cancelled: boolean;
  truncated: boolean;
  fullOutputPath?: string;
  fullOutputError?: string;
}

export interface PiExtensionUiRequest {
  type: 'extension_ui_request';
  id: string;
  method:
    | 'select'
    | 'confirm'
    | 'input'
    | 'editor'
    | 'notify'
    | 'setStatus'
    | 'setWidget'
    | 'setTitle'
    | 'set_editor_text';
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeout?: number;
  notifyType?: 'info' | 'warning' | 'error';
  statusKey?: string;
  statusText?: string;
  widgetKey?: string;
  widgetLines?: string[];
  widgetPlacement?: 'aboveEditor' | 'belowEditor';
  text?: string;
}

export type PiExtensionUiResponse =
  | { type: 'extension_ui_response'; id: string; value: string }
  | { type: 'extension_ui_response'; id: string; confirmed: boolean }
  | { type: 'extension_ui_response'; id: string; cancelled: true };

export interface PiRpcEvent {
  type: string;
  [key: string]: unknown;
}

export interface PiRpcStartOptions {
  cwd: string;
  externalSessionId?: string;
  noSession?: boolean;
  title?: string;
}

export function buildPiRpcArgs(piConfig: PiConfig, opts: PiRpcStartOptions): string[] {
  const args: string[] = ['--mode', 'rpc'];

  if (opts.noSession) {
    args.push('--no-session');
  } else if (opts.externalSessionId) {
    args.push('--session-id', opts.externalSessionId);
  }

  if (opts.title) {
    args.push('--name', opts.title);
  }
  if (piConfig.approveProjectResources !== false) {
    args.push('--approve');
  }
  if (piConfig.sessionDir) {
    args.push('--session-dir', piConfig.sessionDir);
  }
  if (piConfig.provider) {
    args.push('--provider', piConfig.provider);
  }
  if (piConfig.model) {
    args.push('--model', piConfig.model);
  }
  if (piConfig.thinking) {
    args.push('--thinking', piConfig.thinking);
  }
  if (piConfig.extraArgs.length > 0) {
    args.push(...piConfig.extraArgs);
  }

  return args;
}

const DIALOG_UI_METHODS = new Set(['select', 'confirm', 'input', 'editor']);

interface PendingCommand {
  command: string;
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 封装与单个 `pi --mode rpc` 子进程的 JSONL 双向通信、事件广播与 Extension UI 协议。
 */
export class PiRpcClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly framer = new JsonlFramer();
  private readonly pending = new Map<string, PendingCommand>();
  private readonly listeners = new Set<(event: PiRpcEvent) => void>();
  private readonly pendingDialogRequests = new Map<string, PiExtensionUiRequest>();
  private reqSeq = 0;
  private closed = false;
  private closing = false;
  private stderrBuf = '';
  private uiHandlerActive = false;
  private closePromise: Promise<void> | null = null;

  constructor(
    private readonly piConfig: PiConfig,
    readonly options: PiRpcStartOptions,
  ) {
    const args = buildPiRpcArgs(piConfig, options);
    this.child = spawn(piConfig.binary, args, {
      cwd: options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.child.stdout.on('data', (chunk: Buffer) => {
      this.handleStdoutLines(this.framer.push(chunk));
    });

    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderrBuf += chunk.toString('utf-8');
      if (this.stderrBuf.length > 16_000) {
        this.stderrBuf = this.stderrBuf.slice(-16_000);
      }
    });

    this.child.on('error', (err) => {
      this.handleExit(-1, new Error(`启动 pi RPC 失败 (${piConfig.binary}): ${err.message}`));
    });

    this.child.on('close', (code) => {
      this.handleStdoutLines(this.framer.flush());
      this.handleExit(code ?? 0);
    });
  }

  get isAlive(): boolean {
    return !this.closed && !this.closing;
  }

  get stderr(): string {
    return this.stderrBuf.trim();
  }

  setUiHandlerActive(active: boolean): void {
    this.uiHandlerActive = active;
    // 若 UI 断开，自动取消所有挂起的 dialog 请求，避免后台会话无限等待
    if (!active && this.pendingDialogRequests.size > 0) {
      for (const reqId of Array.from(this.pendingDialogRequests.keys())) {
        this.respondExtensionUi({ type: 'extension_ui_response', id: reqId, cancelled: true });
      }
    }
  }

  getPendingDialogRequests(): PiExtensionUiRequest[] {
    return Array.from(this.pendingDialogRequests.values());
  }

  subscribe(listener: (event: PiRpcEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  respondExtensionUi(response: PiExtensionUiResponse): void {
    this.pendingDialogRequests.delete(response.id);
    if (!this.isAlive || !this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(response)}\n`);
  }

  async sendCommand<T = unknown>(
    payload: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<T> {
    if (!this.isAlive) {
      throw new Error(`pi RPC 连接已关闭${this.stderr ? `: ${this.stderr}` : ''}`);
    }

    const id = `rpc-${++this.reqSeq}`;
    const commandName = String(payload.type ?? 'unknown');
    const line = `${JSON.stringify({ ...payload, id })}\n`;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`pi RPC 指令超时 (${commandName}, ${timeoutMs}ms)`));
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(id, {
        command: commandName,
        resolve: resolve as (data: unknown) => void,
        reject,
        timer,
      });

      try {
        this.child.stdin.write(line);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async getState(): Promise<PiSessionState> {
    return this.sendCommand<PiSessionState>({ type: 'get_state' });
  }

  async getMessages(): Promise<PiAgentMessage[]> {
    const data = await this.sendCommand<{ messages?: PiAgentMessage[] }>({ type: 'get_messages' });
    return Array.isArray(data?.messages) ? data.messages : [];
  }

  async getCommands(): Promise<PiCommandInfo[]> {
    const data = await this.sendCommand<{
      commands?: Array<{
        name: string;
        description?: string;
        source: 'extension' | 'prompt' | 'skill';
        sourceInfo?: { scope?: 'user' | 'project' | 'temporary'; path?: string };
      }>;
    }>({ type: 'get_commands' });

    const list = Array.isArray(data?.commands) ? data.commands : [];
    return list.map((item) => ({
      name: item.name,
      command: `/${item.name}`,
      description: item.description?.trim() || item.name,
      source: item.source,
      ...(item.sourceInfo?.scope ? { scope: item.sourceInfo.scope } : {}),
      ...(item.sourceInfo?.path ? { path: item.sourceInfo.path } : {}),
    }));
  }

  async getAvailableModels(): Promise<PiModelInfo[]> {
    const data = await this.sendCommand<{ models?: PiModelInfo[] }>({
      type: 'get_available_models',
    });
    return Array.isArray(data?.models) ? data.models : [];
  }

  async getAvailableThinkingLevels(): Promise<string[]> {
    const data = await this.sendCommand<{ levels?: string[] }>({
      type: 'get_available_thinking_levels',
    });
    return Array.isArray(data?.levels) ? data.levels : ['off'];
  }

  async getSessionStats(): Promise<PiSessionStats> {
    return this.sendCommand<PiSessionStats>({ type: 'get_session_stats' });
  }

  async prompt(
    message: string,
    opts?: { streamingBehavior?: 'steer' | 'followUp' },
  ): Promise<{ disposition?: 'started' | 'queued' | 'handled' }> {
    return this.sendCommand({
      type: 'prompt',
      message,
      ...(opts?.streamingBehavior ? { streamingBehavior: opts.streamingBehavior } : {}),
    });
  }

  async steer(message: string): Promise<{ disposition?: string }> {
    return this.sendCommand({ type: 'steer', message });
  }

  async followUp(message: string): Promise<{ disposition?: string }> {
    return this.sendCommand({ type: 'follow_up', message });
  }

  async abort(): Promise<void> {
    await this.sendCommand({ type: 'abort' }, 15_000);
  }

  async clearQueue(): Promise<{ steering: string[]; followUp: string[] }> {
    const data = await this.sendCommand<{ steering?: string[]; followUp?: string[] }>({
      type: 'clear_queue',
    });
    return {
      steering: Array.isArray(data?.steering) ? data.steering : [],
      followUp: Array.isArray(data?.followUp) ? data.followUp : [],
    };
  }

  async setModel(provider: string, modelId: string): Promise<PiModelInfo> {
    return this.sendCommand<PiModelInfo>({
      type: 'set_model',
      provider,
      modelId,
    });
  }

  async setThinkingLevel(level: string): Promise<void> {
    await this.sendCommand({ type: 'set_thinking_level', level });
  }

  async compact(customInstructions?: string): Promise<PiCompactionResult> {
    return this.sendCommand<PiCompactionResult>(
      {
        type: 'compact',
        ...(customInstructions ? { customInstructions } : {}),
      },
      120_000,
    );
  }

  async bash(command: string, excludeFromContext = false): Promise<PiBashResult> {
    return this.sendCommand<PiBashResult>(
      {
        type: 'bash',
        command,
        ...(excludeFromContext ? { excludeFromContext: true } : {}),
      },
      120_000,
    );
  }

  async abortBash(): Promise<void> {
    await this.sendCommand({ type: 'abort_bash' }, 10_000);
  }

  async setSessionName(name: string): Promise<void> {
    await this.sendCommand({ type: 'set_session_name', name });
  }

  async clone(): Promise<{ cancelled: boolean }> {
    const data = await this.sendCommand<{ cancelled?: boolean }>({ type: 'clone' });
    return { cancelled: Boolean(data?.cancelled) };
  }

  async exportHtml(outputPath?: string): Promise<{ path: string }> {
    return this.sendCommand<{ path: string }>({
      type: 'export_html',
      ...(outputPath ? { outputPath } : {}),
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    if (this.closePromise) return this.closePromise;

    this.closing = true;
    this.closePromise = new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(termTimer);
        clearTimeout(killTimer);
        resolve();
      };

      this.child.once('close', finish);

      try {
        if (this.child.stdin.writable) {
          this.child.stdin.end();
        }
      } catch {
        // 忽略关闭写入异常
      }

      const termTimer = setTimeout(() => {
        if (!this.closed) {
          try {
            this.child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      }, 1_500);
      termTimer.unref?.();

      const killTimer = setTimeout(() => {
        if (!this.closed) {
          try {
            this.child.kill('SIGKILL');
          } catch {
            // ignore
          }
          finish();
        }
      }, 3_000);
      killTimer.unref?.();
    });

    return this.closePromise;
  }

  private handleStdoutLines(lines: string[]): void {
    for (const line of lines) {
      let record: PiRpcEvent;
      try {
        record = JSON.parse(line) as PiRpcEvent;
      } catch {
        continue;
      }

      if (record.type === 'response') {
        const id = typeof record.id === 'string' ? record.id : '';
        const pending = id ? this.pending.get(id) : undefined;
        if (pending) {
          this.pending.delete(id);
          clearTimeout(pending.timer);
          if (record.success) {
            pending.resolve(record.data);
          } else {
            const msg =
              typeof record.error === 'string' && record.error
                ? record.error
                : `pi RPC 命令失败 (${pending.command})`;
            pending.reject(new Error(msg));
          }
        }
        continue;
      }

      if (record.type === 'extension_ui_request') {
        const uiReq = record as unknown as PiExtensionUiRequest;
        if (DIALOG_UI_METHODS.has(uiReq.method)) {
          if (!this.uiHandlerActive) {
            // 后台无前端确认弹窗接管时立即取消，防止 extension 死等超时
            this.respondExtensionUi({
              type: 'extension_ui_response',
              id: uiReq.id,
              cancelled: true,
            });
            continue;
          }
          this.pendingDialogRequests.set(uiReq.id, uiReq);
        }
      }

      for (const listener of this.listeners) {
        try {
          listener(record);
        } catch {
          // 单个订阅者异常不影响其他监听者
        }
      }
    }
  }

  private handleExit(code: number, fatalErr?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.closing = false;

    const errMsg =
      fatalErr?.message ||
      `pi RPC 进程已退出 (code=${code})${this.stderr ? `: ${this.stderr}` : ''}`;

    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(errMsg));
      this.pending.delete(id);
    }
    this.pendingDialogRequests.clear();

    for (const listener of this.listeners) {
      try {
        listener({
          type: 'rpc_closed',
          code,
          stderr: this.stderr,
          error: fatalErr?.message,
        });
      } catch {
        // ignore
      }
    }
  }
}

interface PoolEntry {
  key: string;
  cwd: string;
  client: PiRpcClient;
  pins: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

interface CachedCommandsEntry {
  commands: PiCommandInfo[];
  fetchedAt: number;
}

/**
 * 管理按 externalSessionId 复用的 Pi RPC 子进程池、UI pin 生命周期与命令缓存。
 */
export class PiRpcPool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly commandsCache = new Map<string, CachedCommandsEntry>();

  constructor(private readonly piConfig: PiConfig) {}

  acquire(opts: { cwd: string; externalSessionId: string; title?: string }): PiRpcClient {
    const existing = this.entries.get(opts.externalSessionId);
    if (existing && existing.client.isAlive && existing.cwd === opts.cwd) {
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer);
        existing.idleTimer = null;
      }
      return existing.client;
    }

    if (existing) {
      if (existing.idleTimer) clearTimeout(existing.idleTimer);
      void existing.client.close();
      this.entries.delete(opts.externalSessionId);
    }

    const client = new PiRpcClient(this.piConfig, {
      cwd: opts.cwd,
      externalSessionId: opts.externalSessionId,
      title: opts.title,
    });

    const entry: PoolEntry = {
      key: opts.externalSessionId,
      cwd: opts.cwd,
      client,
      pins: 0,
      idleTimer: null,
    };
    this.entries.set(opts.externalSessionId, entry);

    client.subscribe((event) => {
      if (event.type === 'rpc_closed') {
        const cur = this.entries.get(opts.externalSessionId);
        if (cur?.client === client) {
          if (cur.idleTimer) clearTimeout(cur.idleTimer);
          this.entries.delete(opts.externalSessionId);
        }
      }
    });

    return client;
  }

  getIfAlive(externalSessionId: string): PiRpcClient | null {
    const entry = this.entries.get(externalSessionId);
    if (entry && entry.client.isAlive) {
      return entry.client;
    }
    return null;
  }

  pin(externalSessionId: string): void {
    const entry = this.entries.get(externalSessionId);
    if (!entry) return;
    entry.pins += 1;
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  unpin(externalSessionId: string): void {
    const entry = this.entries.get(externalSessionId);
    if (!entry) return;
    entry.pins = Math.max(0, entry.pins - 1);
    if (entry.pins === 0) {
      this.scheduleIdleClose(externalSessionId);
    }
  }

  scheduleIdleClose(externalSessionId: string): void {
    const entry = this.entries.get(externalSessionId);
    if (!entry || entry.pins > 0) return;
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }

    const timeoutMs = this.piConfig.rpcIdleTimeoutMs ?? 180_000;
    if (timeoutMs === 0) {
      this.entries.delete(externalSessionId);
      void entry.client.close();
      return;
    }

    const timer = setTimeout(() => {
      const latest = this.entries.get(externalSessionId);
      if (latest && latest.client === entry.client && latest.pins === 0) {
        this.entries.delete(externalSessionId);
        void latest.client.close();
      }
    }, timeoutMs);
    timer.unref?.();
    entry.idleTimer = timer;
  }

  async release(externalSessionId: string): Promise<void> {
    const entry = this.entries.get(externalSessionId);
    if (!entry) return;
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    this.entries.delete(externalSessionId);
    await entry.client.close();
  }

  async disposeAll(): Promise<void> {
    const closing: Promise<void>[] = [];
    for (const [key, entry] of this.entries.entries()) {
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      closing.push(entry.client.close());
      this.entries.delete(key);
    }
    await Promise.allSettled(closing);
  }

  /**
   * 探测指定工作区可用 Pi 命令（合并本地毫秒扫描 + 缓存的 RPC get_commands）。
   */
  async probeCommands(
    cwd?: string,
    options?: { forceRefresh?: boolean; includeBuiltins?: boolean },
  ): Promise<PiCommandInfo[]> {
    const includeBuiltins = options?.includeBuiltins ?? true;
    const local = scanLocalPiCommands(cwd, { includeBuiltins: false });
    if (!cwd) {
      return mergePiCommands(local, [], includeBuiltins);
    }

    const cached = this.commandsCache.get(cwd);
    const cacheValid = cached && !options?.forceRefresh && Date.now() - cached.fetchedAt < 60_000;
    if (cacheValid) {
      return mergePiCommands(cached.commands, local, includeBuiltins);
    }

    // 优先复用已有存活在同 cwd 的 RPC 会话实例
    const aliveInCwd = Array.from(this.entries.values()).find(
      (e) => e.cwd === cwd && e.client.isAlive,
    )?.client;

    if (aliveInCwd) {
      try {
        const rpcCmds = await aliveInCwd.getCommands();
        this.commandsCache.set(cwd, { commands: rpcCmds, fetchedAt: Date.now() });
        return mergePiCommands(rpcCmds, local, includeBuiltins);
      } catch {
        return mergePiCommands(local, [], includeBuiltins);
      }
    }

    // 启动短命 --no-session RPC 进程拉取权威 get_commands（含扩展命令与 package 资源）
    const tempClient = new PiRpcClient(this.piConfig, { cwd, noSession: true });
    try {
      const rpcCmds = await tempClient.getCommands();
      this.commandsCache.set(cwd, { commands: rpcCmds, fetchedAt: Date.now() });
      return mergePiCommands(rpcCmds, local, includeBuiltins);
    } catch {
      return mergePiCommands(local, [], includeBuiltins);
    } finally {
      await tempClient.close();
    }
  }
}
