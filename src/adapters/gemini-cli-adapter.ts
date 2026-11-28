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

type GeminiCliConfig = AppConfig['agent']['geminiCli'];

interface GeminiEventBase {
  type?: string;
  session_id?: string;
  role?: string;
  content?: unknown;
  delta?: boolean;
  tool_name?: string;
  name?: string;
  tool_id?: string;
  parameters?: unknown;
  args?: unknown;
  status?: string;
  response?: unknown;
  error?: unknown;
  message?: string;
}

export function buildGeminiRunArgs(cfg: GeminiCliConfig, req: AgentRunRequest): string[] {
  const args: string[] = ['-o', 'stream-json', '--approval-mode', cfg.approvalMode];

  if (cfg.model) {
    args.push('-m', cfg.model);
  }
  if (req.isNewSession === false && req.externalSessionId) {
    args.push('--resume', req.externalSessionId);
  }
  if (cfg.extraArgs.length > 0) {
    args.push(...cfg.extraArgs);
  }

  args.push('-p', req.prompt);
  return args;
}

export function buildGeminiAttachArgs(cfg: GeminiCliConfig, externalSessionId: string): string[] {
  const args: string[] = ['--resume', externalSessionId];
  if (cfg.model) {
    args.push('-m', cfg.model);
  }
  return args;
}

function extractFilePath(params: unknown): string | null {
  if (!params || typeof params !== 'object') return null;
  const obj = params as Record<string, unknown>;
  for (const key of ['file_path', 'path', 'filePath', 'target']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) {
      return obj[key].trim();
    }
  }
  return null;
}

function summarizeGeminiTool(name: string, params: unknown): string {
  const filePath = extractFilePath(params);
  if (filePath) return filePath;
  if (params && typeof params === 'object' && 'command' in params) {
    const cmd = String((params as { command?: unknown }).command ?? '').trim();
    return cmd.length > 60 ? `${cmd.slice(0, 60)}…` : cmd;
  }
  return name;
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && 'text' in part) {
        const text = (part as { text?: unknown }).text;
        return typeof text === 'string' ? text : '';
      }
      return '';
    })
    .join('');
}

export class GeminiStreamAccumulator {
  sessionId: string;
  private streamedText = '';
  private authoritativeReply = '';
  private readonly files = new Set<string>();
  private readonly startedTools = new Map<string, { name: string; startedAt: number }>();
  stopReason = 'stop';
  errorMessage = '';

  constructor(initialSessionId: string) {
    this.sessionId = initialSessionId;
  }

  consumeEvent(event: GeminiEventBase, callbacks?: AgentStreamCallbacks): void {
    switch (event.type) {
      case 'init': {
        if (typeof event.session_id === 'string' && event.session_id) {
          this.sessionId = event.session_id;
          callbacks?.onSessionHeader?.(event.session_id);
        }
        break;
      }

      case 'message': {
        if (event.role !== 'assistant') break;
        const text = extractMessageText(event.content);
        if (!text) break;
        if (event.delta) {
          this.streamedText += text;
          callbacks?.onTextDelta?.(text);
        } else {
          this.authoritativeReply = text;
          if (!this.streamedText) {
            this.streamedText = text;
            callbacks?.onTextDelta?.(text);
          }
        }
        break;
      }

      case 'tool_use': {
        const toolName = event.tool_name || event.name || 'tool';
        const params = event.parameters ?? event.args;
        const filePath = extractFilePath(params);
        if (filePath) this.files.add(filePath);
        const toolId = event.tool_id || `${toolName}-${this.startedTools.size}`;
        this.startedTools.set(toolId, { name: toolName, startedAt: Date.now() });
        callbacks?.onToolStart?.(toolName, summarizeGeminiTool(toolName, params));
        break;
      }

      case 'tool_result': {
        const toolId = event.tool_id ?? '';
        const tracked = toolId ? this.startedTools.get(toolId) : undefined;
        const toolName = tracked?.name || event.tool_name || event.name || 'tool';
        const durationMs = tracked ? Date.now() - tracked.startedAt : undefined;
        if (toolId) this.startedTools.delete(toolId);
        const isError = event.status === 'error' || Boolean(event.error);
        callbacks?.onToolEnd?.(toolName, isError, durationMs);
        break;
      }

      case 'result': {
        if (typeof event.response === 'string' && event.response.trim() && !this.authoritativeReply) {
          this.authoritativeReply = event.response;
          if (!this.streamedText) {
            callbacks?.onTextDelta?.(event.response);
          }
        }
        if (event.status === 'error' || event.error) {
          this.stopReason = 'error';
          this.errorMessage =
            typeof event.error === 'string'
              ? event.error
              : event.message || 'Gemini CLI 返回执行错误';
        }
        break;
      }

      case 'error': {
        this.stopReason = 'error';
        this.errorMessage =
          typeof event.error === 'string'
            ? event.error
            : event.message || 'Gemini CLI 返回错误';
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
      aborted: false,
      stopReason: this.stopReason,
    };
  }
}

export class GeminiCliAdapter implements AgentAdapter {
  readonly name = 'gemini-cli' as const;
  readonly displayName = 'Gemini CLI';

