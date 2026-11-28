import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type AppConfig, normalizeWorkspacePath } from '../config/config.js';
import type { WorkspaceProfile, WorkspaceRepo } from '../store/workspace-repo.js';

export interface DiscoveredWorkspaceRepo {
  path: string;
  name: string;
  techStack: string[];
  isGit: boolean;
}

const SCAN_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'target',
  'vendor',
  '.venv',
  '__pycache__',
]);

const PROJECT_MARKERS = [
  '.git',
  'package.json',
  'pyproject.toml',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
];

const GENERIC_ALIAS_STOPWORDS = new Set([
  'app',
  'web',
  'api',
  'cli',
  'src',
  'tool',
  'tools',
  'demo',
  'test',
  'project',
  'service',
  'server',
  'client',
]);

function deriveAliases(dirName: string, pkgName?: string): string[] {
  const candidates = new Set<string>();
  const addTokens = (raw: string) => {
    const cleaned = raw.replace(/^@[^/]+\//, '').trim();
    if (!cleaned) return;
    candidates.add(cleaned.toLowerCase());
    const parts = cleaned
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .toLowerCase()
      .split(/[-_\s]+/)
      .filter((p) => p.length >= 3 && !GENERIC_ALIAS_STOPWORDS.has(p));
    for (const part of parts) {
      candidates.add(part);
    }
  };

  addTokens(dirName);
  if (pkgName) addTokens(pkgName);
  candidates.delete(dirName.toLowerCase());
  return Array.from(candidates).slice(0, 8);
}

function readPackageMeta(dirPath: string): {
  pkgName?: string;
  description?: string;
  techStack: string[];
} {
  const techStack = new Set<string>();
  let pkgName: string | undefined;
  let description: string | undefined;

  const pkgPath = path.join(dirPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    techStack.add('Node.js');
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
        name?: string;
        description?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (typeof pkg.name === 'string') pkgName = pkg.name;
      if (typeof pkg.description === 'string' && pkg.description.trim()) {
        description = pkg.description.trim();
      }
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if ('typescript' in deps || fs.existsSync(path.join(dirPath, 'tsconfig.json'))) {
        techStack.add('TypeScript');
      }
      if ('next' in deps) techStack.add('Next.js');
      else if ('react' in deps) techStack.add('React');
      if ('vue' in deps) techStack.add('Vue');
      if ('vite' in deps) techStack.add('Vite');
      if ('tailwindcss' in deps) techStack.add('TailwindCSS');
      if ('express' in deps || 'fastify' in deps || 'hono' in deps) {
        techStack.add('Backend API');
      }
    } catch {
      // 忽略损坏的 package.json，避免阻塞扫描
    }
  }

  const pyprojectPath = path.join(dirPath, 'pyproject.toml');
  if (fs.existsSync(pyprojectPath)) {
    techStack.add('Python');
    try {
      const content = fs.readFileSync(pyprojectPath, 'utf-8');
      if (!description) {
        const match = content.match(/^\s*description\s*=\s*["']([^"']+)["']/m);
        if (match?.[1]) description = match[1].trim();
      }
      if (/fastapi/i.test(content)) techStack.add('FastAPI');
      if (/django/i.test(content)) techStack.add('Django');
    } catch {
      // ignore
    }
  }

  if (fs.existsSync(path.join(dirPath, 'go.mod'))) techStack.add('Go');
  if (fs.existsSync(path.join(dirPath, 'Cargo.toml'))) techStack.add('Rust');
  if (fs.existsSync(path.join(dirPath, 'pom.xml')) || fs.existsSync(path.join(dirPath, 'build.gradle')) || fs.existsSync(path.join(dirPath, 'build.gradle.kts'))) {
    techStack.add('Java');
  }

  return { pkgName, description, techStack: Array.from(techStack) };
}

/**
 * 扫描父目录下的项目/Git 仓库候选，不深入已命中的仓库子目录。
 */
