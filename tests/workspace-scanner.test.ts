import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppConfigSchema } from '../src/config/config.js';
import { scanWorkspaces } from '../src/discovery/workspace-scanner.js';
import { openDatabase } from '../src/store/db.js';
import { SessionRepo } from '../src/store/session-repo.js';
import { WorkspaceRepo } from '../src/store/workspace-repo.js';

describe('workspace-scanner', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('profiles user-selected workspaces (including plain dirs), honors TTL cache, and keeps existing IDs stable', () => {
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

    // 4. 用户显式选择的无特征文件普通目录（应直接纳入）；未选择的 sibling 目录应忽略
    const plainSelected = path.join(root, 'plain-notes');
    fs.mkdirSync(plainSelected, { recursive: true });

    const unselectedProj = path.join(root, 'unselected-service');
    fs.mkdirSync(unselectedProj, { recursive: true });
    fs.writeFileSync(path.join(unselectedProj, 'go.mod'), 'module example.com/unselected\n');

    const db = openDatabase(':memory:');
    const repo = new WorkspaceRepo(db);
    const sessRepo = new SessionRepo(db);
    const config = AppConfigSchema.parse({
      workspaces: [projA, projB, projHtml, plainSelected],
      routing: { scanCacheTtlMs: 60_000 },
    });

    const t0 = new Date('2026-11-27T10:00:00.000Z');
    const results = scanWorkspaces(config, repo, { now: t0 });

    expect(results.map((w) => w.id).sort()).toEqual([
      'api-fingerprint-console',
      'data-pipeline',
      'noisy-readme',
      'plain-notes',
    ]);
    expect(results.map((w) => w.id)).not.toContain('unselected-service');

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

    // 创建绑定到 plain-notes 的会话，用于验证后续新增同名目录时不会触发级联删除
    const existingSession = sessRepo.create({
      workspaceId: 'plain-notes',
      title: '保留的会话',
    });

    // TTL 缓存命中：即使配置里新增了工作区，未过期且未 force 时命中缓存
    const projC = path.join(root, 'new-service');
    fs.mkdirSync(projC, { recursive: true });
    fs.writeFileSync(path.join(projC, 'go.mod'), 'module example.com/new\n');
    const duplicateNameDir = path.join(root, 'nested', 'plain-notes');
    fs.mkdirSync(duplicateNameDir, { recursive: true });

    config.workspaces.push(projC, duplicateNameDir);

    const cached = scanWorkspaces(config, repo, { now: new Date(t0.getTime() + 10_000) });
    expect(cached).toHaveLength(4);

    // force 刷新后纳入新增目录，同时保留原有 plain-notes 的 ID 与关联会话
    const refreshed = scanWorkspaces(config, repo, {
      force: true,
      now: new Date(t0.getTime() + 10_000),
    });
    expect(refreshed.map((w) => w.id)).toEqual(
      expect.arrayContaining(['new-service', 'plain-notes', 'nested/plain-notes']),
    );
    expect(sessRepo.getById(existingSession.id)?.workspaceId).toBe('plain-notes');

    db.close();
  });
});
