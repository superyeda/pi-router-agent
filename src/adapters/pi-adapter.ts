import { execFileSync, spawn } from 'node:child_process';
import type { AppConfig } from '../config/config.js';
import { JsonlFramer } from './jsonl-framer.js';
import type {
  AgentAdapter,
  AgentAttachSpec,
  AgentRunRequest,
  AgentRunResult,
  AgentStreamCallbacks,
} from './types.js';

type PiConfig = AppConfig['pi'];

interface PiEventBase {
  type?: string;
  [key: string]: unknown;
}

export function buildPiRunArgs(piConfig: PiConfig, req: AgentRunRequest): string[] {
  const args: string[] = ['--mode', 'json', '--session-id', req.externalSessionId];

  if (req.title) {
    args.push('--name', req.title);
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

  constructor(private readonly piConfig: PiConfig) {}

  buildAttachSpec(cwd: string, externalSessionId: string): AgentAttachSpec {
    return {
      binary: this.piConfig.binary,
      args: buildPiAttachArgs(this.piConfig, externalSessionId),
      cwd,
    };
  }

  async run(
    request: AgentRunRequest,
    callbacks?: AgentStreamCallbacks,
  ): Promise<AgentRunResult> {
    const args = buildPiRunArgs(this.piConfig, request);
    const framer = new JsonlFramer();
    const acc = new PiStreamAccumulator(request.externalSessionId);

    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(this.piConfig.binary, args, {
        cwd: request.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stderr = '';

      const handleLines = (lines: string[]) => {
        for (const line of lines) {
          try {
            const event = JSON.parse(line) as PiEventBase;
            acc.consumeEvent(event, callbacks);
          } catch {
            // 忽略非 JSON 噪声行，避免单行格式异常打断流消费
          }
        }
      };

      child.stdout.on('data', (chunk: Buffer) => {
        handleLines(framer.push(chunk));
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8');
      });

      child.on('error', (err) => {
        reject(new Error(`启动 pi CLI 失败 (${this.piConfig.binary}): ${err.message}`));
      });

      child.on('close', (code) => {
        handleLines(framer.flush());
        if (code !== 0) {
          reject(
            new Error(
              `pi 执行失败 (exit ${code ?? -1}): ${stderr.trim() || acc.errorMessage || '未知错误'}`,
            ),
          );
          return;
        }
        resolve(code ?? 0);
      });
    });

    const result = acc.toResult();

    // 遵循 pi docs/cli-integration.md：JSON 模式下助手报错或中止可能仍返回 exit 0，需显式检查事件状态
    if (exitCode !== 0 || result.stopReason === 'error' || result.aborted) {
      throw new Error(
        `pi 会话未正常完成 (stopReason=${result.stopReason}, aborted=${result.aborted}): ${acc.errorMessage || '请检查 pi 模型配置或网络状态'}`,
      );
    }

    return result;
  }

  async attach(cwd: string, externalSessionId: string): Promise<number> {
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
