import fs from 'node:fs';
import path from 'node:path';
import * as p from '@clack/prompts';
import pc from 'picocolors';
import { detectInstalledAgents } from '../adapters/registry.js';
import {
  type AgentType,
  type AppConfig,
  getConfigPath,
  loadConfig,
  normalizeWorkspacePath,
  saveConfig,
} from '../config/config.js';
import { getEnvFilePath, saveSecretEnvVars } from '../config/env-store.js';
import { discoverGitReposInDir } from '../discovery/workspace-scanner.js';
import {
  createRouterLlmClient,
  DASHSCOPE_COMPATIBLE_BASE_URL,
  describeRouterLlmResolution,
  OPTIMAL_DASHSCOPE_ROUTER_MODEL,
  probeRouterLlm,
} from '../router/llm-client.js';

type RouterPresetId =
  | 'auto'
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'deepseek'
  | 'ollama'
  | 'dashscope'
  | 'custom-openai';

interface RouterPresetSpec {
  id: RouterPresetId;
  label: string;
  hint: string;
  provider: AppConfig['routerLlm']['provider'];
  defaultModel?: string;
  defaultBaseUrl?: string;
  envKeyName?: string;
  needsApiKey: boolean;
  needsBaseUrl: boolean;
}

const ROUTER_PRESETS: RouterPresetSpec[] = [
  {
    id: 'auto',
    label: '自动检测（推荐已有环境变量或 ~/.pi 凭据）',
    hint: '按环境变量 / .env / ~/.pi 自动匹配',
    provider: 'auto',
    needsApiKey: false,
    needsBaseUrl: false,
  },
  {
    id: 'openai',
    label: 'OpenAI 官方',
    hint: 'gpt-4o-mini · OPENAI_API_KEY',
    provider: 'openai',
    defaultModel: 'gpt-4o-mini',
    defaultBaseUrl: 'https://api.openai.com/v1',
    envKeyName: 'OPENAI_API_KEY',
    needsApiKey: true,
    needsBaseUrl: false,
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    hint: 'gemini-2.5-flash · GEMINI_API_KEY',
    provider: 'gemini',
    defaultModel: 'gemini-2.5-flash',
    envKeyName: 'GEMINI_API_KEY',
    needsApiKey: true,
    needsBaseUrl: false,
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    hint: 'claude-3-5-haiku-latest · ANTHROPIC_API_KEY',
    provider: 'anthropic',
    defaultModel: 'claude-3-5-haiku-latest',
    envKeyName: 'ANTHROPIC_API_KEY',
    needsApiKey: true,
    needsBaseUrl: false,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    hint: 'deepseek-chat · api.deepseek.com',
    provider: 'openai',
    defaultModel: 'deepseek-chat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    envKeyName: 'ROUTER_LLM_API_KEY',
    needsApiKey: true,
    needsBaseUrl: false,
  },
  {
    id: 'ollama',
    label: 'Ollama 本地模型（无需 API Key）',
    hint: 'qwen2.5:7b · http://127.0.0.1:11434/v1',
    provider: 'ollama',
    defaultModel: 'qwen2.5:7b',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    needsApiKey: false,
    needsBaseUrl: true,
  },
  {
    id: 'dashscope',
    label: '阿里云百炼 (DashScope)',
    hint: `${OPTIMAL_DASHSCOPE_ROUTER_MODEL} · DASHSCOPE_API_KEY`,
    provider: 'openai',
    defaultModel: OPTIMAL_DASHSCOPE_ROUTER_MODEL,
    defaultBaseUrl: DASHSCOPE_COMPATIBLE_BASE_URL,
    envKeyName: 'DASHSCOPE_API_KEY',
    needsApiKey: true,
    needsBaseUrl: false,
  },
  {
    id: 'custom-openai',
    label: '自定义 OpenAI 兼容接口 / 中转网关',
    hint: 'OpenRouter / LiteLLM / OneAPI / 企业网关',
    provider: 'openai',
    defaultModel: 'gpt-4o-mini',
    defaultBaseUrl: 'https://api.openai.com/v1',
    envKeyName: 'ROUTER_LLM_API_KEY',
    needsApiKey: true,
    needsBaseUrl: true,
  },
];

export interface InitWizardOptions {
  configPath?: string;
  nonInteractive?: boolean;
}

