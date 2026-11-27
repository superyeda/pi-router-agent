#!/usr/bin/env -S node --no-warnings=ExperimentalWarning
import fs from 'node:fs';
import { Command } from 'commander';
import pc from 'picocolors';
import { PiAdapter } from './adapters/pi-adapter.js';
import { RouterDispatcher } from './app/dispatcher.js';
import { getConfigPath, getDbPath, loadConfig, saveConfig } from './config/config.js';
import { createRouterLlmClient } from './router/llm-client.js';
import { AuditRepo } from './store/audit-repo.js';
import { openDatabase } from './store/db.js';
import { JobRepo } from './store/job-repo.js';
import { SessionRepo } from './store/session-repo.js';
import { WorkspaceRepo } from './store/workspace-repo.js';
import { promptClarification, promptFixTarget } from './ui/clarifier.js';
import {
  formatJobTable,
  formatRoutingReceipt,
  formatSessionTable,
  formatWorkspaceTable,
} from './ui/formatter.js';
import { createTerminalStreamCallbacks, startRepl } from './ui/repl.js';

function createRuntime() {
  const config = loadConfig();
  const db = openDatabase();
  const workspaceRepo = new WorkspaceRepo(db);
  const sessionRepo = new SessionRepo(db);
  const auditRepo = new AuditRepo(db);
  const jobRepo = new JobRepo(db);
  const llmClient = createRouterLlmClient(config);
  const adapter = new PiAdapter(config.pi);
  const dispatcher = new RouterDispatcher(
    config,
    workspaceRepo,
    sessionRepo,
    auditRepo,
    llmClient,
    adapter,
  );
  return {
    config,
    db,
    workspaceRepo,
    sessionRepo,
    auditRepo,
    jobRepo,
    llmClient,
    adapter,
    dispatcher,
  };
}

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
    .description('轻量单入口多工作区 Router-Agent（基于 pi CLI，输入/输出分离并发调度）')
    .version('0.1.0')
    .argument('[prompt...]', '自然语言需求（留空进入输入/输出分离的并发统一入口）')
    .option('-n, --dry-run', '仅展示路由决策与置信度，不实际执行 pi', false)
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
        rt.db.close();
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
        rt.db.close();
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
        rt.db.close();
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
        rt.db.close();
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
            // 首次接入：指定目标则从头打印，否则跳过旧已完成任务，只实时流式打印当前运行/新进任务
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
          rt.db.close();
          process.stdout.write('\n');
          resolve();
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
    });

  program
    .command('workspaces')
    .alias('ws')
    .description('查看自动发现的工作区画像')
    .option('-r, --refresh', '强制重新扫描磁盘与 Git 状态', false)
    .action((opts: { refresh: boolean }) => {
      const rt = createRuntime();
      try {
        const list = rt.dispatcher.refreshWorkspaces(opts.refresh);
        console.log(formatWorkspaceTable(list));
      } finally {
        rt.db.close();
      }
    });

  program
    .command('attach [sessionId]')
    .description('一键切入原生 pi 交互界面（默认最近活跃会话）')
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
        console.log(pc.dim(`正在接管 pi 会话 #${target.id} (${ws.id})...`));
        const code = await rt.adapter.attach(ws.path, target.externalSessionId);
        process.exitCode = code;
      } finally {
        rt.db.close();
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
        rt.db.close();
      }
    });

  program
    .command('init')
    .description('初始化默认配置文件 (~/.router-agent/config.json)')
    .action(() => {
      const cfgPath = getConfigPath();
      const cfg = loadConfig(cfgPath);
      saveConfig(cfg, cfgPath);
      console.log(pc.green(`已写入配置文件: ${cfgPath}`));
      console.log(pc.dim(`默认工作区根目录: ${cfg.workspaceRoots.join(', ')}`));
    });

  program
    .command('doctor')
    .description('检查 pi CLI、工作区发现与 Router LLM 配置健康状态')
    .action(async () => {
      const rt = createRuntime();
      try {
        const piHealth = await rt.adapter.healthCheck();
        const workspaces = rt.dispatcher.refreshWorkspaces(true);
        const resetCount = rt.sessionRepo.resetStaleLocks();

        console.log(pc.bold('Router-Agent 环境自检:'));
        console.log(`  配置文件: ${getConfigPath()}`);
        console.log(`  状态库:   ${getDbPath()}`);
        console.log(
          `  pi CLI:   ${piHealth.ok ? pc.green('OK') : pc.red('FAIL')} (${piHealth.detail})`,
        );
        console.log(`  路由模型: ${pc.cyan(rt.llmClient.label)}`);
        console.log(
          `  工作区:   ${workspaces.length > 0 ? pc.green(`${workspaces.length} 个`) : pc.yellow('0 个')} (${rt.config.workspaceRoots.join(', ')})`,
        );
        if (resetCount > 0) {
          console.log(pc.yellow(`  已清理 ${resetCount} 个残留运行锁`));
        }
      } finally {
        rt.db.close();
      }
    });

  await program.parseAsync(process.argv);
}

main().catch((err) => {
  console.error(pc.red(`错误: ${err instanceof Error ? err.message : String(err)}`));
  process.exit(1);
});
