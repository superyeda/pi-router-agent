import { spawn } from 'node:child_process';
import os from 'node:os';
import { JsonlFramer } from '../adapters/jsonl-framer.js';
import type { AppConfig } from '../config/config.js';
import { discoverPiCredentials } from '../config/env-store.js';
import { isDashScopeEndpoint } from './decision-client.js';

export const OPTIMAL_DASHSCOPE_ROUTER_MODEL = 'deepseek-v4.1-flash-1017';
export const DASHSCOPE_COMPATIBLE_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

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

export interface RouterLlmResolution {
  provider: string;
  model: string;
  label: string;
  baseUrl?: string;
  source: string;
  ready: boolean;
  hint?: string;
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
    totalTokens:
      tokenCount(total) ??
      (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null),
  };
}

function withExtraTokens(base: unknown, ...extras: unknown[]): number | null {
  const count = tokenCount(base);
  return count === null
    ? null
    : count + extras.reduce<number>((sum, value) => sum + (tokenCount(value) ?? 0), 0);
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
    labelPrefix = 'openai',
  ) {
    this.label = `${labelPrefix}:${model}`;
  }

  async completeJson(
    systemPrompt: string,
    userPrompt: string,
    reportUsage?: ReportUsage,
  ): Promise<unknown> {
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
    // 仅在阿里云百炼端点注入 DashScope 私有字段 enable_thinking，避免污染标准 OpenAI 兼容接口导致 400
    if (this.thinking === 'off' && isDashScopeEndpoint(this.baseUrl)) {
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

function buildGeminiUrl(model: string, apiKey: string, baseUrl?: string): string {
  const root = (baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
  const versionPrefix = /\/v1(?:beta)?$/i.test(root) ? root : `${root}/v1beta`;
  return `${versionPrefix}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
}

class GeminiRestClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly timeoutMs: number,
    private readonly baseUrl?: string,
  ) {
    this.label = `gemini:${model}`;
  }

  async completeJson(
    systemPrompt: string,
    userPrompt: string,
    reportUsage?: ReportUsage,
  ): Promise<unknown> {
    const url = buildGeminiUrl(this.model, this.apiKey, this.baseUrl);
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
      const { promptTokenCount, candidatesTokenCount, thoughtsTokenCount, totalTokenCount } =
        data.usageMetadata;
      reportUsage?.(
        normalizeUsage(
          promptTokenCount,
          withExtraTokens(candidatesTokenCount, thoughtsTokenCount),
          totalTokenCount,
        ),
      );
    }
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (!text) {
      throw new Error('Gemini API 返回空内容');
    }
    return extractJsonObject(text);
  }
}

function buildAnthropicUrl(baseUrl?: string): string {
  const root = (baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  if (/\/v1\/messages$/i.test(root)) return root;
  if (/\/v1$/i.test(root)) return `${root}/messages`;
  return `${root}/v1/messages`;
}

class AnthropicRestClient implements RouterLlmClient {
  readonly label: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly timeoutMs: number,
    private readonly baseUrl?: string,
  ) {
    this.label = `anthropic:${model}`;
  }

  async completeJson(
    systemPrompt: string,
    userPrompt: string,
    reportUsage?: ReportUsage,
  ): Promise<unknown> {
    const res = await fetch(buildAnthropicUrl(this.baseUrl), {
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
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_creation_input_tokens?: number;
        cache_read_input_tokens?: number;
      };
    };
    if (data.usage) {
      const {
        input_tokens,
        output_tokens,
        cache_creation_input_tokens,
        cache_read_input_tokens,
      } = data.usage;
      reportUsage?.(
        normalizeUsage(
          withExtraTokens(input_tokens, cache_creation_input_tokens, cache_read_input_tokens),
          output_tokens,
        ),
      );
    }
    const text =
      data.content?.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('') ?? '';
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
    '--mode',
    'json',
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
    usage?: {
      input?: number;
      output?: number;
      cacheRead?: number;
      cacheWrite?: number;
      totalTokens?: number;
    };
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

  async completeJson(
    systemPrompt: string,
    userPrompt: string,
    reportUsage?: ReportUsage,
  ): Promise<unknown> {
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
      const sum = (a: number | null, b: number | null) =>
        a === null || b === null ? null : a + b;
      const consume = (lines: string[]) => {
        for (const line of lines) {
          try {
            const event = JSON.parse(line) as PiMessageEvent | null;
            const msg = event?.message;
            if (event?.type !== 'message_end' || msg?.role !== 'assistant') continue;
            text = Array.isArray(msg.content)
              ? msg.content
                  .filter((part) => part?.type === 'text')
                  .map((part) => part.text ?? '')
                  .join('')
              : '';
            messageError =
              msg.stopReason === 'error' || msg.stopReason === 'aborted'
                ? msg.errorMessage || msg.stopReason
                : '';
            const counts = msg.usage;
            const next = normalizeUsage(
              withExtraTokens(counts?.input, counts?.cacheRead, counts?.cacheWrite),
              counts?.output,
              counts?.totalTokens,
            );
            usage = usage
              ? {
                  inputTokens: sum(usage.inputTokens, next.inputTokens),
                  outputTokens: sum(usage.outputTokens, next.outputTokens),
                  totalTokens: sum(usage.totalTokens, next.totalTokens),
                }
              : next;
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
          reject(
            new Error(
              `pi 路由推理失败 (exit ${code}): ${messageError || stderr.trim() || '模型返回空内容'}`,
            ),
          );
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

function resolveOllamaBaseUrl(explicitBaseUrl?: string): string {
  if (explicitBaseUrl) return explicitBaseUrl;
  if (process.env.ROUTER_LLM_BASE_URL) return process.env.ROUTER_LLM_BASE_URL;
  if (process.env.OLLAMA_HOST) {
    const clean = process.env.OLLAMA_HOST.replace(/\/+$/, '');
    return clean.endsWith('/v1') ? clean : `${clean}/v1`;
  }
  return 'http://127.0.0.1:11434/v1';
}

export function describeRouterLlmResolution(config: AppConfig): RouterLlmResolution {
  const { provider, model, baseUrl } = config.routerLlm;
  const piCreds = discoverPiCredentials();

  if (provider === 'openai') {
    const key =
      process.env.ROUTER_LLM_API_KEY ||
      process.env.DASHSCOPE_API_KEY ||
      process.env.OPENAI_API_KEY ||
      piCreds?.apiKey;
    const resolvedBaseUrl =
      baseUrl ||
      process.env.ROUTER_LLM_BASE_URL ||
      (process.env.DASHSCOPE_API_KEY && !process.env.OPENAI_API_KEY
        ? DASHSCOPE_COMPATIBLE_BASE_URL
        : undefined) ||
      piCreds?.baseUrl ||
      'https://api.openai.com/v1';
    const resolvedModel = resolveDefaultOpenAiModel(resolvedBaseUrl, model);
    return {
      provider: 'openai',
      model: resolvedModel,
      label: `openai:${resolvedModel}`,
      baseUrl: resolvedBaseUrl,
      source: process.env.ROUTER_LLM_API_KEY
        ? 'ROUTER_LLM_API_KEY'
        : process.env.DASHSCOPE_API_KEY
          ? 'DASHSCOPE_API_KEY'
          : process.env.OPENAI_API_KEY
            ? 'OPENAI_API_KEY'
            : piCreds?.apiKey
              ? `pi:${piCreds.provider}`
              : 'missing',
      ready: Boolean(key),
      hint: key ? undefined : '未找到 OpenAI/兼容接口 API Key，请运行 `ra init` 或在设置中配置',
    };
  }

  if (provider === 'gemini') {
    const key = process.env.ROUTER_LLM_API_KEY || process.env.GEMINI_API_KEY;
    const resolvedModel = model || 'gemini-2.5-flash';
    return {
      provider: 'gemini',
      model: resolvedModel,
      label: `gemini:${resolvedModel}`,
      baseUrl: baseUrl || process.env.ROUTER_LLM_BASE_URL || 'https://generativelanguage.googleapis.com',
      source: process.env.ROUTER_LLM_API_KEY
        ? 'ROUTER_LLM_API_KEY'
        : process.env.GEMINI_API_KEY
          ? 'GEMINI_API_KEY'
          : 'missing',
      ready: Boolean(key),
      hint: key ? undefined : '未找到 GEMINI_API_KEY 或 ROUTER_LLM_API_KEY',
    };
  }

  if (provider === 'anthropic') {
    const key = process.env.ROUTER_LLM_API_KEY || process.env.ANTHROPIC_API_KEY;
    const resolvedModel = model || 'claude-3-5-haiku-latest';
    return {
      provider: 'anthropic',
      model: resolvedModel,
      label: `anthropic:${resolvedModel}`,
      baseUrl: baseUrl || process.env.ROUTER_LLM_BASE_URL || 'https://api.anthropic.com',
      source: process.env.ROUTER_LLM_API_KEY
        ? 'ROUTER_LLM_API_KEY'
        : process.env.ANTHROPIC_API_KEY
          ? 'ANTHROPIC_API_KEY'
          : 'missing',
      ready: Boolean(key),
      hint: key ? undefined : '未找到 ANTHROPIC_API_KEY 或 ROUTER_LLM_API_KEY',
    };
  }

  if (provider === 'ollama') {
    const resolvedBaseUrl = resolveOllamaBaseUrl(baseUrl);
    const resolvedModel = model || 'qwen2.5:7b';
    return {
      provider: 'ollama',
      model: resolvedModel,
      label: `ollama:${resolvedModel}`,
      baseUrl: resolvedBaseUrl,
      source: 'local-ollama',
      ready: true,
    };
  }

  if (provider === 'pi') {
    const resolvedModel = model || config.pi.model || 'default';
    return {
      provider: 'pi',
      model: resolvedModel,
      label: model || config.pi.model ? `pi-cli:${resolvedModel}` : 'pi-cli:default',
      source: 'pi-cli',
      ready: true,
    };
  }

  // auto 自动选择
  const customOpenAiKey = process.env.ROUTER_LLM_API_KEY || process.env.DASHSCOPE_API_KEY;
  if (customOpenAiKey && (baseUrl || process.env.ROUTER_LLM_BASE_URL)) {
    const resolvedBaseUrl = baseUrl || process.env.ROUTER_LLM_BASE_URL!;
    const resolvedModel = resolveDefaultOpenAiModel(resolvedBaseUrl, model);
    return {
      provider: 'openai',
      model: resolvedModel,
      label: `openai:${resolvedModel}`,
      baseUrl: resolvedBaseUrl,
      source: process.env.ROUTER_LLM_API_KEY ? 'ROUTER_LLM_API_KEY' : 'DASHSCOPE_API_KEY',
      ready: true,
    };
  }
  if (process.env.DASHSCOPE_API_KEY) {
    const resolvedModel = resolveDefaultOpenAiModel(DASHSCOPE_COMPATIBLE_BASE_URL, model);
    return {
      provider: 'openai',
      model: resolvedModel,
      label: `openai:${resolvedModel}`,
      baseUrl: DASHSCOPE_COMPATIBLE_BASE_URL,
      source: 'DASHSCOPE_API_KEY',
      ready: true,
    };
  }
  if (process.env.GEMINI_API_KEY) {
    const resolvedModel = model || 'gemini-2.5-flash';
    return {
      provider: 'gemini',
      model: resolvedModel,
      label: `gemini:${resolvedModel}`,
      baseUrl: baseUrl || process.env.ROUTER_LLM_BASE_URL || 'https://generativelanguage.googleapis.com',
      source: 'GEMINI_API_KEY',
      ready: true,
    };
  }
  if (process.env.OPENAI_API_KEY) {
    const resolvedBaseUrl = baseUrl || process.env.ROUTER_LLM_BASE_URL || 'https://api.openai.com/v1';
    const resolvedModel = resolveDefaultOpenAiModel(resolvedBaseUrl, model);
    return {
      provider: 'openai',
      model: resolvedModel,
      label: `openai:${resolvedModel}`,
      baseUrl: resolvedBaseUrl,
      source: 'OPENAI_API_KEY',
      ready: true,
    };
  }
  if (process.env.ANTHROPIC_API_KEY) {
    const resolvedModel = model || 'claude-3-5-haiku-latest';
    return {
      provider: 'anthropic',
      model: resolvedModel,
      label: `anthropic:${resolvedModel}`,
      baseUrl: baseUrl || process.env.ROUTER_LLM_BASE_URL || 'https://api.anthropic.com',
      source: 'ANTHROPIC_API_KEY',
      ready: true,
    };
  }
  if (piCreds?.apiKey) {
    const pLower = piCreds.provider.toLowerCase();
    if (pLower.includes('google') || pLower.includes('gemini')) {
      const resolvedModel = model || 'gemini-2.5-flash';
      return {
        provider: 'gemini',
        model: resolvedModel,
        label: `gemini:${resolvedModel}`,
        baseUrl: baseUrl || piCreds.baseUrl || 'https://generativelanguage.googleapis.com',
        source: `pi:${piCreds.provider}`,
        ready: true,
      };
    }
    if (pLower.includes('anthropic') || pLower.includes('claude')) {
      const resolvedModel = model || 'claude-3-5-haiku-latest';
      return {
        provider: 'anthropic',
        model: resolvedModel,
        label: `anthropic:${resolvedModel}`,
        baseUrl: baseUrl || piCreds.baseUrl || 'https://api.anthropic.com',
        source: `pi:${piCreds.provider}`,
        ready: true,
      };
    }
    if (piCreds.baseUrl) {
      const resolvedModel = resolveDefaultOpenAiModel(piCreds.baseUrl, model);
      return {
        provider: 'openai',
        model: resolvedModel,
        label: `openai:${resolvedModel}`,
        baseUrl: piCreds.baseUrl,
        source: `pi:${piCreds.provider}`,
        ready: true,
      };
    }
  }

  const fallbackModel = model || config.pi.model || 'default';
  const piAvailable = config.agent.default === 'pi';
  return {
    provider: 'pi',
    model: fallbackModel,
    label: model || config.pi.model ? `pi-cli:${fallbackModel}` : 'pi-cli:default',
    source: 'pi-cli-fallback',
    ready: piAvailable,
    hint: piAvailable
      ? '未配置直连 API Key，当前将使用 pi CLI 子进程作为路由兜底（较慢，建议配置 API Key）'
      : '未配置任何路由 LLM API Key，请运行 `ra init` 或在设置中填入 API Key（当前默认执行器非 pi）',
  };
}

export function createRouterLlmClient(config: AppConfig): RouterLlmClient {
  const { provider, model, thinking, baseUrl, timeoutMs } = config.routerLlm;
  const piCreds = discoverPiCredentials();
  const resolvedEnvBaseUrl = baseUrl || process.env.ROUTER_LLM_BASE_URL;

  if (provider === 'openai') {
    const key =
      process.env.ROUTER_LLM_API_KEY ||
      process.env.DASHSCOPE_API_KEY ||
      process.env.OPENAI_API_KEY ||
      piCreds?.apiKey;
    if (!key) {
      throw new Error(
        '未设置 OPENAI_API_KEY、DASHSCOPE_API_KEY 或 ROUTER_LLM_API_KEY，请运行 `ra init` 或在设置中配置',
      );
    }
    const resolvedBaseUrl =
      resolvedEnvBaseUrl ||
      (process.env.DASHSCOPE_API_KEY && !process.env.OPENAI_API_KEY
        ? DASHSCOPE_COMPATIBLE_BASE_URL
        : undefined) ||
      piCreds?.baseUrl ||
      'https://api.openai.com/v1';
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
    return new GeminiRestClient(key, model || 'gemini-2.5-flash', timeoutMs, resolvedEnvBaseUrl);
  }

  if (provider === 'anthropic') {
    const key = process.env.ROUTER_LLM_API_KEY || process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('未设置 ANTHROPIC_API_KEY 或 ROUTER_LLM_API_KEY');
    return new AnthropicRestClient(
      key,
      model || 'claude-3-5-haiku-latest',
      timeoutMs,
      resolvedEnvBaseUrl,
    );
  }

  if (provider === 'ollama') {
    const resolvedBaseUrl = resolveOllamaBaseUrl(baseUrl);
    const key = process.env.OLLAMA_API_KEY || 'ollama';
    return new OpenAiCompatibleClient(
      key,
      resolvedBaseUrl,
      model || 'qwen2.5:7b',
      timeoutMs,
      thinking,
      'ollama',
    );
  }

  if (provider === 'pi') {
    return new PiStatelessClient(
      config.pi.binary,
      model || config.pi.model,
      thinking ?? config.pi.thinking,
      timeoutMs,
    );
  }

  // auto 自动选择优先级：
  // 自定义 OpenAI-compatible -> DashScope -> Gemini -> OpenAI -> Anthropic -> 本机 ~/.pi/agent 任意凭据 -> pi CLI 兜底
  const customOpenAiKey = process.env.ROUTER_LLM_API_KEY || process.env.DASHSCOPE_API_KEY;
  if (customOpenAiKey && resolvedEnvBaseUrl) {
    return new OpenAiCompatibleClient(
      customOpenAiKey,
      resolvedEnvBaseUrl,
      resolveDefaultOpenAiModel(resolvedEnvBaseUrl, model),
      timeoutMs,
      thinking,
    );
  }
  if (process.env.DASHSCOPE_API_KEY) {
    return new OpenAiCompatibleClient(
      process.env.DASHSCOPE_API_KEY,
      DASHSCOPE_COMPATIBLE_BASE_URL,
      resolveDefaultOpenAiModel(DASHSCOPE_COMPATIBLE_BASE_URL, model),
      timeoutMs,
      thinking,
    );
  }
  if (process.env.GEMINI_API_KEY) {
    return new GeminiRestClient(
      process.env.GEMINI_API_KEY,
      model || 'gemini-2.5-flash',
      timeoutMs,
      resolvedEnvBaseUrl,
    );
  }
  if (process.env.OPENAI_API_KEY) {
    const resolvedBaseUrl = resolvedEnvBaseUrl || 'https://api.openai.com/v1';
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
      resolvedEnvBaseUrl,
    );
  }
  if (piCreds?.apiKey) {
    const pLower = piCreds.provider.toLowerCase();
    if (pLower.includes('google') || pLower.includes('gemini')) {
      return new GeminiRestClient(
        piCreds.apiKey,
        model || 'gemini-2.5-flash',
        timeoutMs,
        resolvedEnvBaseUrl ?? piCreds.baseUrl ?? undefined,
      );
    }
    if (pLower.includes('anthropic') || pLower.includes('claude')) {
      return new AnthropicRestClient(
        piCreds.apiKey,
        model || 'claude-3-5-haiku-latest',
        timeoutMs,
        resolvedEnvBaseUrl ?? piCreds.baseUrl ?? undefined,
      );
    }
    if (piCreds.baseUrl) {
      return new OpenAiCompatibleClient(
        piCreds.apiKey,
        piCreds.baseUrl,
        resolveDefaultOpenAiModel(piCreds.baseUrl, model),
        timeoutMs,
        thinking,
      );
    }
  }

  return new PiStatelessClient(
    config.pi.binary,
    model || config.pi.model,
    thinking ?? config.pi.thinking,
    timeoutMs,
  );
}

export async function probeRouterLlm(
  client: RouterLlmClient,
): Promise<{ ok: boolean; latencyMs: number; label: string; detail: string }> {
  const start = Date.now();
  try {
    const res = await client.completeJson(
      'You are a connectivity check endpoint. Return ONLY valid JSON {"ok": true}.',
      'ping',
    );
    const latencyMs = Date.now() - start;
    const ok = Boolean(res && typeof res === 'object');
    return {
      ok,
      latencyMs,
      label: client.label,
      detail: ok ? `连接成功 (${latencyMs}ms)` : '返回结构异常',
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    return {
      ok: false,
      latencyMs,
      label: client.label,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
