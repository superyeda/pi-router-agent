import fs from 'node:fs';
import readline from 'node:readline/promises';
import pc from 'picocolors';
import type { AdapterRegistry } from '../adapters/registry.js';
import type { AgentAdapter, AgentStreamCallbacks } from '../adapters/types.js';
import type { RouterDispatcher } from '../app/dispatcher.js';
import { JobManager } from '../app/job-manager.js';
import type { AuditRepo } from '../store/audit-repo.js';
import type { JobRecord, JobRepo } from '../store/job-repo.js';
import type { SessionRepo } from '../store/session-repo.js';
import type { WorkspaceRepo } from '../store/workspace-repo.js';
import { promptClarification, promptFixTarget } from './clarifier.js';
import {
  formatJobTable,
  formatRoutingReceipt,
  formatSessionTable,
  formatStatusBar,
  formatWorkspaceTable,
} from './formatter.js';
import { SplitTerminal } from './split-terminal.js';

export function createTerminalStreamCallbacks(): AgentStreamCallbacks {
  let wroteText = false;
  return {
    onToolStart(toolName, summary) {
      if (wroteText) {
        process.stdout.write('\n');
        wroteText = false;
      }
      process.stdout.write(pc.dim(`  ▸ [${toolName}] ${summary}\n`));
    },
    onToolEnd(toolName, isError, durationMs) {
      if (isError) {
        const ms = durationMs !== undefined ? ` (${durationMs}ms)` : '';
        process.stdout.write(pc.red(`  ✗ [${toolName}] failed${ms}\n`));
      }
    },
    onTextDelta(delta) {
      wroteText = true;
      process.stdout.write(delta);
    },
  };
}

export interface ReplDeps {
  dispatcher: RouterDispatcher;
  workspaceRepo: WorkspaceRepo;
  sessionRepo: SessionRepo;
  auditRepo: AuditRepo;
  jobRepo: JobRepo;
  adapter: AgentAdapter;
  adapters?: AdapterRegistry;
  verbose?: boolean;
}

