import { execFileSync, spawn } from 'node:child_process';
import type { AppConfig } from '../config/config.js';
import { JsonlFramer } from './jsonl-framer.js';
import {
  collectNonJsonLine,
  extractErrorMessage,
  formatInvalidStreamError,
} from './stream-diagnostics.js';
import type {
  AgentAdapter,
  AgentAttachOptions,
  AgentAttachSpec,
  AgentRunRequest,
  AgentRunResult,
  AgentStreamCallbacks,
} from './types.js';

type AntigravityCliConfig = AppConfig['agent']['antigravity'];

interface AntigravityStepUpdate {
  conversation_id?: string;
  step_index?: number;
  state?: string;
  step_type?: string;
  text_delta?: string;
  tool_name?: string;
  duration_seconds?: number;
  tool_info?: {
    name?: string;
    parameters?: unknown;
    output?: unknown;
  };
  error?: unknown;
}

interface AntigravityResultPayload {
  conversation_id?: string;
  status?: string;
  response?: string;
  error?: unknown;
  message?: string;
}

export interface AntigravityEventBase {
  event?: string;
  conversation_id?: string;
  step_update?: AntigravityStepUpdate;
  result?: AntigravityResultPayload;
  error?: unknown;
  message?: string;
}

export function buildAntigravityRunArgs(
  cfg: AntigravityCliConfig,
  req: AgentRunRequest,
): string[] {
  const args: string[] = ['--output-format', 'stream-json'];

  if (cfg.mode === 'bypass') {
    args.push('--dangerously-skip-permissions');
  } else if (cfg.mode) {
    args.push('--mode', cfg.mode);
  }
  if (cfg.model) {
    args.push('--model', cfg.model);
  }
  if (req.isNewSession === false && req.externalSessionId) {
    args.push('--resume', req.externalSessionId);
  }
  if (cfg.extraArgs.length > 0) {
    args.push(...cfg.extraArgs);
  }

  // agy 的 -p/--print 与其它 flag 混排且 prompt 可能以 "-" 开头时，必须使用 --print=<prompt>
  args.push(`--print=${req.prompt}`);
  return args;
}

export function buildAntigravityAttachArgs(
  cfg: AntigravityCliConfig,
  externalSessionId: string,
  options?: AgentAttachOptions,
): string[] {
  const args: string[] = [];
  if (!options?.isNewSession && externalSessionId) {
    args.push('--resume', externalSessionId);
  }
  if (cfg.model) {
    args.push('--model', cfg.model);
  }
  if (cfg.mode === 'bypass') {
    args.push('--dangerously-skip-permissions');
  } else if (cfg.mode) {
    args.push('--mode', cfg.mode);
  }
  return args;
}

function extractFilePath(params: unknown): string | null {
  if (!params || typeof params !== 'object') return null;
  const obj = params as Record<string, unknown>;
  for (const key of [
    'Path',
    'TargetFile',
    'AbsolutePath',
    'DirectoryPath',
    'SearchPath',
    'file_path',
    'path',
    'filePath',
    'target',
  ]) {
    if (typeof obj[key] === 'string' && obj[key].trim()) {
      return obj[key].trim();
    }
  }
  return null;
}

function summarizeAntigravityTool(name: string, params: unknown): string {
  const filePath = extractFilePath(params);
  if (filePath) return filePath;
  if (params && typeof params === 'object') {
    const obj = params as Record<string, unknown>;
    const rawCmd = obj.CommandLine ?? obj.command;
    if (typeof rawCmd === 'string' && rawCmd.trim()) {
      const cmd = rawCmd.trim();
      return cmd.length > 60 ? `${cmd.slice(0, 60)}…` : cmd;
    }
  }
  return name;
}

export class AntigravityStreamAccumulator {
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

