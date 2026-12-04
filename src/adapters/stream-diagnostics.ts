const ANSI_ESCAPE_RE = /\u001b\[[0-9;]*[a-zA-Z]/g;
const AUTH_PROMPT_RE =
  /opening authentication|do you want to continue|please (?:log ?in|sign ?in|authenticate)|not logged in|authentication required|invalid api key|api key.*(?:missing|required|not set)|oauth|sign in with google/i;

/**
 * 从未知错误对象中提取可读错误文案。
 */
export function extractErrorMessage(error: unknown, fallback = ''): string {
  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    for (const key of ['message', 'detail', 'error']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
  }
  return fallback;
}

/**
 * 收集非 JSON 控制台输出行，清洗 ANSI 控制符并限制最大条数与长度。
 */
export function collectNonJsonLine(lines: string[], rawLine: string, maxLines = 12): void {
  if (lines.length >= maxLines) return;
  const cleaned = rawLine.replace(ANSI_ESCAPE_RE, '').trim();
  if (!cleaned) return;
  lines.push(cleaned.length > 240 ? `${cleaned.slice(0, 240)}…` : cleaned);
}

/**
 * 将未返回有效 JSONL 事件的 CLI 输出格式化为明确的诊断报错。
 */
export function formatInvalidStreamError(opts: {
  agentLabel: string;
  loginHint: string;
  nonJsonLines: string[];
  stderr: string;
}): string {
  const parts = [opts.nonJsonLines.join(' | ').trim(), opts.stderr.trim()].filter(Boolean);
  const rawText = parts.join(' | ').trim();
  const snippet = rawText.length > 280 ? `${rawText.slice(0, 280)}…` : rawText;

  if (snippet && AUTH_PROMPT_RE.test(rawText)) {
    return `${opts.agentLabel} 需要先完成登录认证（输出：${snippet}）。${opts.loginHint}`;
  }
  if (snippet) {
    return `${opts.agentLabel} 未返回有效的流式 JSON 响应（输出：${snippet}）。${opts.loginHint}`;
  }
  return `${opts.agentLabel} 未返回任何有效输出。${opts.loginHint}`;
}
