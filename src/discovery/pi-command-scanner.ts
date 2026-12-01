import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PI_BUILTIN_RPC_COMMANDS,
  type PiCommandInfo,
} from '../adapters/pi-command-parser.js';

interface FrontmatterMeta {
  name?: string;
  description?: string;
  argumentHint?: string;
}

function stripQuotes(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * 轻量解析 Markdown YAML Frontmatter 中的 name / description / argument-hint。
 * 支持单行与简单多行缩进块（如 description: > 或 |）。
 */
export function parseMarkdownFrontmatter(content: string): {
  meta: FrontmatterMeta;
  body: string;
} {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { meta: {}, body: normalized };
  }

  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return { meta: {}, body: normalized };
  }

  const yamlBlock = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\s*\n/, '');
  const meta: FrontmatterMeta = {};

  const lines = yamlBlock.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const match = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;

    const key = match[1]!.toLowerCase();
    let rawVal = (match[2] ?? '').trim();

    if (rawVal === '|' || rawVal === '>' || rawVal === '|-' || rawVal === '>-') {
      const collected: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1]!)) {
        i += 1;
        collected.push(lines[i]!.trim());
      }
      rawVal = collected.join(' ');
    } else {
      rawVal = stripQuotes(rawVal);
    }

    if (key === 'name' && rawVal) meta.name = rawVal;
    else if (key === 'description' && rawVal) meta.description = rawVal;
    else if (key === 'argument-hint' && rawVal) meta.argumentHint = rawVal;
  }

  return { meta, body };
}

function collectSkillFiles(rootDir: string, maxDepth = 4): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const results: string[] = [];

  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    // 优先检测当前目录是否有 SKILL.md
    for (const entry of entries) {
      if ((entry.isFile() || entry.isSymbolicLink()) && entry.name === 'SKILL.md') {
        results.push(path.join(dir, entry.name));
      }
    }

    if (depth >= maxDepth) return;
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(fullPath).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (isDir) {
        walk(fullPath, depth + 1);
      }
    }
  };

  walk(rootDir, 0);
  return results;
}

function scanSkillDir(
  dir: string,
  scope: 'user' | 'project',
): PiCommandInfo[] {
  const files = collectSkillFiles(dir);
  const items: PiCommandInfo[] = [];

  for (const filePath of files) {
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf-8');
    } catch {
      continue;
    }
    const { meta } = parseMarkdownFrontmatter(content);
    // 与 Pi 规范一致：缺少 description 的 SKILL.md 视为无效技能
    if (!meta.description) continue;

    const skillName = (meta.name || path.basename(path.dirname(filePath))).trim();
    if (!skillName) continue;

    items.push({
      name: `skill:${skillName}`,
      command: `/skill:${skillName}`,
      description: meta.description,
      source: 'skill',
      scope,
      ...(meta.argumentHint ? { argumentHint: meta.argumentHint } : {}),
      path: filePath,
    });
  }

  return items;
}

function scanPromptDir(
  dir: string,
  scope: 'user' | 'project',
): PiCommandInfo[] {
  if (!fs.existsSync(dir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const items: PiCommandInfo[] = [];
  for (const entry of entries) {
    if (!entry.name.endsWith('.md')) continue;
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;

    const filePath = path.join(dir, entry.name);
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf-8');
    } catch {
      continue;
    }

    const { meta, body } = parseMarkdownFrontmatter(content);
    const tplName = entry.name.slice(0, -3).trim();
    if (!tplName) continue;

    const firstNonEmptyLine =
      body
        .split('\n')
        .map((l) => l.trim())
        .find((l) => Boolean(l) && !l.startsWith('#')) ?? '';

    const description = meta.description || firstNonEmptyLine || `Prompt 模板 ${tplName}`;

    items.push({
      name: tplName,
      command: `/${tplName}`,
      description,
      source: 'prompt',
      scope,
      ...(meta.argumentHint ? { argumentHint: meta.argumentHint } : {}),
      path: filePath,
    });
  }

  return items;
}

/**
 * 合并多来源的 Pi 命令列表并按 command/name 去重（前面的来源优先级更高）。
 */
export function mergePiCommands(
  primary: PiCommandInfo[],
  fallback: PiCommandInfo[] = [],
  includeBuiltins = true,
): PiCommandInfo[] {
  const seen = new Set<string>();
  const merged: PiCommandInfo[] = [];

  const pushUnique = (cmd: PiCommandInfo) => {
    const key = cmd.name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(cmd);
  };

  for (const item of primary) pushUnique(item);
  for (const item of fallback) pushUnique(item);
  if (includeBuiltins) {
    for (const item of PI_BUILTIN_RPC_COMMANDS) pushUnique(item);
  }

  return merged;
}

/**
 * 毫秒级本地扫描用户全局与指定工作区下的 Pi Skills 与 Prompt Templates。
 */
export function scanLocalPiCommands(
  workspacePath?: string,
  options?: { includeBuiltins?: boolean; homeDir?: string; piAgentDir?: string },
): PiCommandInfo[] {
  const homeDir = options?.homeDir ?? os.homedir();
  const piAgentDir =
    options?.piAgentDir ??
    process.env.PI_CODING_AGENT_DIR ??
    path.join(homeDir, '.pi', 'agent');

  const discovered: PiCommandInfo[] = [];

  // 若指定了工作区，项目级资源优先
  if (workspacePath) {
    discovered.push(
      ...scanSkillDir(path.join(workspacePath, '.pi', 'skills'), 'project'),
      ...scanSkillDir(path.join(workspacePath, '.agents', 'skills'), 'project'),
      ...scanPromptDir(path.join(workspacePath, '.pi', 'prompts'), 'project'),
    );
  }

  // 用户全局资源
  discovered.push(
    ...scanSkillDir(path.join(piAgentDir, 'skills'), 'user'),
    ...scanSkillDir(path.join(homeDir, '.agents', 'skills'), 'user'),
    ...scanPromptDir(path.join(piAgentDir, 'prompts'), 'user'),
  );

  return mergePiCommands(discovered, [], options?.includeBuiltins ?? true);
}
