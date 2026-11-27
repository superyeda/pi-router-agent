import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pc from 'picocolors';
import { loadConfig } from '../src/config/config.js';
import { createRouterLlmClient, type RouterLlmClient } from '../src/router/llm-client.js';
import { RouterEngine } from '../src/router/router-engine.js';
import type { SessionCard } from '../src/store/session-repo.js';
import type { WorkspaceProfile } from '../src/store/workspace-repo.js';

interface EvalCase {
  id: string;
  category: string;
  prompt: string;
  expectedWorkspaceId: string | null;
  expectedAction: 'reuse' | 'new' | 'carry_over' | 'clarify';
  expectedSessionId: string | null;
}

interface EvalDataset {
  now: string;
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  cases: EvalCase[];
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

async function main() {
  const offline = process.argv.includes('--offline');
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const datasetPath = path.join(dir, 'routing-cases.json');
  const dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf-8')) as EvalDataset;
  const now = new Date(dataset.now);
  const config = loadConfig();

  const casesToRun = offline
    ? dataset.cases.filter((c) => c.category === 'explicit_override')
    : dataset.cases;

  const llmClient: RouterLlmClient = offline
    ? {
        label: 'offline-noop',
        async completeJson() {
          throw new Error('offline 模式不应触发 LLM 调用');
        },
      }
    : createRouterLlmClient(config);

  const engine = new RouterEngine(config, llmClient);

  console.log(
    pc.bold(
      `运行路由准确率评测 (${offline ? 'offline 确定性子集' : `online · ${llmClient.label}`})，共 ${casesToRun.length} 条用例...\n`,
    ),
  );

  let exactPass = 0;
  let wsPass = 0;
  let wsTotal = 0;
  let falseAuto = 0;
  let clarifyExpectedTotal = 0;
  let falseClarify = 0;
  let clearExpectedTotal = 0;
  const latencies: number[] = [];
  const failures: string[] = [];

  for (const c of casesToRun) {
    const start = Date.now();
    try {
      const decision = await engine.route({
        prompt: c.prompt,
        workspaces: dataset.workspaces,
        sessions: dataset.sessions,
        now,
      });
      const elapsed = Date.now() - start;
      latencies.push(elapsed);

      if (c.expectedWorkspaceId !== null) {
        wsTotal += 1;
        if (decision.workspaceId === c.expectedWorkspaceId) wsPass += 1;
      }

      if (c.expectedAction === 'clarify') {
        clarifyExpectedTotal += 1;
        if (!decision.needsClarification) falseAuto += 1;
      } else {
        clearExpectedTotal += 1;
        if (decision.needsClarification) falseClarify += 1;
      }

      const matched =
        c.expectedAction === 'clarify'
          ? decision.needsClarification
          : decision.workspaceId === c.expectedWorkspaceId &&
            decision.action === c.expectedAction &&
            (c.expectedSessionId === null || decision.sessionId === c.expectedSessionId);

      if (matched) {
        exactPass += 1;
        console.log(
          `${pc.green('✓')} ${c.id} [${c.category}] ${pc.dim(`${elapsed}ms`)} -> ${decision.workspaceId ?? '-'} / ${decision.action}${decision.sessionId ? ` #${decision.sessionId}` : ''} (${decision.confidence.toFixed(2)})`,
        );
      } else {
        const msg = `${c.id} [${c.category}] "${c.prompt}"\n    期望: ws=${c.expectedWorkspaceId} action=${c.expectedAction} sess=${c.expectedSessionId}\n    实际: ws=${decision.workspaceId} action=${decision.action} sess=${decision.sessionId} conf=${decision.confidence} (${decision.confidenceBreakdown})`;
        failures.push(msg);
        console.log(`${pc.red('✗')} ${msg}`);
      }
    } catch (err) {
      const msg = `${c.id} [${c.category}] 执行异常: ${err instanceof Error ? err.message : String(err)}`;
      failures.push(msg);
      console.log(`${pc.red('✗')} ${msg}`);
    }
  }

  console.log('\n' + pc.bold('=== 评测汇总 ==='));
  console.log(
    `总体完全命中率: ${exactPass}/${casesToRun.length} (${((exactPass / casesToRun.length) * 100).toFixed(1)}%)`,
  );
  if (wsTotal > 0) {
    console.log(
      `Workspace 命中率: ${wsPass}/${wsTotal} (${((wsPass / wsTotal) * 100).toFixed(1)}%)`,
    );
  }
  if (clarifyExpectedTotal > 0) {
    console.log(
      `误派率 (False Auto): ${falseAuto}/${clarifyExpectedTotal} (${((falseAuto / clarifyExpectedTotal) * 100).toFixed(1)}%)`,
    );
  }
  if (clearExpectedTotal > 0) {
    console.log(
      `多余打扰率 (False Clarify): ${falseClarify}/${clearExpectedTotal} (${((falseClarify / clearExpectedTotal) * 100).toFixed(1)}%)`,
    );
  }
  console.log(
    `路由延迟: P50=${percentile(latencies, 50)}ms, P95=${percentile(latencies, 95)}ms`,
  );

  if (failures.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(pc.red(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
