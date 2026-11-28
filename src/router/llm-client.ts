import { spawn } from 'node:child_process';
import os from 'node:os';
import { JsonlFramer } from '../adapters/jsonl-framer.js';
import type { AppConfig } from '../config/config.js';
import { isDashScopeEndpoint, readPiAliyunCredentials } from './decision-client.js';

export const OPTIMAL_DASHSCOPE_ROUTER_MODEL = 'deepseek-v4.1-flash-1017';

export interface RouterTokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

type ReportUsage = (usage: RouterTokenUsage) => void;

export interface RouterLlmClient {
  readonly label: string;
  completeJson(systemPrompt: string, userPrompt: string, reportUsage?: ReportUsage): Promise<unknown>;
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeUsage(input: unknown, output: unknown, total?: unknown): RouterTokenUsage {
  const inputTokens = tokenCount(input);
  const outputTokens = tokenCount(output);
  return {
    inputTokens,
    outputTokens,
    totalTokens: tokenCount(total) ?? (inputTokens !== null && outputTokens !== null
      ? inputTokens + outputTokens : null),
  };
}

function withExtraTokens(base: unknown, ...extras: unknown[]): number | null {
  const count = tokenCount(base);
  return count === null ? null : count + extras.reduce<number>((sum, value) => sum + (tokenCount(value) ?? 0), 0);
}

export function extractJsonObject(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error(`LLM 输出不是合法 JSON: ${trimmed.slice(0, 200)}`);
  }
}

class OpenAiCompatibleClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string,
    private readonly model: string,
    private readonly timeoutMs: number,
    private readonly thinking?: string,
  ) {
    this.label = `openai:${model}`;
  }

  async completeJson(systemPrompt: string, userPrompt: string, reportUsage?: ReportUsage): Promise<unknown> {
    const url = `${this.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const payload: Record<string, unknown> = {
      model: this.model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
    if (this.thinking === 'off') {
      payload.enable_thinking = false;
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`OpenAI-compatible API 错误 (${res.status}): ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    if (data.usage) {
      const { prompt_tokens, completion_tokens, total_tokens } = data.usage;
      reportUsage?.(normalizeUsage(prompt_tokens, completion_tokens, total_tokens));
    }
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('OpenAI-compatible API 返回空内容');
    }
    return extractJsonObject(content);
  }
}

class GeminiRestClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly timeoutMs: number,
  ) {
    this.label = `gemini:${model}`;
  }

  async completeJson(systemPrompt: string, userPrompt: string, reportUsage?: ReportUsage): Promise<unknown> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
        },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Gemini API 错误 (${res.status}): ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
        totalTokenCount?: number;
      };
    };
    if (data.usageMetadata) {
      const { promptTokenCount, candidatesTokenCount, thoughtsTokenCount, totalTokenCount } = data.usageMetadata;
      reportUsage?.(normalizeUsage(promptTokenCount, withExtraTokens(candidatesTokenCount, thoughtsTokenCount), totalTokenCount));
    }
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (!text) {
      throw new Error('Gemini API 返回空内容');
    }
    return extractJsonObject(text);
  }
}

class AnthropicRestClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly timeoutMs: number,
  ) {
    this.label = `anthropic:${model}`;
  }

  async completeJson(systemPrompt: string, userPrompt: string, reportUsage?: ReportUsage): Promise<unknown> {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 1024,
        temperature: 0,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Anthropic API 错误 (${res.status}): ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
    };
    if (data.usage) {
      const { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens } = data.usage;
      reportUsage?.(normalizeUsage(withExtraTokens(input_tokens, cache_creation_input_tokens, cache_read_input_tokens), output_tokens));
    }
    const text = data.content?.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('') ?? '';
    if (!text) {
      throw new Error('Anthropic API 返回空内容');
    }
    return extractJsonObject(text);
  }
}

export function buildPiStatelessArgs(options: {
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  thinking?: string;
}): string[] {
  const args = [
    '--mode', 'json',
    '--no-session',
    '--no-tools',
    '--no-extensions',
    '--no-mcp',
    '--no-skills',
    '--no-context-files',
    '--system-prompt',
    options.systemPrompt,
  ];
  if (options.model) {
    args.push('--model', options.model);
  }
  if (options.thinking) {
    args.push('--thinking', options.thinking);
  }
  args.push('--', options.userPrompt);
  return args;
}

interface PiMessageEvent {
  type?: string;
  message?: {
    role?: string;
    content?: Array<{ type?: string; text?: string }>;
    stopReason?: string;
    errorMessage?: string;
    usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number };
  };
}

class PiStatelessClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly binary: string,
    private readonly model: string | undefined,
    private readonly thinking: string | undefined,
    private readonly timeoutMs: number,
  ) {
    this.label = model ? `pi-cli:${model}` : 'pi-cli:default';
  }

  async completeJson(systemPrompt: string, userPrompt: string, reportUsage?: ReportUsage): Promise<unknown> {
    const args = buildPiStatelessArgs({
      systemPrompt,
      userPrompt,
      model: this.model,
      thinking: this.thinking,
    });
    const effectiveTimeoutMs = Math.max(this.timeoutMs, 45_000);

    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(this.binary, args, {
        cwd: os.tmpdir(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const framer = new JsonlFramer();
      let text = '';
      let messageError = '';
      let stderr = '';
      let usage: RouterTokenUsage | undefined;
      let settled = false;
      const sum = (a: number | null, b: number | null) => a === null || b === null ? null : a + b;
      const consume = (lines: string[]) => {
        for (const line of lines) {
          try {
            const event = JSON.parse(line) as PiMessageEvent | null;
            const msg = event?.message;
            if (event?.type !== 'message_end' || msg?.role !== 'assistant') continue;
            text = Array.isArray(msg.content)
              ? msg.content.filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('')
              : '';
            messageError = msg.stopReason === 'error' || msg.stopReason === 'aborted'
              ? msg.errorMessage || msg.stopReason : '';
            const counts = msg.usage;
            const next = normalizeUsage(
              withExtraTokens(counts?.input, counts?.cacheRead, counts?.cacheWrite),
              counts?.output,
              counts?.totalTokens,
            );
            usage = usage ? {
              inputTokens: sum(usage.inputTokens, next.inputTokens),
              outputTokens: sum(usage.outputTokens, next.outputTokens),
              totalTokens: sum(usage.totalTokens, next.totalTokens),
            } : next;
          } catch {
            // Ignore non-JSON CLI output.
          }
        }
      };
      const timer = setTimeout(() => {
        settled = true;
        if (usage) reportUsage?.(usage);
        child.kill('SIGTERM');
        reject(new Error(`pi 路由推理超时 (${effectiveTimeoutMs}ms)`));
      }, effectiveTimeoutMs);

      child.stdout.on('data', (chunk: Buffer) => consume(framer.push(chunk)));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8');
      });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`启动 pi 失败: ${err.message}`));
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        consume(framer.flush());
        if (usage) reportUsage?.(usage);
        if (code !== 0 || messageError || !text) {
          reject(new Error(`pi 路由推理失败 (exit ${code}): ${messageError || stderr.trim() || '模型返回空内容'}`));
          return;
        }
        resolve(text);
      });
    });

    return extractJsonObject(output);
  }
}

function resolveDefaultOpenAiModel(baseUrl: string, explicitModel?: string): string {
  if (explicitModel) return explicitModel;
  if (isDashScopeEndpoint(baseUrl) || process.env.DASHSCOPE_API_KEY) {
    return OPTIMAL_DASHSCOPE_ROUTER_MODEL;
  }
  return 'gpt-4o-mini';
}

export function createRouterLlmClient(config: AppConfig): RouterLlmClient {
  const { provider, model, thinking, baseUrl, timeoutMs } = config.routerLlm;
  const piCreds = readPiAliyunCredentials();

  if (provider === 'openai') {
    const key =
      process.env.ROUTER_LLM_API_KEY ||
      process.env.DASHSCOPE_API_KEY ||
      process.env.OPENAI_API_KEY ||
      piCreds.apiKey;
    if (!key) throw new Error('未设置 OPENAI_API_KEY、DASHSCOPE_API_KEY 或 ROUTER_LLM_API_KEY');
    const resolvedBaseUrl =
      baseUrl || process.env.ROUTER_LLM_BASE_URL || piCreds.baseUrl || 'https://api.openai.com/v1';
    return new OpenAiCompatibleClient(
      key,
      resolvedBaseUrl,
      resolveDefaultOpenAiModel(resolvedBaseUrl, model),
      timeoutMs,
      thinking,
    );
  }

  if (provider === 'gemini') {
    const key = process.env.ROUTER_LLM_API_KEY || process.env.GEMINI_API_KEY;
    if (!key) throw new Error('未设置 GEMINI_API_KEY 或 ROUTER_LLM_API_KEY');
    return new GeminiRestClient(key, model || 'gemini-2.5-flash', timeoutMs);
  }

  if (provider === 'anthropic') {
    const key = process.env.ROUTER_LLM_API_KEY || process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('未设置 ANTHROPIC_API_KEY 或 ROUTER_LLM_API_KEY');
    return new AnthropicRestClient(key, model || 'claude-3-5-haiku-latest', timeoutMs);
  }

  if (provider === 'pi') {
    return new PiStatelessClient(
      config.pi.binary,
      model || config.pi.model,
      thinking ?? config.pi.thinking,
      timeoutMs,
    );
  }

  // auto 自动选择优先级：自定义 OpenAI-compatible -> Gemini -> OpenAI -> Anthropic -> 本机 pi/aliyun 凭据直连 HTTP -> pi CLI 兜底
  const customOpenAiKey = process.env.ROUTER_LLM_API_KEY || process.env.DASHSCOPE_API_KEY;
  if (customOpenAiKey && (baseUrl || process.env.ROUTER_LLM_BASE_URL)) {
    const resolvedBaseUrl = baseUrl || process.env.ROUTER_LLM_BASE_URL!;
    return new OpenAiCompatibleClient(
      customOpenAiKey,
      resolvedBaseUrl,
      resolveDefaultOpenAiModel(resolvedBaseUrl, model),
      timeoutMs,
      thinking,
    );
  }
  if (process.env.GEMINI_API_KEY) {
    return new GeminiRestClient(process.env.GEMINI_API_KEY, model || 'gemini-2.5-flash', timeoutMs);
  }
  if (process.env.OPENAI_API_KEY) {
    const resolvedBaseUrl = baseUrl || 'https://api.openai.com/v1';
    return new OpenAiCompatibleClient(
      process.env.OPENAI_API_KEY,
      resolvedBaseUrl,
      resolveDefaultOpenAiModel(resolvedBaseUrl, model),
      timeoutMs,
      thinking,
    );
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return new AnthropicRestClient(
      process.env.ANTHROPIC_API_KEY,
      model || 'claude-3-5-haiku-latest',
      timeoutMs,
    );
  }
  if (piCreds.apiKey && piCreds.baseUrl) {
    return new OpenAiCompatibleClient(
      piCreds.apiKey,
      piCreds.baseUrl,
      resolveDefaultOpenAiModel(piCreds.baseUrl, model),
      timeoutMs,
      thinking,
    );
  }

  return new PiStatelessClient(
    config.pi.binary,
    model || config.pi.model,
    thinking ?? config.pi.thinking,
    timeoutMs,
  );
}
