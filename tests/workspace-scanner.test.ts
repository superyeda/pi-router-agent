import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppConfigSchema } from '../src/config/config.js';
import { scanWorkspaces } from '../src/discovery/workspace-scanner.js';
import { openDatabase } from '../src/store/db.js';
import { WorkspaceRepo } from '../src/store/workspace-repo.js';

describe('workspace-scanner', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('discovers projects, extracts package/git signals, and honors TTL cache', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-scan-'));
    tmpDirs.push(root);

    // 1. Node/TS + Git 项目
    const projA = path.join(root, 'api-fingerprint-console');
    fs.mkdirSync(path.join(projA, 'src', 'auth'), { recursive: true });
    fs.writeFileSync(
      path.join(projA, 'package.json'),
      JSON.stringify({
        name: '@team/fingerprint-console',
        description: 'Console for managing API fingerprints',
        dependencies: { react: '^19.0.0' },
        devDependencies: { typescript: '^5.8.0' },
      }),
    );
    fs.writeFileSync(path.join(projA, 'src', 'auth', 'token.ts'), 'export const x = 1;\n');
    execFileSync('git', ['init', '-b', 'feat/auth-fix'], { cwd: projA, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: projA });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: projA });
    execFileSync('git', ['add', '.'], { cwd: projA });
    execFileSync('git', ['commit', '-m', 'fix token refresh bug'], { cwd: projA, stdio: 'ignore' });

    // 2. Python 项目
    const projB = path.join(root, 'data-pipeline');
    fs.mkdirSync(projB, { recursive: true });
    fs.writeFileSync(
      path.join(projB, 'pyproject.toml'),
      '[project]\nname = "data-pipeline"\ndescription = "ETL pipeline with FastAPI"\n',
    );

    // 3. 含 HTML/Markdown 噪声的 README 项目
    const projHtml = path.join(root, 'noisy-readme');
    fs.mkdirSync(projHtml, { recursive: true });
    fs.writeFileSync(
      path.join(projHtml, 'README.md'),
      '<div align="center">\n# Demo App\n**Clean description** with [link](https://example.com)\n```bash\necho hi\n```\n</div>\n',
    );

    // 4. 非项目空目录（应忽略）
    fs.mkdirSync(path.join(root, 'empty-scratch'), { recursive: true });

    const db = openDatabase(':memory:');
    const repo = new WorkspaceRepo(db);
    const config = AppConfigSchema.parse({
      workspaceRoots: [root],
      routing: { scanCacheTtlMs: 60_000 },
    });

    const t0 = new Date('2026-11-27T10:00:00.000Z');
    const results = scanWorkspaces(config, repo, { now: t0 });

    expect(results.map((w) => w.id).sort()).toEqual([
      'api-fingerprint-console',
      'data-pipeline',
      'noisy-readme',
    ]);

    const wsNoisy = results.find((w) => w.id === 'noisy-readme')!;
    expect(wsNoisy.description).toContain('Clean description with link');
    expect(wsNoisy.description).not.toContain('<div');
    expect(wsNoisy.description).not.toContain('echo hi');

    const wsA = results.find((w) => w.id === 'api-fingerprint-console')!;
    expect(wsA.description).toContain('API fingerprints');
    expect(wsA.techStack).toEqual(expect.arrayContaining(['Node.js', 'TypeScript', 'React']));
    expect(wsA.aliases).toContain('fingerprint');
    expect(wsA.gitBranch).toBe('feat/auth-fix');
    expect(wsA.recentCommits).toContain('fix token refresh bug');
    expect(wsA.recentPaths).toContain('src/auth');

    const wsB = results.find((w) => w.id === 'data-pipeline')!;
    expect(wsB.techStack).toEqual(expect.arrayContaining(['Python', 'FastAPI']));

    // TTL 缓存命中：即使新增目录，未过期时不重新扫描
    const projC = path.join(root, 'new-service');
    fs.mkdirSync(projC, { recursive: true });
    fs.writeFileSync(path.join(projC, 'go.mod'), 'module example.com/new\n');

    const cached = scanWorkspaces(config, repo, { now: new Date(t0.getTime() + 10_000) });
    expect(cached).toHaveLength(3);

    // force 刷新后发现新目录
    const refreshed = scanWorkspaces(config, repo, {
      force: true,
      now: new Date(t0.getTime() + 10_000),
    });
    expect(refreshed.map((w) => w.id)).toContain('new-service');

    db.close();
  });
});