export function discoverGitReposInDir(
  parentDir: string,
  maxDepth = 2,
): DiscoveredWorkspaceRepo[] {
  const root = normalizeWorkspacePath(parentDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`目录不存在或不是有效文件夹: ${root}`);
  }

  const results: DiscoveredWorkspaceRepo[] = [];

  const walk = (dirPath: string, depth: number) => {
    const isGit = fs.existsSync(path.join(dirPath, '.git'));
    const hasMarker = PROJECT_MARKERS.some((marker) => fs.existsSync(path.join(dirPath, marker)));

    if (depth > 0 && hasMarker) {
      const meta = readPackageMeta(dirPath);
      results.push({
        path: dirPath,
        name: path.basename(dirPath),
        techStack: meta.techStack,
        isGit,
      });
      return;
    }

    if (depth >= maxDepth) return;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || SCAN_SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dirPath, entry.name), depth + 1);
    }
  };

  walk(root, 0);

  // 若根目录本身就是一个项目且没有发现子项目，也将其返回
  if (
    results.length === 0 &&
    PROJECT_MARKERS.some((marker) => fs.existsSync(path.join(root, marker)))
  ) {
    const meta = readPackageMeta(root);
    results.push({
      path: root,
      name: path.basename(root),
      techStack: meta.techStack,
      isGit: fs.existsSync(path.join(root, '.git')),
    });
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

function readReadmeSnippet(dirPath: string): string {
  for (const file of ['README.md', 'readme.md']) {
    const readmePath = path.join(dirPath, file);
    if (!fs.existsSync(readmePath)) continue;
    try {
      const text = fs.readFileSync(readmePath, 'utf-8').slice(0, 2500);
      const withoutCodeBlocks = text.replace(/```[\s\S]*?```/g, ' ');
      const lines = withoutCodeBlocks
        .split(/\r?\n/)
        .map((line) =>
          line
            .replace(/<[^>]+>/g, ' ')
            .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
            .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
            .replace(/^#+\s*/, '')
            .replace(/[*_`]/g, '')
            .trim(),
        )
        .filter((line) => line.length >= 2);
      const cleaned = lines.join(' — ').replace(/\s+/g, ' ').trim();
      return cleaned.slice(0, 200);
    } catch {
      return '';
    }
  }
  return '';
}

function runGitSafe(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1500,
    }).trim();
  } catch {
    return '';
  }
}

function extractPathPrefix(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 1) return normalized;
  return parts.slice(0, Math.min(2, parts.length)).join('/');
}

function readGitSignals(dirPath: string): {
  gitBranch: string;
  recentCommits: string[];
  recentPaths: string[];
} {
  if (!fs.existsSync(path.join(dirPath, '.git'))) {
    return { gitBranch: '', recentCommits: [], recentPaths: [] };
  }

  const gitBranch = runGitSafe(dirPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const logRaw = runGitSafe(dirPath, [
    'log',
    '-n',
    '5',
    '--since=14 days ago',
    '--pretty=format:%s',
  ]);
  const recentCommits = logRaw
    ? logRaw
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5)
    : [];

  const pathSet = new Set<string>();
  const statusRaw = runGitSafe(dirPath, ['status', '--porcelain']);
  if (statusRaw) {
    for (const line of statusRaw.split('\n')) {
      const filePart = line.slice(3).trim();
      if (filePart) pathSet.add(extractPathPrefix(filePart));
    }
  }

  const recentFilesRaw = runGitSafe(dirPath, [
    'log',
    '-n',
    '5',
    '--name-only',
    '--pretty=format:',
  ]);
  if (recentFilesRaw) {
    for (const line of recentFilesRaw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) pathSet.add(extractPathPrefix(trimmed));
    }
  }

  return {
    gitBranch,
    recentCommits,
    recentPaths: Array.from(pathSet).slice(0, 10),
  };
}

export function profileWorkspaceDirectory(
  dirPath: string,
  id: string,
  now = new Date().toISOString(),
): WorkspaceProfile {
  const absPath = path.resolve(dirPath);
  const name = path.basename(absPath);
  const stat = fs.statSync(absPath);

  const meta = readPackageMeta(absPath);
  const description = meta.description || readReadmeSnippet(absPath);
  const git = readGitSignals(absPath);

  return {
    id,
    name,
    path: absPath,
    aliases: deriveAliases(name, meta.pkgName),
    description: description.slice(0, 200),
    techStack: meta.techStack,
    gitBranch: git.gitBranch,
    recentCommits: git.recentCommits,
    recentPaths: git.recentPaths,
    lastModifiedAt: stat.mtime.toISOString(),
    scannedAt: now,
  };
}

export function resolveConfiguredWorkspacePaths(config: AppConfig): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const rawPath of config.workspaces) {
    const absPath = normalizeWorkspacePath(rawPath);
    if (seen.has(absPath)) continue;
    try {
      if (fs.existsSync(absPath) && fs.statSync(absPath).isDirectory()) {
        seen.add(absPath);
        result.push(absPath);
      }
    } catch {
      // 忽略无法访问的路径
    }
  }

  return result;
}

/**
 * 分配稳定且唯一的 workspace ID：
 * 1. 已存在于数据库中的工作区路径直接复用原有 ID，防止触发 sessions 表 ON DELETE CASCADE 误删历史会话；
 * 2. 新增路径优先使用目录名，冲突时退化为 `父目录名/目录名`，仍冲突则追加数字后缀。
 */
function assignStableUniqueIds(
  paths: string[],
  existingByPath: Map<string, WorkspaceProfile>,
): Array<{ id: string; dirPath: string }> {
  const usedIds = new Set<string>();
  const assignedByPath = new Map<string, string>();
  const newPaths: string[] = [];

  for (const dirPath of paths) {
    const existing = existingByPath.get(dirPath);
    if (existing) {
      usedIds.add(existing.id);
      assignedByPath.set(dirPath, existing.id);
    } else {
      newPaths.push(dirPath);
    }
  }

  const newBaseCounts = new Map<string, number>();
  for (const dirPath of newPaths) {
    const base = path.basename(dirPath);
    newBaseCounts.set(base, (newBaseCounts.get(base) ?? 0) + 1);
  }

  for (const dirPath of newPaths) {
    const base = path.basename(dirPath);
    const parent = path.basename(path.dirname(dirPath));
    const preferred =
      !usedIds.has(base) && (newBaseCounts.get(base) ?? 0) <= 1 ? base : `${parent}/${base}`;

    let candidate = preferred;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${preferred}-${suffix}`;
      suffix += 1;
    }

    usedIds.add(candidate);
    assignedByPath.set(dirPath, candidate);
  }

  return paths.map((dirPath) => ({
    id: assignedByPath.get(dirPath)!,
    dirPath,
  }));
}

export function scanWorkspaces(
  config: AppConfig,
  repo: WorkspaceRepo,
  options?: { force?: boolean; now?: Date },
): WorkspaceProfile[] {
  const nowDate = options?.now ?? new Date();
  const force = options?.force ?? false;

  if (!force && config.workspaces.length > 0) {
    const latestScan = repo.getLatestScannedAt();
    if (latestScan) {
      const ageMs = nowDate.getTime() - Date.parse(latestScan);
      if (ageMs >= 0 && ageMs < config.routing.scanCacheTtlMs) {
        const cached = repo.listAll();
        if (cached.length > 0) return cached;
      }
    }
  }

  const paths = resolveConfiguredWorkspacePaths(config);
  const existingByPath = new Map(repo.listAll().map((ws) => [ws.path, ws]));
  const assigned = assignStableUniqueIds(paths, existingByPath);
  const nowIso = nowDate.toISOString();
  const validIds = new Set<string>();

  for (const { id, dirPath } of assigned) {
    const profile = profileWorkspaceDirectory(dirPath, id, nowIso);
    repo.upsert(profile);
    validIds.add(id);
  }

  repo.pruneMissing(validIds);
  return repo.listAll();
}
