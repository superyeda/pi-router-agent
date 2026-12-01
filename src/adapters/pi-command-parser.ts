export type PiCommandSource = 'skill' | 'prompt' | 'extension' | 'builtin';

export interface PiCommandInfo {
  name: string;
  command: string;
  description: string;
  source: PiCommandSource;
  scope?: 'user' | 'project' | 'temporary';
  argumentHint?: string;
  path?: string;
}

export type ParsedPiSlashCommand =
  | { kind: 'compact'; customInstructions?: string }
  | { kind: 'set_model'; provider?: string; modelId: string }
  | { kind: 'set_thinking_level'; level: string }
  | { kind: 'set_session_name'; name: string }
  | { kind: 'clone' }
  | { kind: 'export_html'; outputPath?: string }
  | { kind: 'get_session_stats' }
  | { kind: 'bash'; command: string; excludeFromContext: boolean }
  | { kind: 'abort' }
  | { kind: 'clear_queue' }
  | { kind: 'tui_only'; commandName: string; hint: string }
  | { kind: 'prompt'; message: string };

const THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

const TUI_ONLY_COMMANDS = new Set([
  'settings',
  'hotkeys',
  'login',
  'logout',
  'tree',
  'trust',
  'resume',
  'changelog',
  'share',
  'fork',
  'scoped-models',
  'llama',
  'mcp',
  'reload',
  'copy',
  'bug',
  'quit',
]);

export const PI_BUILTIN_RPC_COMMANDS: PiCommandInfo[] = [
  {
    name: 'compact',
    command: '/compact',
    description: '压缩当前会话上下文（可选附加压缩指引）',
    source: 'builtin',
    argumentHint: '[customInstructions]',
  },
  {
    name: 'model',
    command: '/model',
    description: '切换当前会话模型（支持 provider/modelId）',
    source: 'builtin',
    argumentHint: '<provider/modelId>',
  },
  {
    name: 'thinking',
    command: '/thinking',
    description: '设置推理思考深度（off|minimal|low|medium|high|xhigh|max）',
    source: 'builtin',
    argumentHint: '<level>',
  },
  {
    name: 'name',
    command: '/name',
    description: '修改当前 Pi 会话显示名称',
    source: 'builtin',
    argumentHint: '<name>',
  },
  {
    name: 'stats',
    command: '/stats',
    description: '查看当前会话 Token 用量、费用与上下文占比',
    source: 'builtin',
  },
  {
    name: 'session',
    command: '/session',
    description: '查看当前会话信息与统计（同 /stats）',
    source: 'builtin',
  },
  {
    name: 'bash',
    command: '/bash',
    description: '执行本地 Shell 命令并将结果注入上下文',
    source: 'builtin',
    argumentHint: '<command>',
  },
  {
    name: 'export',
    command: '/export',
    description: '将当前会话导出为独立 HTML 文件',
    source: 'builtin',
    argumentHint: '[outputPath]',
  },
  {
    name: 'clone',
    command: '/clone',
    description: '在当前位置克隆出一条新的 Pi 会话分支',
    source: 'builtin',
  },
  {
    name: 'abort',
    command: '/abort',
    description: '中止当前正在进行的 Pi 生成或工具执行',
    source: 'builtin',
  },
  {
    name: 'clear-queue',
    command: '/clear-queue',
    description: '清空排队中的 steer 与 follow-up 消息',
    source: 'builtin',
  },
];

/**
 * 解析 Pi 斜杠命令及 ! / !! Shell 快捷语法。
 * 技能 (/skill:*)、Prompt 模板 (/template)、扩展命令及普通自然语言均作为 kind="prompt" 透传给 Pi。
 */
export function parsePiSlashCommand(rawInput: string): ParsedPiSlashCommand {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { kind: 'prompt', message: '' };
  }

  // Shell 快捷语法：!!<cmd> 不进入上下文，!<cmd> 进入上下文
  if (trimmed.startsWith('!!')) {
    const cmd = trimmed.slice(2).trim();
    if (cmd) {
      return { kind: 'bash', command: cmd, excludeFromContext: true };
    }
  } else if (trimmed.startsWith('!')) {
    const cmd = trimmed.slice(1).trim();
    if (cmd) {
      return { kind: 'bash', command: cmd, excludeFromContext: false };
    }
  }

  if (!trimmed.startsWith('/')) {
    return { kind: 'prompt', message: trimmed };
  }

  const firstSpace = trimmed.search(/\s/);
  const cmdName = (firstSpace === -1 ? trimmed.slice(1) : trimmed.slice(1, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();

  if (cmdName === 'compact') {
    return {
      kind: 'compact',
      ...(rest ? { customInstructions: rest } : {}),
    };
  }

  if (cmdName === 'model') {
    if (!rest) {
      return {
        kind: 'tui_only',
        commandName: 'model',
        hint: '请在 /model 后指定模型（如 /model provider/modelId），或在顶部控制栏直接切换模型。',
      };
    }
    const slashIdx = rest.indexOf('/');
    if (slashIdx > 0 && slashIdx < rest.length - 1) {
      return {
        kind: 'set_model',
        provider: rest.slice(0, slashIdx).trim(),
        modelId: rest.slice(slashIdx + 1).trim(),
      };
    }
    return { kind: 'set_model', modelId: rest };
  }

  if (cmdName === 'thinking') {
    const level = rest.toLowerCase();
    if (!level || !THINKING_LEVELS.has(level)) {
      return {
        kind: 'tui_only',
        commandName: 'thinking',
        hint: '请指定思考深度：/thinking <off|minimal|low|medium|high|xhigh|max>，或在顶部控制栏直接切换。',
      };
    }
    return { kind: 'set_thinking_level', level };
  }

  if (cmdName === 'name') {
    if (!rest) {
      return {
        kind: 'tui_only',
        commandName: 'name',
        hint: '请在 /name 后输入新的会话名称，或点击会话标题直接修改。',
      };
    }
    return { kind: 'set_session_name', name: rest };
  }

  if (cmdName === 'clone') {
    return { kind: 'clone' };
  }

  if (cmdName === 'export') {
    return {
      kind: 'export_html',
      ...(rest ? { outputPath: rest } : {}),
    };
  }

  if (cmdName === 'stats' || cmdName === 'session') {
    return { kind: 'get_session_stats' };
  }

  if (cmdName === 'bash') {
    if (!rest) {
      return {
        kind: 'tui_only',
        commandName: 'bash',
        hint: '请在 /bash 后输入需要执行的 Shell 命令（或直接使用 !命令）。',
      };
    }
    return { kind: 'bash', command: rest, excludeFromContext: false };
  }

  if (cmdName === 'abort') {
    return { kind: 'abort' };
  }

  if (cmdName === 'clear-queue') {
    return { kind: 'clear_queue' };
  }

  if (TUI_ONLY_COMMANDS.has(cmdName)) {
    return {
      kind: 'tui_only',
      commandName: cmdName,
      hint: `指令 /${cmdName} 属于 Pi 交互终端专属命令，请点击「在终端接管 pi」使用该 TUI 交互能力。`,
    };
  }

  // /skill:xxx、Prompt Templates (/xxx) 与自定义扩展命令均直接透传给 Pi
  return { kind: 'prompt', message: trimmed };
}