function formatDurationSec(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function resolveJobForShow(jobRepo: JobRepo, targetArg?: string): JobRecord | null {
  if (!targetArg) return jobRepo.getLatest();
  const clean = targetArg.replace(/^#/, '');
  return jobRepo.getById(clean) ?? jobRepo.getLatestForSession(clean);
}

export async function startRepl(deps: ReplDeps): Promise<void> {
  if (!SplitTerminal.isSupported()) {
    await startFallbackRepl(deps);
    return;
  }

  let routingInFlight = 0;
  let streamTarget: string | null = null; // null | 'all' | sessionId | jobId
  let exiting = false;

  // 保证歧义弹窗按顺序弹出，不互相抢占终端
  let interactChain: Promise<void> = Promise.resolve();

  const shouldStreamJob = (job: JobRecord): boolean => {
    if (!streamTarget) return false;
    if (streamTarget === 'all') return true;
    const t = streamTarget.toLowerCase();
    return job.id.toLowerCase() === t || job.sessionId.toLowerCase() === t;
  };

  let terminal!: SplitTerminal;

  const updateStatusBar = () => {
    terminal.setStatus(formatStatusBar(jobManager.getStats(), routingInFlight, streamTarget));
  };

  const jobManager = new JobManager(deps.dispatcher, deps.jobRepo, {
    onQueued(job, plan, depth) {
      terminal.writeOutput(
        pc.yellow(
          `⏳ [${job.id} | #${plan.session.id} ${plan.workspace.id}] 会话忙，已排队（第 ${depth} 位）`,
        ),
      );
    },
    onStarted(job, plan) {
      terminal.writeOutput(
        pc.dim(`▶ [${job.id} | #${plan.session.id} ${plan.workspace.id}] 开始执行...`),
      );
    },
    onToolStart(job, toolName, summary) {
      terminal.writeOutput(pc.dim(`  [${job.id} #${job.sessionId}] ▸ ${toolName}: ${summary}`));
    },
    onToolEnd(job, toolName, isError) {
      if (isError) {
        terminal.writeOutput(pc.red(`  [${job.id} #${job.sessionId}] ✗ ${toolName} 失败`));
      }
    },
    onTextDelta(job, delta) {
      if (shouldStreamJob(job)) {
        terminal.writeStreamDelta(pc.dim(`[${job.id}] `), delta);
      }
    },
    onCompleted(job, outcome, durationMs) {
      if (shouldStreamJob(job)) {
        terminal.flushStreamBuffer(pc.dim(`[${job.id}] `));
      }
      const preview = (outcome.runResult?.assistantReply ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
      terminal.writeOutput(
        [
          `${pc.green('✓')} ${pc.bold(`[${job.id} | #${job.sessionId} ${job.workspaceId}]`)} ${pc.green('已完成')} ${pc.dim(`(${formatDurationSec(durationMs)})`)}`,
          preview ? `  ${preview}${preview.length >= 140 ? '…' : ''}` : '',
          pc.dim(`  输入 /show ${job.id} 查看完整回复`),
        ]
          .filter(Boolean)
          .join('\n'),
      );
    },
    onFailed(job, errorMessage, durationMs) {
      terminal.writeOutput(
        `${pc.red('✗')} ${pc.bold(`[${job.id} | #${job.sessionId} ${job.workspaceId}]`)} ${pc.red('失败')} ${pc.dim(`(${formatDurationSec(durationMs)})`)}: ${errorMessage}`,
      );
    },
    onStatsChanged() {
      updateStatusBar();
    },
  });

  await new Promise<void>((resolveExit) => {
    const requestExit = () => {
      if (exiting) return;
      exiting = true;
      terminal.destroy();
      if (jobManager.hasActiveWork()) {
        console.log(pc.yellow('提示：退出统一入口，未完成的后台任务已终止。'));
      }
      resolveExit();
    };

    const handleUserSubmit = (line: string) => {
      if (line === '/exit' || line === '/quit' || line === 'exit') {
        requestExit();
        return;
      }

      if (line === '/help') {
        terminal.writeOutput(
          [
            pc.bold('快捷命令（随时输入，后台任务并发不阻塞）：'),
            '  /jobs             查看运行中/排队中/已完成任务',
            '  /show [j01|s01]   查看完整回复日志（默认最近一条）',
            '  /stream [s01|all|off]  在上方输出区实时展开流式正文',
            '  /ls               查看活跃 Session 状态卡',
            '  /ws               刷新并查看已添加的工作区',
            '  /ws add [目录...] 添加工作区目录（默认当前目录）',
            '  /ws rm <id|路径>  移除指定工作区',
            '  /fix              纠偏并重派上一条需求',
            '  /attach [s01]     切入原生 pi 交互 TUI',
            '  /clear            清空上方输出区',
            '  /exit             退出（Ctrl+C）',
            pc.dim('另开终端运行 ra watch 可获得独立全屏输出监视窗口。'),
          ].join('\n'),
        );
        return;
      }

      if (line === '/clear') {
        terminal.writeOutput('\n'.repeat(Math.max(10, (process.stdout.rows ?? 24) - 2)));
        return;
      }

      if (line === '/ls') {
        terminal.writeOutput(formatSessionTable(deps.sessionRepo.listActive({ limit: 30 })));
        return;
      }

      if (line === '/jobs') {
        terminal.writeOutput(formatJobTable(deps.jobRepo.listRecent(15)));
        return;
      }

      if (line === '/ws' || line.startsWith('/ws ')) {
        const tokens = line.split(/\s+/).slice(1);
        const sub = tokens[0];
        if (!sub) {
          const list = deps.dispatcher.refreshWorkspaces(true);
          terminal.writeOutput(formatWorkspaceTable(list));
          return;
        }
        if (sub === 'add') {
          const targets = tokens.slice(1).length > 0 ? tokens.slice(1) : ['.'];
          try {
            const res = deps.dispatcher.addWorkspaces(targets);
            const lines: string[] = [];
            for (const ws of res.added) {
              lines.push(pc.green(`+ 已添加工作区 ${ws.id} (${ws.path})`));
            }
            for (const skippedPath of res.skipped) {
              lines.push(pc.dim(`= 已存在，已跳过: ${skippedPath}`));
            }
            terminal.writeOutput(lines.join('\n') || pc.dim('未添加任何工作区。'));
          } catch (err) {
            terminal.writeOutput(
              pc.red(`添加工作区失败: ${err instanceof Error ? err.message : String(err)}`),
            );
          }
          return;
        }
        if (sub === 'rm' || sub === 'remove') {
          const target = tokens.slice(1).join(' ').trim();
          if (!target) {
            terminal.writeOutput(pc.yellow('用法: /ws rm <工作区id或路径>'));
            return;
          }
          const res = deps.dispatcher.removeWorkspace(target);
          terminal.writeOutput(
            res.removed
              ? pc.green(`- 已移除工作区 ${res.removed.id} (${res.removed.path})`)
              : pc.yellow(`未找到工作区: ${target}`),
          );
          return;
        }
        terminal.writeOutput(pc.yellow('用法: /ws | /ws add [目录...] | /ws rm <id|路径>'));
        return;
      }

      if (line.startsWith('/stream')) {
        const arg = line.split(/\s+/)[1]?.replace(/^#/, '');
        if (!arg || arg === 'off' || arg === 'none') {
          streamTarget = null;
          terminal.writeOutput(pc.dim('已关闭实时流式正文展开（仅显示回执、工具进度与完成摘要）。'));
        } else {
          streamTarget = arg;
          terminal.writeOutput(pc.cyan(`已开启实时流式正文展开: ${streamTarget}`));
        }
        updateStatusBar();
        return;
      }

      if (line.startsWith('/show')) {
        const arg = line.split(/\s+/)[1];
        const job = resolveJobForShow(deps.jobRepo, arg);
        if (!job) {
          terminal.writeOutput(pc.yellow('未找到匹配的任务记录。'));
          return;
        }
        if (!fs.existsSync(job.logPath)) {
          terminal.writeOutput(pc.yellow(`日志文件不存在: ${job.logPath}`));
          return;
        }
        const content = fs.readFileSync(job.logPath, 'utf-8');
        terminal.writeOutput(
          `${pc.bold(pc.cyan(`─── 输出详情 ${job.id} (#${job.sessionId} ${job.workspaceId}) ───`))}\n${content.trim()}`,
        );
        return;
      }

      if (line.startsWith('/attach')) {
        const idArg = line.split(/\s+/)[1]?.replace(/^#/, '');
        const target = idArg
          ? deps.sessionRepo.getById(idArg)
          : deps.sessionRepo.getLatest();
        if (!target) {
          terminal.writeOutput(pc.yellow('未找到可接管的 Session。'));
          return;
        }
        const ws = deps.workspaceRepo.getById(target.workspaceId);
        if (!ws) {
          terminal.writeOutput(pc.red(`工作区不存在: ${target.workspaceId}`));
          return;
        }
        const targetAdapter = deps.adapters ? deps.adapters.get(target.adapter) : deps.adapter;
        interactChain = interactChain.then(async () => {
          await terminal.suspendForInteractive(async () => {
            console.log(
              pc.dim(`正在切入 ${targetAdapter.displayName ?? targetAdapter.name} 原生会话 #${target.id} (${ws.id})...`),
            );
            await targetAdapter.attach(ws.path, target.externalSessionId, {
              isNewSession: target.turnCount === 0,
            });
          });
          terminal.writeOutput(
            pc.dim(`已从 ${targetAdapter.displayName ?? targetAdapter.name} 原生会话 #${target.id} 返回统一入口。`),
          );
        });
        return;
      }

      if (line === '/fix') {
        const latest = deps.auditRepo.getLatest();
        if (!latest) {
          terminal.writeOutput(pc.yellow('暂无可纠偏的历史路由记录。'));
          return;
        }
        interactChain = interactChain.then(async () => {
          const picked = await terminal.suspendForInteractive(() =>
            promptFixTarget(
              latest.prompt,
              deps.workspaceRepo.listAll(),
              deps.sessionRepo.listActive({ limit: 20 }),
            ),
          );
          if (!picked) {
            terminal.writeOutput(pc.dim('已取消纠偏。'));
            return;
          }
          deps.auditRepo.markFixed(latest.id, {
            workspaceId: picked.workspaceId,
            action: picked.action,
            sessionId: picked.sessionId,
          });
          const plan = deps.dispatcher.planForTarget(latest.prompt, picked);
          terminal.writeOutput(
            formatRoutingReceipt(plan.decision, plan.session, plan.workspace, deps.verbose),
          );
          jobManager.enqueue(plan);
        });
        return;
      }

      // 常规自然语言需求：立即在上方回显并异步路由+后台并发派发，不阻塞底部输入！
      terminal.writeOutput(`${pc.bold(pc.green('»'))} ${line}`);
      routingInFlight += 1;
      updateStatusBar();

      void (async () => {
        try {
          const planned = await deps.dispatcher.plan(line, {
            clarify: async (decision, wsList) => {
              let result = null as Awaited<ReturnType<typeof promptClarification>>;
              interactChain = interactChain.then(async () => {
                result = await terminal.suspendForInteractive(() =>
                  promptClarification(decision, wsList),
                );
              });
              await interactChain;
              return result;
            },
          });

          if (planned.status === 'cancelled') {
            terminal.writeOutput(pc.dim('已取消本次派发。'));
            return;
          }
          if (planned.status !== 'planned') return;

          const { plan } = planned;
          terminal.writeOutput(
            formatRoutingReceipt(plan.decision, plan.session, plan.workspace, deps.verbose),
          );
          jobManager.enqueue(plan);
        } catch (err) {
          terminal.writeOutput(
            pc.red(`路由失败: ${err instanceof Error ? err.message : String(err)}`),
          );
        } finally {
          routingInFlight = Math.max(0, routingInFlight - 1);
          updateStatusBar();
        }
      })();
    };

    terminal = new SplitTerminal({
      onSubmit: handleUserSubmit,
      onExit: requestExit,
    });

    terminal.start();
    const workspaces = deps.dispatcher.refreshWorkspaces(false);
    updateStatusBar();
    terminal.writeOutput(
      [
        pc.bold(pc.cyan('Router-Agent 并发统一入口 (pi) — 输入/输出已分离')),
        pc.dim(
          workspaces.length > 0
            ? `上方为独立输出区，底部输入栏可随时连续发送需求（已配置 ${workspaces.length} 个工作区）。输入 /help 查看命令。`
            : '上方为独立输出区，尚未添加工作区，请先输入 /ws add <目录>（或 /ws add .）添加本地项目。输入 /help 查看命令。',
        ),
      ].join('\n'),
    );
  });
}

async function startFallbackRepl(deps: ReplDeps): Promise<void> {
  console.log(pc.bold(pc.cyan('Router-Agent 统一入口 (标准模式)')));
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    while (true) {
      let line: string;
      try {
        line = (await rl.question('ra> ')).trim();
      } catch {
        break;
      }
      if (!line) continue;
      if (line === '/exit' || line === '/quit' || line === 'exit') break;
      if (line === '/ls') {
        console.log(formatSessionTable(deps.sessionRepo.listActive({ limit: 30 })));
        continue;
      }
      if (line === '/jobs') {
        console.log(formatJobTable(deps.jobRepo.listRecent(15)));
        continue;
      }
      try {
        await deps.dispatcher.dispatch(line, {
          verbose: deps.verbose,
          clarify: (decision, wsList) => promptClarification(decision, wsList),
          onDecision(decision, session, ws) {
            console.log(formatRoutingReceipt(decision, session, ws, deps.verbose));
          },
          streamCallbacks: createTerminalStreamCallbacks(),
        });
        process.stdout.write('\n');
      } catch (err) {
        console.error(pc.red(`错误: ${err instanceof Error ? err.message : String(err)}`));
      }
    }
  } finally {
    rl.close();
  }
}