export async function runInitWizard(options?: InitWizardOptions): Promise<AppConfig> {
  const cfgPath = options?.configPath ?? getConfigPath();
  const envPath = getEnvFilePath(path.dirname(cfgPath));
  const cfg = loadConfig(cfgPath);

  const nonInteractive =
    options?.nonInteractive || !process.stdin.isTTY || !process.stdout.isTTY;

  const detected = await detectInstalledAgents(cfg);

  if (nonInteractive) {
    // 非交互模式：若当前默认 agent 未安装但本机装了其他主流 agent，自动选择首个已安装的
    const currentInstalled = detected.find((d) => d.name === cfg.agent.default)?.installed;
    if (!currentInstalled) {
      const firstAvailable = detected.find((d) => d.installed && d.name !== 'custom');
      if (firstAvailable) {
        cfg.agent.default = firstAvailable.name;
      }
    }
    saveConfig(cfg, cfgPath);
    console.log(pc.green(`已写入配置文件: ${cfgPath}`));
    console.log(pc.dim(`默认执行 Agent: ${cfg.agent.default}`));
    const res = describeRouterLlmResolution(cfg);
    console.log(pc.dim(`路由模型解析: ${res.label} (来源: ${res.source})`));
    return cfg;
  }

  p.intro(pc.bold(pc.cyan('RouterAgent 初始化配置向导')));

  // 1. 选择默认 Coding Agent
  const detectedDefault =
    detected.find((d) => d.name === cfg.agent.default && d.installed)?.name ??
    detected.find((d) => d.installed && d.name !== 'custom')?.name ??
    cfg.agent.default;

  const pickedAgent = await p.select({
    message: '1/3 选择默认下游 AI 编程 CLI：',
    initialValue: detectedDefault,
    options: detected.map((d) => ({
      value: d.name,
      label: `${d.displayName} (${d.binary || '自定义'})`,
      hint: d.installed ? pc.green(`已安装 · ${d.detail}`) : pc.dim('未检测到'),
    })),
  });
  if (p.isCancel(pickedAgent)) {
    p.cancel('已取消配置');
    return cfg;
  }
  cfg.agent.default = pickedAgent as AgentType;

  if (cfg.agent.default === 'custom') {
    const customBin = await p.text({
      message: '请输入自定义 Agent 可执行命令：',
      initialValue: cfg.agent.custom.binary,
      placeholder: '例如 my-agent',
      validate: (val) => (!val?.trim() ? '命令不能为空' : undefined),
    });
    if (p.isCancel(customBin)) {
      p.cancel('已取消配置');
      return cfg;
    }
    cfg.agent.custom.binary = String(customBin).trim();
  }

  // 2. 选择路由 LLM 预设
  const pickedPresetId = await p.select({
    message: '2/3 选择路由决策模型 (Router LLM)：',
    initialValue: 'auto' as RouterPresetId,
    options: ROUTER_PRESETS.map((preset) => ({
      value: preset.id,
      label: preset.label,
      hint: preset.hint,
    })),
  });
  if (p.isCancel(pickedPresetId)) {
    p.cancel('已取消配置');
    return cfg;
  }

  const preset = ROUTER_PRESETS.find((item) => item.id === pickedPresetId)!;
  cfg.routerLlm.provider = preset.provider;

  if (preset.needsBaseUrl) {
    const baseInput = await p.text({
      message: '请输入接口 Base URL：',
      initialValue: cfg.routerLlm.baseUrl ?? preset.defaultBaseUrl ?? '',
      placeholder: preset.defaultBaseUrl,
      validate: (val) => {
        try {
          new URL(String(val).trim());
          return undefined;
        } catch {
          return '请输入合法的 http/https URL';
        }
      },
    });
    if (p.isCancel(baseInput)) {
      p.cancel('已取消配置');
      return cfg;
    }
    cfg.routerLlm.baseUrl = String(baseInput).trim();
  } else if (preset.defaultBaseUrl) {
    cfg.routerLlm.baseUrl = preset.defaultBaseUrl;
  } else if (preset.id === 'auto') {
    cfg.routerLlm.baseUrl = undefined;
  }

  if (preset.id !== 'auto') {
    const modelInput = await p.text({
      message: '请输入路由模型名称（直接回车使用推荐默认）：',
      initialValue: cfg.routerLlm.model ?? preset.defaultModel ?? '',
      placeholder: preset.defaultModel,
    });
    if (p.isCancel(modelInput)) {
      p.cancel('已取消配置');
      return cfg;
    }
    const cleanModel = String(modelInput).trim();
    cfg.routerLlm.model = cleanModel || preset.defaultModel;
  }

  if (preset.needsApiKey && preset.envKeyName) {
    const existingVal = process.env[preset.envKeyName];
    const apiKeyInput = await p.password({
      message: existingVal
        ? `请输入 ${preset.envKeyName}（检测到已配置，直接回车保留原值）：`
        : `请输入 ${preset.envKeyName}（将加密级 0600 权限存入 ${envPath}）：`,
    });
    if (p.isCancel(apiKeyInput)) {
      p.cancel('已取消配置');
      return cfg;
    }
    const keyStr = String(apiKeyInput ?? '').trim();
    if (keyStr) {
      saveSecretEnvVars({ [preset.envKeyName]: keyStr }, envPath);
    }
  }

  // 可选：立即测试路由 LLM 连通性
  const shouldProbe = await p.confirm({
    message: '是否立即测试路由模型连通性？',
    initialValue: preset.id !== 'auto',
  });
  if (!p.isCancel(shouldProbe) && shouldProbe) {
    const spin = p.spinner();
    spin.start('正在发送探测请求...');
    try {
      const client = createRouterLlmClient(cfg);
      const res = await probeRouterLlm(client);
      if (res.ok) {
        spin.stop(pc.green(`✓ ${res.label} ${res.detail}`));
      } else {
        spin.stop(pc.yellow(`✗ ${res.label} 探测失败: ${res.detail}`));
      }
    } catch (err) {
      spin.stop(pc.yellow(`✗ 探测异常: ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  // 3. 批量添加工作区
  const wsMode = await p.select({
    message: '3/3 添加项目工作区（可随时通过 `ra ws add` 增删）：',
    initialValue: 'scan',
    options: [
      { value: 'scan', label: '扫描父目录并勾选 Git/项目仓库', hint: '推荐 · 一次导入多个项目' },
      { value: 'cwd', label: `仅添加当前目录 (${path.basename(process.cwd())})` },
      { value: 'skip', label: '暂时跳过（稍后在桌面端或 `ra ws add` 添加）' },
    ],
  });
  if (p.isCancel(wsMode)) {
    p.cancel('已取消配置');
    return cfg;
  }

  if (wsMode === 'cwd') {
    cfg.workspaces.push(normalizeWorkspacePath(process.cwd()));
  } else if (wsMode === 'scan') {
    const parentInput = await p.text({
      message: '请输入包含多个项目的父目录路径：',
      initialValue: process.cwd(),
      validate: (val) => {
        const resolved = normalizeWorkspacePath(String(val ?? ''));
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
          return `目录不存在: ${resolved}`;
        }
        return undefined;
      },
    });
    if (!p.isCancel(parentInput)) {
      const candidates = discoverGitReposInDir(String(parentInput), 2);
      if (candidates.length === 0) {
        p.log.warn('未在该目录下发现项目或 Git 仓库。');
      } else {
        const pickedPaths = await p.multiselect({
          message: `发现 ${candidates.length} 个项目，空格勾选需要纳管的工作区：`,
          required: false,
          options: candidates.map((c) => ({
            value: c.path,
            label: c.name,
            hint: c.techStack.length > 0 ? c.techStack.join(', ') : c.path,
          })),
        });
        if (!p.isCancel(pickedPaths) && Array.isArray(pickedPaths)) {
          for (const item of pickedPaths) {
            cfg.workspaces.push(String(item));
          }
        }
      }
    }
  }

  saveConfig(cfg, cfgPath);
  const resolution = describeRouterLlmResolution(cfg);
  p.outro(
    [
      pc.green(`✓ 配置已保存至 ${cfgPath}`),
      `  默认 Agent: ${pc.cyan(cfg.agent.default)}`,
      `  路由模型:   ${pc.cyan(resolution.label)} (${resolution.source})`,
      `  工作区数:   ${pc.cyan(String(cfg.workspaces.length))} 个`,
      pc.dim('  接下来可运行 `ra` 启动终端入口，或 `ra doctor --probe` 检查全部状态。'),
    ].join('\n'),
  );
  return cfg;
}
