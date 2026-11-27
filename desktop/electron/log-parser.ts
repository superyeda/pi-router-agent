import fs from 'node:fs';
import type { ParsedJobLog, ToolStep } from '../shared/ipc-types.js';

const TOOL_START_RE = /^▸ \[([^\]]+)\]\s*(.*)$/;
const TOOL_FAIL_RE = /^✗ \[([^\]]+)\]\s*failed$/;
const HEADER_RE = /^=== Job .+ ===$/;
const COMPLETED_RE = /^=== (Completed|Failed) \((\d+)ms\)(?:: (.*))? ===$/;

/**
 * 将 JobManager 写入的纯文本日志文件解析为结构化的工具时间线与 Markdown 正文，
 * 保证重启桌面端后历史任务依然具备极佳的可读性。
 */
export function parseJobLogText(jobId: string, raw: string, fallbackPrompt = ''): ParsedJobLog {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let prompt = fallbackPrompt;
  const tools: ToolStep[] = [];
  const replyLines: string[] = [];
  let completedBanner: string | undefined;
  let inHeader = true;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';

    if (inHeader) {
      if (HEADER_RE.test(line)) continue;
      if (line.startsWith('Prompt: ')) {
        prompt = line.slice('Prompt: '.length).trim();
        continue;
      }
      if (line.trim() === '') {
        inHeader = false;
        continue;
      }
      inHeader = false;
    }

    const doneMatch = line.match(COMPLETED_RE);
    if (doneMatch) {
      completedBanner = line.replace(/^===\s*|\s*===$/g, '');
      continue;
    }

    const startMatch = line.match(TOOL_START_RE);
    if (startMatch) {
      const toolName = startMatch[1] ?? 'tool';
      const summary = startMatch[2] ?? '';
      tools.push({
        id: `${jobId}-t-${tools.length + 1}`,
        toolName,
        summary,
        status: 'done',
        startedAt: '',
      });
      continue;
    }

    const failMatch = line.match(TOOL_FAIL_RE);
    if (failMatch) {
      const toolName = failMatch[1];
      for (let j = tools.length - 1; j >= 0; j -= 1) {
        if (tools[j]!.toolName === toolName) {
          tools[j]!.status = 'error';
          break;
        }
      }
      continue;
    }

    replyLines.push(line);
  }

  return {
    jobId,
    prompt,
    tools,
    reply: replyLines.join('\n').trim(),
    raw,
    completedBanner,
  };
}

export function readAndParseJobLog(
  jobId: string,
  logPath: string,
  fallbackPrompt = '',
): ParsedJobLog | null {
  if (!logPath || !fs.existsSync(logPath)) return null;
  try {
    const raw = fs.readFileSync(logPath, 'utf-8');
    return parseJobLogText(jobId, raw, fallbackPrompt);
  } catch {
    return null;
  }
}
