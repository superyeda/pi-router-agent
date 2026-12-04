#!/usr/bin/env node
import fs from 'node:fs';
import { createRequire } from 'node:module';
import * as p from '@clack/prompts';
import { Command } from 'commander';
import pc from 'picocolors';
import { detectInstalledAgents } from './adapters/registry.js';
import { createRuntime } from './app/runtime.js';
import { getConfigPath, getDbPath, loadConfig } from './config/config.js';
import { getEnvFilePath } from './config/env-store.js';
import { discoverGitReposInDir } from './discovery/workspace-scanner.js';
import {
  createDecisionClientFromConfig,
  probeDecisionClient,
} from './router/decision-client.js';
import {
  createRouterLlmClient,
  describeRouterLlmResolution,
  probeRouterLlm,
} from './router/llm-client.js';
import { promptClarification, promptFixTarget } from './ui/clarifier.js';
import {
  formatJobTable,
  formatRoutingReceipt,
  formatSessionTable,
  formatWorkspaceTable,
} from './ui/formatter.js';
import { runInitWizard } from './ui/init-wizard.js';
import { createTerminalStreamCallbacks, startRepl } from './ui/repl.js';

const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

function readNewBytes(filePath: string, offset: number): { text: string; nextOffset: number } {
  if (!fs.existsSync(filePath)) return { text: '', nextOffset: offset };
  const stat = fs.statSync(filePath);
  if (stat.size <= offset) return { text: '', nextOffset: offset };
  const fd = fs.openSync(filePath, 'r');
  try {
    const length = stat.size - offset;
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, offset);
    return { text: buf.toString('utf-8'), nextOffset: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

async function main() {
  const program = new Command();

  program
    .name('ra')
    .description('轻量单入口多工作区 Router-Agent（支持 Claude Code / Codex / Antigravity CLI / Pi）')
    .version(version)
    .argument('[prompt...]', '自然语言需求（留空进入输入/输出分离的并发统一入口）')
    .option('-n, --dry-run', '仅展示路由决策与置信度，不实际执行下游 CLI', false)
    .option('-f, --fix', '纠偏并重新派发上一条需求', false)
    .option('-r, --refresh', '强制刷新工作区画像缓存', false)
    .option('-v, --verbose', '展示置信度校准明细', false)
    .action(async (promptParts: string[], opts: {
      dryRun: boolean;
      fix: boolean;
      refresh: boolean;
      verbose: boolean;
    }) => {
      const rt = createRuntime();
      try {
        if (opts.fix) {
          const latest = rt.auditRepo.getLatest();
          if (!latest) {
            console.log(pc.yellow('暂无可纠偏的历史路由记录。'));
            return;
          }
          const workspaces = rt.dispatcher.refreshWorkspaces(opts.refresh);
          const sessions = rt.sessionRepo.listActive({ limit: 20 });
          const picked = await promptFixTarget(latest.prompt, workspaces, sessions);
          if (!picked) {
            console.log(pc.dim('已取消纠偏。'));
            return;
          }
          rt.auditRepo.markFixed(latest.id, {
            workspaceId: picked.workspaceId,
            action: picked.action,
            sessionId: picked.sessionId,
          });
          await rt.dispatcher.executeOnTarget(latest.prompt, picked, {
            onDecision(decision, session, ws) {
              console.log(formatRoutingReceipt(decision, session, ws, opts.verbose));
            },
            streamCallbacks: createTerminalStreamCallbacks(),
          });
          process.stdout.write('\n');
          return;
        }

        const promptText = promptParts.join(' ').trim();
        if (!promptText) {
          await startRepl({
            dispatcher: rt.dispatcher,
            workspaceRepo: rt.workspaceRepo,
            sessionRepo: rt.sessionRepo,
            auditRepo: rt.auditRepo,
            jobRepo: rt.jobRepo,
            adapter: rt.adapter,
            adapters: rt.adapters,
            verbose: opts.verbose,
          });
          return;
        }

        const outcome = await rt.dispatcher.dispatch(promptText, {
          dryRun: opts.dryRun,
          forceRefreshWorkspaces: opts.refresh,
          verbose: opts.verbose,
          clarify: (decision, workspaces) => promptClarification(decision, workspaces),
          onDecision(decision, session, ws) {
            console.log(formatRoutingReceipt(decision, session, ws, opts.verbose));
          },
          streamCallbacks: createTerminalStreamCallbacks(),
        });

        if (opts.dryRun && outcome.decision.needsClarification) {
          console.log(
            pc.yellow(
              `[dry-run] 触发歧义确认 (${outcome.decision.confidence.toFixed(2)} · ${outcome.decision.reason})`,
            ),
          );
          console.log(pc.dim(`  校准明细: ${outcome.decision.confidenceBreakdown}`));
          for (const c of outcome.decision.candidates) {
            console.log(`  - ${c.label}`);
          }
        } else if (!outcome.cancelled && !opts.dryRun) {
          process.stdout.write('\n');
        }
      } finally {
        rt.close();
      }
    });

  program
    .command('ls')
    .description('列出当前活跃 Session 状态卡')
    .option('-a, --all', '包含已归档会话', false)
    .action((opts: { all: boolean }) => {
      const rt = createRuntime();
      try {
        const list = rt.sessionRepo.listActive({ includeArchived: opts.all, limit: 50 });
        console.log(formatSessionTable(list));
      } finally {
        rt.close();
      }
    });

  program
    .command('jobs')
    .description('列出后台派发任务状态')
    .option('-l, --limit <n>', '展示条数', '20')
    .action((opts: { limit: string }) => {
      const rt = createRuntime();
      try {
        const limit = Math.max(1, Number.parseInt(opts.limit, 10) || 20);
        console.log(formatJobTable(rt.jobRepo.listRecent(limit)));
      } finally {
        rt.close();
      }
    });

  program
    .command('show [target]')
    .description('查看指定任务(j01)或会话(s01)的完整输出日志（默认最近一条）')
    .action((target?: string) => {
      const rt = createRuntime();
      try {
        const clean = target?.replace(/^#/, '');
        const job = clean
          ? rt.jobRepo.getById(clean) ?? rt.jobRepo.getLatestForSession(clean)
          : rt.jobRepo.getLatest();
        if (!job) {
          console.log(pc.yellow('未找到匹配的任务记录。'));
          return;
        }
        if (!fs.existsSync(job.logPath)) {
          console.error(pc.yellow(`日志文件不存在: ${job.logPath}`));
          process.exitCode = 1;
          return;
        }
        console.log(
          pc.bold(pc.cyan(`─── ${job.id} | #${job.sessionId} (${job.workspaceId}) [${job.status}] ───`)),
        );
        console.log(fs.readFileSync(job.logPath, 'utf-8'));
      } finally {
        rt.close();
      }
    });

  program
    .command('watch [target]')
    .description('独立输出监视窗口：实时追踪全部后台任务或指定 job/session 日志')
    .action(async (target?: string) => {
      const rt = createRuntime();
      const offsets = new Map<string, number>();
      const seenStatus = new Map<string, string>();
      const cleanTarget = target?.replace(/^#/, '').toLowerCase();

      console.log(
        pc.bold(
          pc.cyan(
            cleanTarget
              ? `Router-Agent 独立输出监视器（跟踪 ${cleanTarget}，Ctrl+C 退出）`
              : 'Router-Agent 独立输出监视器（实时跟踪所有后台任务，Ctrl+C 退出）',
          ),
        ),
      );

      const poll = () => {
        const jobs = rt.jobRepo.listRecent(20).reverse();
        const filtered = cleanTarget
          ? jobs.filter(
              (j) =>
                j.id.toLowerCase() === cleanTarget || j.sessionId.toLowerCase() === cleanTarget,
            )
          : jobs;

        for (const job of filtered) {
          const prevStatus = seenStatus.get(job.id);
          if (prevStatus !== job.status) {
            seenStatus.set(job.id, job.status);
            if (prevStatus !== undefined || job.status === 'running' || job.status === 'queued') {
              console.log(
                pc.bold(
                  pc.blue(`\n[${job.id} | #${job.sessionId} ${job.workspaceId}] 状态 -> ${job.status}`),
                ),
              );
            }
          }

          if (!offsets.has(job.id)) {
            const shouldSkipOld =
              !cleanTarget && (job.status === 'completed' || job.status === 'failed');
            const initialSize =
              shouldSkipOld && fs.existsSync(job.logPath) ? fs.statSync(job.logPath).size : 0;
            offsets.set(job.id, initialSize);
          }

          const { text, nextOffset } = readNewBytes(job.logPath, offsets.get(job.id) ?? 0);
          if (text) {
            offsets.set(job.id, nextOffset);
            process.stdout.write(text);
          }
        }
      };

      poll();
      const timer = setInterval(poll, 400);

      await new Promise<void>((resolve) => {
        const stop = () => {
          clearInterval(timer);
          rt.close();
          process.stdout.write('\n');
          resolve();
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
    });

  const wsCommand = program
    .command('workspaces')
    .alias('ws')
    .description('管理与查看已添加的工作区画像')
    .option('-r, --refresh', '强制重新扫描磁盘与 Git 状态', false)
    .action((opts: { refresh: boolean }) => {
      const rt = createRuntime();
      try {
        const list = rt.dispatcher.refreshWorkspaces(opts.refresh);
        console.log(formatWorkspaceTable(list));
      } finally {
        rt.close();
      }
    });

  wsCommand
    .command('add [paths...]')
    .description('添加一个或多个本地目录为工作区（不传路径时默认当前目录）')
    .action((paths: string[]) => {
      const targets = paths.length > 0 ? paths : [process.cwd()];
      const rt = createRuntime();
      try {
        const res = rt.dispatcher.addWorkspaces(targets);
        for (const ws of res.added) {
          console.log(pc.green(`+ 已添加工作区 ${pc.bold(ws.id)} (${ws.path})`));
        }
        for (const skippedPath of res.skipped) {
          console.log(pc.dim(`= 已存在，已跳过: ${skippedPath}`));
        }
      } finally {
        rt.close();
      }
    });

  wsCommand
    .command('scan [parentDir]')
    .description('扫描指定父目录下的 Git/代码项目并批量导入为工作区')
    .option('-a, --all', '自动添加全部扫描到的项目（非交互模式）', false)
    .action(async (parentDir: string | undefined, opts: { all: boolean }) => {
      const targetDir = parentDir || process.cwd();
      const candidates = discoverGitReposInDir(targetDir, 2);
      if (candidates.length === 0) {
        console.log(pc.yellow(`在 ${targetDir} 下未发现项目或 Git 仓库。`));
        return;
      }

      let selectedPaths: string[];
      if (opts.all || !process.stdin.isTTY || !process.stdout.isTTY) {
        selectedPaths = candidates.map((c) => c.path);
      } else {
        const picked = await p.multiselect({
          message: `在 ${targetDir} 发现 ${candidates.length} 个项目，请选择要添加的工作区：`,
          required: false,
          options: candidates.map((c) => ({
            value: c.path,
            label: c.name,
            hint: c.techStack.length > 0 ? c.techStack.join(', ') : c.path,
          })),
        });
        if (p.isCancel(picked) || !Array.isArray(picked)) {
          console.log(pc.dim('已取消添加。'));
          return;
        }
        selectedPaths = picked.map(String);
      }

      if (selectedPaths.length === 0) {
        console.log(pc.dim('未选择任何工作区。'));
        return;
      }

      const rt = createRuntime();
      try {
        const res = rt.dispatcher.addWorkspaces(selectedPaths);
        for (const ws of res.added) {
          console.log(pc.green(`+ 已添加工作区 ${pc.bold(ws.id)} (${ws.path})`));
        }
        for (const skippedPath of res.skipped) {
          console.log(pc.dim(`= 已存在，已跳过: ${skippedPath}`));
        }
      } finally {
        rt.close();
      }
    });

  wsCommand
    .command('remove <target>')
    .alias('rm')
    .description('按 ID 或路径移除工作区')
    .action((target: string) => {
      const rt = createRuntime();
      try {
        const res = rt.dispatcher.removeWorkspace(target);
        if (!res.removed) {
          console.error(pc.red(`未找到工作区: ${target}`));
          process.exitCode = 1;
          return;
        }
        console.log(pc.green(`- 已移除工作区 ${pc.bold(res.removed.id)} (${res.removed.path})`));
      } finally {
        rt.close();
      }
    });

  program
    .command('attach [sessionId]')
    .description('一键切入原生 AI CLI 交互界面（默认最近活跃会话）')
    .action(async (sessionId?: string) => {
      const rt = createRuntime();
      try {
        const target = sessionId
          ? rt.sessionRepo.getById(sessionId)
          : rt.sessionRepo.getLatest();
        if (!target) {
          console.error(pc.yellow('未找到可接管的 Session。'));
          process.exitCode = 1;
          return;
        }
        const ws = rt.workspaceRepo.getById(target.workspaceId);
        if (!ws) {
          console.error(pc.red(`找不到关联工作区: ${target.workspaceId}`));
          process.exitCode = 1;
          return;
        }
        const targetAdapter = rt.adapters.get(target.adapter);
        console.log(
          pc.dim(
            `正在接管 ${targetAdapter.displayName ?? targetAdapter.name} 会话 #${target.id} (${ws.id})...`,
          ),
        );
        const code = await targetAdapter.attach(ws.path, target.externalSessionId, {
          isNewSession: target.turnCount === 0,
        });
        process.exitCode = code;
      } finally {
        rt.close();
      }
    });

  program
    .command('archive <sessionId>')
    .description('归档指定 Session')
    .action((sessionId: string) => {
      const rt = createRuntime();
      try {
        const target = rt.sessionRepo.getById(sessionId);
        if (!target) {
          console.error(pc.red(`未找到 Session: ${sessionId}`));
          process.exitCode = 1;
          return;
        }
        rt.sessionRepo.archive(target.id);
        console.log(pc.green(`已归档 #${target.id} (${target.title})`));
      } finally {
        rt.close();
      }
    });

  program
    .command('init')
    .description('交互式初始化向导（配置默认 Agent、路由模型与工作区）')
    .option('-y, --yes', '跳过交互向导，直接按默认及环境自动探测生成配置', false)
    .action(async (opts: { yes: boolean }) => {
      await runInitWizard({ nonInteractive: opts.yes });
    });

  program
    .command('doctor')
    .description('检查本地 Agent CLI、工作区配置与 Router LLM 健康状态')
    .option('-p, --probe', '向当前路由模型发送真实探测请求验证连通性', false)
    .action(async (opts: { probe: boolean }) => {
      const cfgPath = getConfigPath();
      const cfg = loadConfig(cfgPath);
      const detectedAgents = await detectInstalledAgents(cfg);
      const resolution = describeRouterLlmResolution(cfg);

      const rt = createRuntime();
      try {
        const workspaces = rt.dispatcher.refreshWorkspaces(true);
        const resetCount = rt.sessionRepo.resetStaleLocks();

        console.log(pc.bold('Router-Agent 环境自检:'));
        console.log(`  配置文件: ${cfgPath}`);
        console.log(`  密钥文件: ${getEnvFilePath()}`);
        console.log(`  状态库:   ${getDbPath()}`);
        console.log(`  默认引擎: ${pc.cyan(cfg.agent.default)}`);
        console.log('  可用 CLI:');
        for (const item of detectedAgents) {
          const mark = item.installed ? pc.green('OK') : pc.dim('未安装');
          const tag = item.isDefault ? pc.cyan(' [默认]') : '';
          console.log(`    - ${item.displayName} (${item.name}): ${mark}${tag} (${item.detail})`);
        }
        console.log(
          `  路由模型: ${pc.cyan(rt.dispatcher.routerModelLabel)} ${pc.dim(`[来源: ${resolution.source}${resolution.baseUrl ? `, ${resolution.baseUrl}` : ''}]`)}`,
        );
        if (!resolution.ready && resolution.hint) {
          console.log(pc.yellow(`    提示: ${resolution.hint}`));
        }
        if (opts.probe) {
          const probe = await probeRouterLlm(createRouterLlmClient(cfg));
          console.log(
            `  连通探测: ${probe.ok ? pc.green('OK') : pc.red('FAIL')} (${probe.detail})`,
          );
          if (cfg.decisionPreRouter.enabled) {
            const decClient = createDecisionClientFromConfig(cfg);
            if (!decClient) {
              console.log(
                `  决策探测: ${pc.yellow('SKIP')} (已开启 Layer 0.5，但缺少可用的 SystemOne 端点或 API Key)`,
              );
            } else {
              const decProbe = await probeDecisionClient(decClient, cfg.decisionPreRouter.model);
              console.log(
                `  决策探测: ${decProbe.ok ? pc.green('OK') : pc.red('FAIL')} (${decProbe.label} · ${decProbe.detail})`,
              );
            }
          }
        }
        console.log(
          `  工作区:   ${
            workspaces.length > 0
              ? pc.green(`${workspaces.length} 个`) + ` (${rt.config.workspaces.join(', ')})`
              : pc.yellow('0 个（请运行 `ra ws add <目录>` 或 `ra ws scan` 添加工作区）')
          }`,
        );
        if (resetCount > 0) {
          console.log(pc.yellow(`  已清理 ${resetCount} 个残留运行锁`));
        }
      } finally {
        rt.close();
      }
    });

  await program.parseAsync(process.argv);
}

main().catch((err) => {
  console.error(pc.red(`错误: ${err instanceof Error ? err.message : String(err)}`));
  process.exit(1);
});