  consumeEvent(event: AntigravityEventBase, callbacks?: AgentStreamCallbacks): void {
    const cid =
      event.conversation_id ||
      event.step_update?.conversation_id ||
      event.result?.conversation_id;
    if (typeof cid === 'string' && cid && cid !== this.sessionId) {
      this.sessionId = cid;
      callbacks?.onSessionHeader?.(cid);
    }

    switch (event.event) {
      case 'step_update': {
        const step = event.step_update;
        if (!step) break;

        if (step.step_type === 'agent_response') {
          if (typeof step.text_delta === 'string' && step.text_delta) {
            this.streamedText += step.text_delta;
            callbacks?.onTextDelta?.(step.text_delta);
          }
          break;
        }

        if (step.step_type === 'tool') {
          const toolName = step.tool_name || step.tool_info?.name || 'tool';
          const params = step.tool_info?.parameters;
          const filePath = extractFilePath(params);
          if (filePath) this.files.add(filePath);

          const toolKey =
            step.step_index !== undefined
              ? String(step.step_index)
              : `${toolName}-${this.startedTools.size}`;
          const state = (step.state ?? '').toUpperCase();

          if (state === 'ACTIVE') {
            if (!this.startedTools.has(toolKey)) {
              this.startedTools.set(toolKey, { name: toolName, startedAt: Date.now() });
              callbacks?.onToolStart?.(toolName, summarizeAntigravityTool(toolName, params));
            }
          } else if (
            state === 'DONE' ||
            state === 'ERROR' ||
            state === 'FAILED' ||
            state === 'CANCELLED'
          ) {
            let tracked = this.startedTools.get(toolKey);
            if (!tracked) {
              tracked = { name: toolName, startedAt: Date.now() };
              callbacks?.onToolStart?.(toolName, summarizeAntigravityTool(toolName, params));
            }
            this.startedTools.delete(toolKey);
            const durationMs =
              typeof step.duration_seconds === 'number'
                ? Math.round(step.duration_seconds * 1000)
                : Date.now() - tracked.startedAt;
            const isError = state !== 'DONE' || Boolean(step.error);
            callbacks?.onToolEnd?.(toolName, isError, durationMs);
          }
        }
        break;
      }

      case 'result': {
        const res = event.result;
        if (!res) break;
        if (typeof res.response === 'string' && res.response.trim()) {
          this.authoritativeReply = res.response;
          if (!this.streamedText) {
            callbacks?.onTextDelta?.(res.response);
          }
        }
        const status = typeof res.status === 'string' ? res.status.toUpperCase() : '';
        if ((status && status !== 'SUCCESS') || res.error) {
          this.stopReason = 'error';
          this.errorMessage = extractErrorMessage(
            res.error,
            res.message || `Antigravity CLI 返回执行错误 (${status || 'error'})`,
          );
        } else if (status === 'SUCCESS' && !res.error) {
          this.stopReason = 'stop';
          this.errorMessage = '';
        }
        break;
      }

      case 'error': {
        this.stopReason = 'error';
        this.errorMessage = extractErrorMessage(
          event.error,
          event.message || 'Antigravity CLI 返回错误',
        );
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

export class AntigravityCliAdapter implements AgentAdapter {
  readonly name = 'antigravity' as const;
  readonly displayName = 'Antigravity CLI';

  constructor(private readonly cfg: AntigravityCliConfig) {}

  buildAttachSpec(
    cwd: string,
    externalSessionId: string,
    options?: AgentAttachOptions,
  ): AgentAttachSpec {
    return {
      binary: this.cfg.binary,
      args: buildAntigravityAttachArgs(this.cfg, externalSessionId, options),
      cwd,
    };
  }

  async run(
    request: AgentRunRequest,
    callbacks?: AgentStreamCallbacks,
  ): Promise<AgentRunResult> {
    const args = buildAntigravityRunArgs(this.cfg, request);
    const framer = new JsonlFramer();
    const acc = new AntigravityStreamAccumulator(request.externalSessionId);
    let sawJsonEvent = false;
    const nonJsonLines: string[] = [];
    let stderr = '';

    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(this.cfg.binary, args, {
        cwd: request.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const handleLines = (lines: string[]) => {
        for (const line of lines) {
          try {
            const event = JSON.parse(line) as unknown;
            if (event && typeof event === 'object') {
              sawJsonEvent = true;
              acc.consumeEvent(event as AntigravityEventBase, callbacks);
            } else {
              collectNonJsonLine(nonJsonLines, line);
            }
          } catch {
            collectNonJsonLine(nonJsonLines, line);
          }
        }
      };

      child.stdout.on('data', (chunk: Buffer) => handleLines(framer.push(chunk)));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8');
      });
      child.on('error', (err) => {
        reject(new Error(`启动 Antigravity CLI 失败 (${this.cfg.binary}): ${err.message}`));
      });
      child.on('close', (code) => {
        handleLines(framer.flush());
        if (code !== 0) {
          reject(
            new Error(
              `Antigravity CLI 执行失败 (exit ${code ?? -1}): ${stderr.trim() || acc.errorMessage || nonJsonLines.join(' | ') || '未知错误'}`,
            ),
          );
          return;
        }
        resolve(code ?? 0);
      });
    });

    if (!sawJsonEvent) {
      throw new Error(
        formatInvalidStreamError({
          agentLabel: 'Antigravity CLI',
          loginHint: '请在终端运行 `agy` 完成登录认证。',
          nonJsonLines,
          stderr,
        }),
      );
    }

    const result = acc.toResult();
    if (exitCode !== 0 || result.stopReason === 'error') {
      throw new Error(
        `Antigravity CLI 会话未正常完成: ${acc.errorMessage || stderr.trim() || nonJsonLines.join(' | ') || '请检查 agy 登录状态或模型配置'}`,
      );
    }
    return result;
  }

  async attach(
    cwd: string,
    externalSessionId: string,
    options?: AgentAttachOptions,
  ): Promise<number> {
    const spec = this.buildAttachSpec(cwd, externalSessionId, options);
    return new Promise<number>((resolve, reject) => {
      const child = spawn(spec.binary, spec.args, { cwd: spec.cwd, stdio: 'inherit' });
      child.on('error', (err) =>
        reject(new Error(`无法启动 Antigravity CLI 交互界面: ${err.message}`)),
      );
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
      return { ok: true, detail: version ? `agy ${version}` : 'agy ok' };
    } catch (err) {
      return {
        ok: false,
        detail: `无法执行 ${this.cfg.binary}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
