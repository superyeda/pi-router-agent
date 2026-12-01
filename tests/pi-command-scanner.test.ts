import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  mergePiCommands,
  parseMarkdownFrontmatter,
  scanLocalPiCommands,
} from '../src/discovery/pi-command-scanner.js';

describe('pi-command-scanner', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses single-line and multiline yaml frontmatter', () => {
    const content = [
      '---',
      'name: pdf-tools',
      'description: >',
      '  Extract text and tables',
      '  from PDF files.',
      'argument-hint: "[file]"',
      '---',
      'Body content here.',
    ].join('\n');

    const parsed = parseMarkdownFrontmatter(content);
    expect(parsed.meta.name).toBe('pdf-tools');
    expect(parsed.meta.description).toBe('Extract text and tables from PDF files.');
    expect(parsed.meta.argumentHint).toBe('[file]');
    expect(parsed.body).toContain('Body content here.');
  });

  it('scans project and user skills & prompts and deduplicates preferring project/primary', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ra-pi-scan-'));
    tmpDirs.push(root);

    const homeDir = path.join(root, 'home');
    const piAgentDir = path.join(homeDir, '.pi', 'agent');
    const wsDir = path.join(root, 'repo');

    fs.mkdirSync(path.join(homeDir, '.agents', 'skills', 'grill-me'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.agents', 'skills', 'grill-me', 'SKILL.md'),
      '---\nname: grill-me\ndescription: Global grill skill\n---\nPrompt body',
    );

    // 缺少 description 的无效技能应被跳过
    fs.mkdirSync(path.join(homeDir, '.agents', 'skills', 'broken'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.agents', 'skills', 'broken', 'SKILL.md'),
      '---\nname: broken\n---\nNo desc',
    );

    // 项目级同名技能应覆盖用户级
    fs.mkdirSync(path.join(wsDir, '.agents', 'skills', 'grill-me'), { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, '.agents', 'skills', 'grill-me', 'SKILL.md'),
      '---\nname: grill-me\ndescription: Project grill skill\n---\nOverride body',
    );

    fs.mkdirSync(path.join(wsDir, '.pi', 'prompts'), { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, '.pi', 'prompts', 'review.md'),
      '---\ndescription: Review staged changes\nargument-hint: "[focus]"\n---\nReview now.',
    );

    const scanned = scanLocalPiCommands(wsDir, {
      includeBuiltins: true,
      homeDir,
      piAgentDir,
    });

    const grill = scanned.find((c) => c.name === 'skill:grill-me');
    expect(grill?.scope).toBe('project');
    expect(grill?.description).toBe('Project grill skill');
    expect(scanned.some((c) => c.name === 'skill:broken')).toBe(false);
    expect(scanned.find((c) => c.name === 'review')?.source).toBe('prompt');
    expect(scanned.some((c) => c.name === 'compact' && c.source === 'builtin')).toBe(true);

    const merged = mergePiCommands(
      [{ name: 'mcp', command: '/mcp', description: 'MCP tool', source: 'extension' }],
      scanned,
      false,
    );
    expect(merged[0]?.name).toBe('mcp');
  });
});
