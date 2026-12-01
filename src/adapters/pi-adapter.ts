import { execFileSync, spawn } from 'node:child_process';
import type { AppConfig } from '../config/config.js';
import {
  type PiCommandInfo,
  parsePiSlashCommand,
} from './pi-command-parser.js';
import { PiRpcPool } from './pi-rpc-client.js';
import type {
  AgentAdapter,
  AgentAttachSpec,
  AgentRunRequest,
  AgentRunResult,
  AgentStreamCallbacks,
} from './types.js';

type PiConfig = Omit<AppConfig['pi'], 'approveProjectResources' | 'rpcIdleTimeoutMs'> & {
  approveProjectResources?: boolean;
  rpcIdleTimeoutMs?: number;
};

interface PiEventBase {
  type?: string;
  [key: string]: unknown;
}

export function buildPiRunArgs(piConfig: PiConfig, req: AgentRunRequest): string[] {
  const args: string[] = ['--mode', 'json', '--session-id', req.externalSessionId];

  if (req.title) {
    args.push('--name', req.title);
  }
  if (piConfig.approveProjectResources === true) {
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

  // 使用 "--" 终止选项解析，防止用户 prompt 中以 "-" 开头触发 flag 注入
  args.push('--', req.prompt);
  return args;
}

export function buildPiAttachArgs(piConfig: PiConfig, externalSessionId: string): string[] {
  const args: string[] = ['--session-id', externalSessionId];
  if (piConfig.approveProjectResources === true) {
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
  return args;
}

function extractTextFromMessageContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (block && typeof block === 'object' && 'type' in block && block.type === 'text') {
        const text = (block as { text?: unknown }).text;
        return typeof text === 'string' ? text : '';
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function extractToolFilePath(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null;
  const obj = args as Record<string, unknown>;
  for (const key of ['path', 'file_path', 'filePath', 'target']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) {
      return obj[key].trim();
    }
  }
  return null;
}

function summarizeToolArgs(toolName: string, args: unknown): string {
  const filePath = extractToolFilePath(args);
  if (filePath) return filePath;
  if (args && typeof args === 'object' && 'command' in args) {
    const cmd = String((args as { command?: unknown }).command ?? '').trim();
    return cmd.length > 60 ? `${cmd.slice(0, 60)}…` : cmd;
  }
  return toolName;
}

export class PiStreamAccumulator {
  sessionId: string;
  private streamedText = '';
  private authoritativeReply = '';
  private readonly files = new Set<string>();
  stopReason = 'stop';
  errorMessage = '';
  settled = false;
  aborted = false;

  constructor(initialSessionId: string) {
    this.sessionId = initialSessionId;
  }

  consumeEvent(event: PiEventBase, callbacks?: AgentStreamCallbacks): void {
    switch (event.type) {
      case 'session': {
        if (typeof event.id === 'string' && event.id) {
          this.sessionId = event.id;
          callbacks?.onSessionHeader?.(event.id);
        }
        break;
      }

      case 'message_update': {
        const sub = event.assistantMessageEvent as
          | { type?: string; delta?: unknown; error?: { errorMessage?: string } }
          | undefined;
        if (sub?.type === 'text_delta' && typeof sub.delta === 'string') {
          this.streamedText += sub.delta;
          callbacks?.onTextDelta?.(sub.delta);
        } else if (sub?.type === 'error' && sub.error?.errorMessage) {
          this.stopReason = 'error';
          this.errorMessage = sub.error.errorMessage;
        }
        break;
      }

      case 'message_end': {
        const msg = event.message as
          | {
              role?: string;
              content?: unknown;
              stopReason?: string;
              errorMessage?: string;
            }
          | undefined;
        if (msg?.role === 'assistant') {
          const text = extractTextFromMessageContent(msg.content);
          if (text) this.authoritativeReply = text;
          if (typeof msg.stopReason === 'string') this.stopReason = msg.stopReason;
          if (typeof msg.errorMessage === 'string' && msg.errorMessage) {
            this.errorMessage = msg.errorMessage;
          }
        }
        break;
      }

      case 'tool_execution_start': {
        const toolName = typeof event.toolName === 'string' ? event.toolName : 'tool';
        const filePath = extractToolFilePath(event.args);
        if (filePath) this.files.add(filePath);
        callbacks?.onToolStart?.(toolName, summarizeToolArgs(toolName, event.args));
        break;
      }

      case 'tool_execution_end': {
        const toolName = typeof event.toolName === 'string' ? event.toolName : 'tool';
        const isError = Boolean(event.isError);
        const durationMs = typeof event.durationMs === 'number' ? event.durationMs : undefined;
        callbacks?.onToolEnd?.(toolName, isError, durationMs);
        break;
      }

      case 'agent_settled': {
        this.settled = true;
        this.aborted = Boolean(event.aborted);
        break;
      }

      default:
        break;
    }
  }

  toResult(): AgentRunResult {
    return {
      externalSessionId: this.sessionId,
      assistantReply: this.authoritativeReply || this.streamedText,
      observedFiles: Array.from(this.files),
      aborted: this.aborted,
      stopReason: this.stopReason,
    };
  }
}

export class PiAdapter implements AgentAdapter {
  readonly name = 'pi' as const;
  readonly displayName = 'Pi CLI';
  readonly rpcPool: PiRpcPool;

  constructor(private readonly piConfig: PiConfig) {
    this.rpcPool = new PiRpcPool(piConfig);
  }

  buildAttachSpec(cwd: string, externalSessionId: string): AgentAttachSpec {
    return {
      binary: this.piConfig.binary,
      args: buildPiAttachArgs(this.piConfig, externalSessionId),
      cwd,
    };
  }

  async getCommands(cwd?: string, forceRefresh = false): Promise<PiCommandInfo[]> {
    return this.rpcPool.probeCommands(cwd, { forceRefresh, includeBuiltins: true });
  }

  async releaseSession(externalSessionId: string): Promise<void> {
    await this.rpcPool.release(externalSessionId);
  }

  async dispose(): Promise<void> {
    await this.rpcPool.disposeAll();
  }

  async run(
    request: AgentRunRequest,
    callbacks?: AgentStreamCallbacks,
  ): Promise<AgentRunResult> {
    const parsed = parsePiSlashCommand(request.prompt);

    if (parsed.kind === 'tui_only') {
      callbacks?.onTextDelta?.(parsed.hint);
      return {
        externalSessionId: request.externalSessionId,
        assistantReply: parsed.hint,
        observedFiles: [],
        aborted: false,
        stopReason: 'stop',
      };
    }

    const client = this.rpcPool.acquire({
      cwd: request.cwd,
      externalSessionId: request.externalSessionId,
      title: request.title,
    });

    try {
      if (parsed.kind !== 'prompt') {
        const reply = await this.executeControlCommand(client, parsed);
        callbacks?.onTextDelta?.(reply);
        return {
          externalSessionId: request.externalSessionId,
          assistantReply: reply,
          observedFiles: [],
          aborted: false,
          stopReason: 'stop',
        };
      }

      const acc = new PiStreamAccumulator(request.externalSessionId);
      let unsubscribe: () => void = () => {};

      const settledPromise = new Promise<void>((resolve, reject) => {
        unsubscribe = client.subscribe((event) => {
          acc.consumeEvent(event, callbacks);
          if (event.type === 'agent_settled') {
            resolve();
          } else if (event.type === 'rpc_closed') {
            if (acc.settled) {
              resolve();
            } else {
              const reason =
                typeof event.error === 'string' && event.error
                  ? event.error
                  : `pi RPC 连接意外关闭 (code=${String(event.code ?? -1)})`;
              reject(new Error(reason));
            }
          }
        });
      });

      try {
        const resp = await client.prompt(parsed.message);
        if (resp?.disposition === 'handled') {
          unsubscribe();
          const handledMsg = `已执行 Pi 指令：${parsed.message}`;
          callbacks?.onTextDelta?.(handledMsg);
          return {
            externalSessionId: request.externalSessionId,
            assistantReply: handledMsg,
            observedFiles: [],
            aborted: false,
            stopReason: 'stop',
          };
        }

        await settledPromise;
      } finally {
        unsubscribe();
      }

      // 尽量从 RPC state 校准真实 sessionId
      try {
        const state = await client.getState();
        if (state?.sessionId) {
          acc.sessionId = state.sessionId;
          callbacks?.onSessionHeader?.(state.sessionId);
        }
      } catch {
        // 状态读取失败不影响主结果返回
      }

      const result = acc.toResult();
      if (result.stopReason === 'error' || result.aborted) {
        throw new Error(
          `pi 会话未正常完成 (stopReason=${result.stopReason}, aborted=${result.aborted}): ${acc.errorMessage || '请检查 pi 模型配置或网络状态'}`,
        );
      }

      return result;
    } finally {
      this.rpcPool.scheduleIdleClose(request.externalSessionId);
    }
  }

  private async executeControlCommand(
    client: ReturnType<PiRpcPool['acquire']>,
    parsed: Exclude<ReturnType<typeof parsePiSlashCommand>, { kind: 'prompt' | 'tui_only' }>,
  ): Promise<string> {
    switch (parsed.kind) {
      case 'compact': {
        const res = await client.compact(parsed.customInstructions);
        const tokenNote =
          res.tokensBefore !== undefined && res.estimatedTokensAfter !== undefined
            ? `（上下文由 ${res.tokensBefore} 压缩至约 ${res.estimatedTokensAfter} tokens）`
            : '';
        return `上下文压缩完成${tokenNote}：\n${res.summary || '（已完成压缩）'}`;
      }

      case 'set_model': {
        let provider = parsed.provider;
        let modelId = parsed.modelId;
        if (!provider) {
          const models = await client.getAvailableModels();
          const matched = models.find(
            (m) => m.id.toLowerCase() === modelId.toLowerCase() || `${m.provider}/${m.id}`.toLowerCase() === modelId.toLowerCase(),
          );
          if (!matched) {
            throw new Error(`未找到模型 "${modelId}"，请使用 provider/modelId 格式指定`);
          }
          provider = matched.provider;
          modelId = matched.id;
        }
        const model = await client.setModel(provider, modelId);
        return `已切换 Pi 模型为 ${model.provider}/${model.id}`;
      }

      case 'set_thinking_level': {
        await client.setThinkingLevel(parsed.level);
        return `已将 Pi 思考深度设置为 ${parsed.level}`;
      }

      case 'set_session_name': {
        await client.setSessionName(parsed.name);
        return `已将 Pi 会话名称更新为：${parsed.name}`;
      }

      case 'clone': {
        const res = await client.clone();
        return res.cancelled ? '克隆会话操作已被扩展取消。' : '已从当前位置克隆出新会话分支。';
      }

      case 'export_html': {
        const res = await client.exportHtml(parsed.outputPath);
        return `已将会话导出为 HTML：${res.path}`;
      }

      case 'get_session_stats': {
        const stats = await client.getSessionStats();
        const usageLine = stats.contextUsage
          ? `上下文占用：${stats.contextUsage.tokens ?? 0} / ${stats.contextUsage.contextWindow} (${stats.contextUsage.percent ?? 0}%)`
          : '';
        return [
          `会话统计 (${stats.sessionId})：`,
          `- 消息数：用户 ${stats.userMessages} 条，助手 ${stats.assistantMessages} 条，工具调用 ${stats.toolCalls} 次`,
          `- Tokens：total ${stats.tokens.total}（in ${stats.tokens.input} / out ${stats.tokens.output} / cacheRead ${stats.tokens.cacheRead}）`,
          `- 估算费用：$${stats.cost.toFixed(4)}`,
          usageLine ? `- ${usageLine}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      }

      case 'bash': {
        const res = await client.bash(parsed.command, parsed.excludeFromContext);
        const body = res.output?.trim() ? `\`\`\`\n${res.output.trim()}\n\`\`\`` : '（无输出）';
        return `$ ${parsed.command} (exit=${res.exitCode}${parsed.excludeFromContext ? ', 不注入上下文' : ''})\n${body}`;
      }

      case 'abort': {
        await client.abort();
        return '已发送中止信号给当前 Pi 会话。';
      }

      case 'clear_queue': {
        const cleared = await client.clearQueue();
        return `已清空排队消息（steer ${cleared.steering.length} 条，follow-up ${cleared.followUp.length} 条）。`;
      }
    }
  }

  async attach(cwd: string, externalSessionId: string): Promise<number> {
    await this.rpcPool.release(externalSessionId);
    const args = buildPiAttachArgs(this.piConfig, externalSessionId);
    return new Promise<number>((resolve, reject) => {
      const child = spawn(this.piConfig.binary, args, {
        cwd,
        stdio: 'inherit',
      });
      child.on('error', (err) => {
        reject(new Error(`无法启动 pi 交互界面: ${err.message}`));
      });
      child.on('close', (code) => resolve(code ?? 0));
    });
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    try {
      const version = execFileSync(this.piConfig.binary, ['--version'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
      }).trim();
      return { ok: true, detail: `pi ${version}` };
    } catch (err) {
      return {
        ok: false,
        detail: `无法执行 ${this.piConfig.binary}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