  constructor(private readonly cfg: GeminiCliConfig) {}

  buildAttachSpec(cwd: string, externalSessionId: string): AgentAttachSpec {
    return {
      binary: this.cfg.binary,
      args: buildGeminiAttachArgs(this.cfg, externalSessionId),
      cwd,
    };
  }

  async run(
    request: AgentRunRequest,
    callbacks?: AgentStreamCallbacks,
  ): Promise<AgentRunResult> {
    const args = buildGeminiRunArgs(this.cfg, request);
    const framer = new JsonlFramer();
    const acc = new GeminiStreamAccumulator(request.externalSessionId);

    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(this.cfg.binary, args, {
        cwd: request.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stderr = '';
      const handleLines = (lines: string[]) => {
        for (const line of lines) {
          try {
            const event = JSON.parse(line) as GeminiEventBase;
            acc.consumeEvent(event, callbacks);
          } catch {
            // 忽略非 JSON 行
          }
        }
      };

      child.stdout.on('data', (chunk: Buffer) => handleLines(framer.push(chunk)));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8');
      });
      child.on('error', (err) => {
        reject(new Error(`启动 Gemini CLI 失败 (${this.cfg.binary}): ${err.message}`));
      });
      child.on('close', (code) => {
        handleLines(framer.flush());
        if (code !== 0) {
          reject(
            new Error(
              `Gemini CLI 执行失败 (exit ${code ?? -1}): ${stderr.trim() || acc.errorMessage || '未知错误'}`,
            ),
          );
          return;
        }
        resolve(code ?? 0);
      });
    });

    const result = acc.toResult();
    if (exitCode !== 0 || result.stopReason === 'error') {
      throw new Error(
        `Gemini CLI 会话未正常完成: ${acc.errorMessage || '请检查 gemini 登录状态或模型配置'}`,
      );
    }
    return result;
  }

  async attach(cwd: string, externalSessionId: string): Promise<number> {
    const spec = this.buildAttachSpec(cwd, externalSessionId);
    return new Promise<number>((resolve, reject) => {
      const child = spawn(spec.binary, spec.args, { cwd: spec.cwd, stdio: 'inherit' });
      child.on('error', (err) => reject(new Error(`无法启动 Gemini CLI 交互界面: ${err.message}`)));
      child.on('close', (code) => resolve(code ?? 0));
    });
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    try {
      const version = execFileSync(this.cfg.binary, ['--version'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 4000,
      }).trim();
      return { ok: true, detail: version || 'gemini ok' };
    } catch (err) {
      return {
        ok: false,
        detail: `无法执行 ${this.cfg.binary}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
