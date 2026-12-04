import {
  CheckCircle2,
  Cpu,
  FolderSearch,
  KeyRound,
  Loader2,
  Settings,
  Sliders,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  AgentAdapterName,
  DiscoveredWorkspaceRepo,
  SaveSettingsRequest,
  SettingsSnapshot,
  TestConnectionResult,
} from '../../shared/ipc-types.js';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (snap: SettingsSnapshot) => void;
  onWorkspacesImported?: (addedCount: number) => void;
}

type SettingsTab = 'agent' | 'router' | 'general';

type RouterPresetId =
  | 'auto'
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'deepseek'
  | 'ollama'
  | 'dashscope'
  | 'custom-openai';

const ROUTER_PRESETS: Array<{
  id: RouterPresetId;
  label: string;
  provider: 'auto' | 'openai' | 'gemini' | 'anthropic' | 'ollama' | 'pi';
  defaultModel: string;
  defaultBaseUrl: string;
  secretKeyName: string;
}> = [
  {
    id: 'auto',
    label: '自动检测',
    provider: 'auto',
    defaultModel: '',
    defaultBaseUrl: '',
    secretKeyName: 'ROUTER_LLM_API_KEY',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    provider: 'openai',
    defaultModel: 'gpt-4o-mini',
    defaultBaseUrl: 'https://api.openai.com/v1',
    secretKeyName: 'OPENAI_API_KEY',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    provider: 'gemini',
    defaultModel: 'gemini-2.5-flash',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    secretKeyName: 'GEMINI_API_KEY',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    provider: 'anthropic',
    defaultModel: 'claude-3-5-haiku-latest',
    defaultBaseUrl: 'https://api.anthropic.com',
    secretKeyName: 'ANTHROPIC_API_KEY',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    provider: 'openai',
    defaultModel: 'deepseek-chat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    secretKeyName: 'ROUTER_LLM_API_KEY',
  },
  {
    id: 'ollama',
    label: 'Ollama 本地',
    provider: 'ollama',
    defaultModel: 'qwen2.5:7b',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    secretKeyName: 'OLLAMA_API_KEY',
  },
  {
    id: 'dashscope',
    label: '阿里云百炼',
    provider: 'openai',
    defaultModel: 'deepseek-v4.1-flash-1017',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    secretKeyName: 'DASHSCOPE_API_KEY',
  },
  {
    id: 'custom-openai',
    label: '自定义兼容',
    provider: 'openai',
    defaultModel: 'gpt-4o-mini',
    defaultBaseUrl: '',
    secretKeyName: 'ROUTER_LLM_API_KEY',
  },
];

function inferPresetId(snap: SettingsSnapshot): RouterPresetId {
  const { provider, baseUrl } = snap.routerLlm;
  if (provider === 'auto') return 'auto';
  if (provider === 'gemini') return 'gemini';
  if (provider === 'anthropic') return 'anthropic';
  if (provider === 'ollama') return 'ollama';
  if (provider === 'openai') {
    if (baseUrl.includes('aliyuncs.com')) return 'dashscope';
    if (baseUrl.includes('deepseek.com')) return 'deepseek';
    if (!baseUrl || baseUrl.includes('api.openai.com')) return 'openai';
    return 'custom-openai';
  }
  return 'auto';
}

function getSecretKeyForPreset(presetId: RouterPresetId, provider: string): string {
  const found = ROUTER_PRESETS.find((p) => p.id === presetId);
  if (found) return found.secretKeyName;
  if (provider === 'gemini') return 'GEMINI_API_KEY';
  if (provider === 'anthropic') return 'ANTHROPIC_API_KEY';
  if (provider === 'ollama') return 'OLLAMA_API_KEY';
  return 'ROUTER_LLM_API_KEY';
}

export function SettingsModal({
  open,
  onClose,
  onSaved,
  onWorkspacesImported,
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const [tab, setTab] = useState<SettingsTab>('agent');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testingDecision, setTestingDecision] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [decisionTestResult, setDecisionTestResult] = useState<TestConnectionResult | null>(null);

  const [snap, setSnap] = useState<SettingsSnapshot | null>(null);

  // Agent form state
  const [defaultAgent, setDefaultAgent] = useState<AgentAdapterName>('pi');
  const [piBinary, setPiBinary] = useState('pi');
  const [piModel, setPiModel] = useState('');
  const [piApproveProjectResources, setPiApproveProjectResources] = useState(true);
  const [claudeBinary, setClaudeBinary] = useState('claude');
  const [claudeModel, setClaudeModel] = useState('');
  const [claudePerm, setClaudePerm] = useState('acceptEdits');
  const [codexBinary, setCodexBinary] = useState('codex');
  const [codexModel, setCodexModel] = useState('');
  const [codexSandbox, setCodexSandbox] = useState('');
  const [antigravityBinary, setAntigravityBinary] = useState('agy');
  const [antigravityModel, setAntigravityModel] = useState('');
  const [antigravityMode, setAntigravityMode] = useState('accept-edits');
  const [customBinary, setCustomBinary] = useState('');
  const [customRunArgsText, setCustomRunArgsText] = useState('{{prompt}}');

  // Router LLM form state
  const [presetId, setPresetId] = useState<RouterPresetId>('auto');
  const [routerProvider, setRouterProvider] = useState<SettingsSnapshot['routerLlm']['provider']>('auto');
  const [routerModel, setRouterModel] = useState('');
  const [routerBaseUrl, setRouterBaseUrl] = useState('');
  const [routerThinking, setRouterThinking] = useState('off');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [showAdvancedPreRouter, setShowAdvancedPreRouter] = useState(false);
  const [preRouterEnabled, setPreRouterEnabled] = useState(false);
  const [preRouterModel, setPreRouterModel] = useState('decision-model-preview');
  const [preRouterBaseUrl, setPreRouterBaseUrl] = useState('');

  // General & batch workspace scan state
  const [shortcut, setShortcut] = useState('CommandOrControl+Shift+R');
  const [scannedRepos, setScannedRepos] = useState<DiscoveredWorkspaceRepo[]>([]);
  const [selectedRepoPaths, setSelectedRepoPaths] = useState<Set<string>>(new Set());

  const hydrateFromSnapshot = useCallback((data: SettingsSnapshot) => {
    setSnap(data);
    setDefaultAgent(data.defaultAgent);
    setPiBinary(data.agents.pi.binary);
    setPiModel(data.agents.pi.model);
    setPiApproveProjectResources(data.agents.pi.approveProjectResources);
    setClaudeBinary(data.agents.claudeCode.binary);
    setClaudeModel(data.agents.claudeCode.model);
    setClaudePerm(data.agents.claudeCode.permissionMode);
    setCodexBinary(data.agents.codex.binary);
    setCodexModel(data.agents.codex.model);
    setCodexSandbox(data.agents.codex.sandbox);
    setAntigravityBinary(data.agents.antigravity.binary);
    setAntigravityModel(data.agents.antigravity.model);
    setAntigravityMode(data.agents.antigravity.mode);
    setCustomBinary(data.agents.custom.binary);
    setCustomRunArgsText(data.agents.custom.runArgs.join(' '));

    setPresetId(inferPresetId(data));
    setRouterProvider(data.routerLlm.provider);
    setRouterModel(data.routerLlm.model);
    setRouterBaseUrl(data.routerLlm.baseUrl);
    setRouterThinking(data.routerLlm.thinking);
    setApiKeyInput('');
    setClearSecret(false);

    setPreRouterEnabled(data.decisionPreRouter.enabled);
    setPreRouterModel(data.decisionPreRouter.model);
    setPreRouterBaseUrl(data.decisionPreRouter.baseUrl);
    setShortcut(data.desktop.quickLaunchShortcut);
    setTestResult(null);
    setDecisionTestResult(null);
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await window.routerDesktop.getSettings();
      hydrateFromSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [hydrateFromSnapshot]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      void loadSettings();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, loadSettings]);

  const handleSelectPreset = (nextId: RouterPresetId) => {
    setPresetId(nextId);
    const preset = ROUTER_PRESETS.find((p) => p.id === nextId);
    if (!preset) return;
    setRouterProvider(preset.provider);
    setRouterModel(preset.defaultModel);
    setRouterBaseUrl(preset.defaultBaseUrl);
    setApiKeyInput('');
    setClearSecret(false);
    setTestResult(null);
  };

  const activeSecretKeyName = getSecretKeyForPreset(presetId, routerProvider);
  const activeSecretStatus = snap?.secrets[activeSecretKeyName];

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.routerDesktop.testRouterConnection({
        provider: routerProvider,
        model: routerModel,
        baseUrl: routerBaseUrl,
        thinking: routerThinking,
        apiKey: apiKeyInput.trim() || undefined,
        secretKeyName: activeSecretKeyName,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        label: routerModel || routerProvider,
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestDecisionConnection = async () => {
    setTestingDecision(true);
    setDecisionTestResult(null);
    try {
      const res = await window.routerDesktop.testDecisionConnection({
        model: preRouterModel,
        baseUrl: preRouterBaseUrl,
        routerBaseUrl,
        apiKey: apiKeyInput.trim() || undefined,
        secretKeyName: activeSecretKeyName,
      });
      setDecisionTestResult(res);
    } catch (err) {
      setDecisionTestResult({
        ok: false,
        latencyMs: 0,
        label: preRouterModel || 'decision-model-preview',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingDecision(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const secrets: Record<string, string | null> = {};
      if (clearSecret) {
        secrets[activeSecretKeyName] = null;
      } else if (apiKeyInput.trim()) {
        secrets[activeSecretKeyName] = apiKeyInput.trim();
      }

      const payload: SaveSettingsRequest = {
        defaultAgent,
        agents: {
          pi: {
            binary: piBinary,
            model: piModel,
            approveProjectResources: piApproveProjectResources,
          },
          claudeCode: { binary: claudeBinary, model: claudeModel, permissionMode: claudePerm },
          codex: { binary: codexBinary, model: codexModel, sandbox: codexSandbox },
          antigravity: {
            binary: antigravityBinary,
            model: antigravityModel,
            mode: antigravityMode,
          },
          custom: {
            binary: customBinary,
            runArgs: customRunArgsText.split(/\s+/).filter(Boolean),
          },
        },
        routerLlm: {
          provider: routerProvider,
          model: routerModel,
          baseUrl: routerBaseUrl,
          thinking: routerThinking,
        },
        decisionPreRouter: {
          enabled: preRouterEnabled,
          model: preRouterModel,
          baseUrl: preRouterBaseUrl,
        },
        desktop: {
          quickLaunchShortcut: shortcut,
        },
        ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
      };

      const updated = await window.routerDesktop.saveSettings(payload);
      hydrateFromSnapshot(updated);
      onSaved?.(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleScanDir = async () => {
    setScanning(true);
    try {
      const res = await window.routerDesktop.scanWorkspaceDir();
      if (!res.cancelled) {
        setScannedRepos(res.candidates);
        setSelectedRepoPaths(new Set(res.candidates.map((c) => c.path)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const handleImportScanned = async () => {
    const paths = Array.from(selectedRepoPaths);
    if (paths.length === 0) return;
    try {
      const res = await window.routerDesktop.addWorkspaces(paths);
      onWorkspacesImported?.(res.added.length);
      setScannedRepos([]);
      setSelectedRepoPaths(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      className="ra-dialog w-full max-w-2xl overflow-hidden"
    >
      <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
        <div className="flex items-center gap-2">
          <Settings className="h-4 w-4 text-indigo-300" />
          <h1 id={titleId} className="text-sm font-semibold text-zinc-100">
            RouterAgent 全局配置与引擎设置
          </h1>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭设置窗口"
          className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 导航 Tabs */}
      <div className="flex gap-1 border-b border-white/[0.06] bg-black/20 px-5 py-2 text-xs">
        {[
          { id: 'agent' as const, label: '执行 Agent', icon: Cpu },
          { id: 'router' as const, label: '路由模型 & 密钥', icon: KeyRound },
          { id: 'general' as const, label: '快捷键 & 批量扫描', icon: Sliders },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors ${
                active
                  ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/30'
                  : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200 border border-transparent'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="ra-scroll max-h-[62vh] space-y-4 overflow-y-auto px-5 py-4 text-xs">
        {loading && !snap ? (
          <div className="flex items-center justify-center gap-2 py-12 text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
            <span>正在加载配置并探测本地 Agent CLI...</span>
          </div>
        ) : (
          <>
            {error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-950/35 px-3.5 py-2.5 text-rose-200">
                {error}
              </div>
            )}

            {tab === 'agent' && (
              <div className="space-y-4">
                <div>
                  <div className="mb-2 text-[11px] font-medium text-zinc-300">
                    选择默认下游 AI 编程引擎（新会话将使用所选引擎）
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {(snap?.detectedAgents ?? []).map((item) => {
                      const selected = defaultAgent === item.name;
                      return (
                        <button
                          key={item.name}
                          type="button"
                          onClick={() => setDefaultAgent(item.name)}
                          className={`flex items-start justify-between rounded-xl border p-3 text-left transition-colors ${
                            selected
                              ? 'border-indigo-400/50 bg-indigo-500/15'
                              : 'border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.06]'
                          }`}
                        >
                          <div>
                            <div className="font-medium text-zinc-100">{item.displayName}</div>
                            <div className="mt-0.5 font-mono text-[10.5px] text-zinc-400">
                              {item.binary || '自定义命令'}
                            </div>
                          </div>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              item.installed
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-zinc-700/50 text-zinc-400'
                            }`}
                          >
                            {item.installed ? '已就绪' : '未检测到'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 当前选中 Agent 的参数表单 */}
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                  <div className="font-medium text-zinc-200">
                    {defaultAgent} 运行参数配置
                  </div>

                  {defaultAgent === 'pi' && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-2 gap-3">
                        <label className="space-y-1">
                          <span className="text-zinc-400">可执行文件</span>
                          <input
                            value={piBinary}
                            onChange={(e) => setPiBinary(e.target.value)}
                            className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-zinc-400">指定模型（留空用默认）</span>
                          <input
                            value={piModel}
                            onChange={(e) => setPiModel(e.target.value)}
                            placeholder="留空继承 pi 默认"
                            className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                          />
                        </label>
                      </div>

                      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/[0.06] bg-black/25 px-3 py-2 text-[11.5px] text-zinc-300">
                        <input
                          type="checkbox"
                          checked={piApproveProjectResources}
                          onChange={(e) => setPiApproveProjectResources(e.target.checked)}
                          className="h-3.5 w-3.5 accent-indigo-500"
                        />
                        <span>自动信任受管工作区的项目级 Skills / Prompts / Extensions（传递 --approve）</span>
                      </label>
                    </div>
                  )}

                  {defaultAgent === 'claude-code' && (
                    <div className="grid grid-cols-3 gap-3">
                      <label className="space-y-1">
                        <span className="text-zinc-400">可执行文件</span>
                        <input
                          value={claudeBinary}
                          onChange={(e) => setClaudeBinary(e.target.value)}
                          className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">模型（可选）</span>
                        <input
                          value={claudeModel}
                          onChange={(e) => setClaudeModel(e.target.value)}
                          placeholder="sonnet / opus"
                          className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">权限模式</span>
                        <select
                          value={claudePerm}
                          onChange={(e) => setClaudePerm(e.target.value)}
                          className="w-full rounded-lg border border-white/10 bg-black/60 px-2.5 py-1.5 font-mono text-zinc-100"
                        >
                          <option value="acceptEdits">acceptEdits (推荐)</option>
                          <option value="auto">auto</option>
                          <option value="default">default</option>
                          <option value="dontAsk">dontAsk</option>
                          <option value="bypassPermissions">bypassPermissions</option>
                          <option value="plan">plan</option>
                        </select>
                      </label>
                    </div>
                  )}

                  {defaultAgent === 'codex' && (
                    <div className="grid grid-cols-3 gap-3">
                      <label className="space-y-1">
                        <span className="text-zinc-400">可执行文件</span>
                        <input
                          value={codexBinary}
                          onChange={(e) => setCodexBinary(e.target.value)}
                          className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">模型（可选）</span>
                        <input
                          value={codexModel}
                          onChange={(e) => setCodexModel(e.target.value)}
                          placeholder="留空用默认"
                          className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">沙箱模式</span>
                        <select
                          value={codexSandbox}
                          onChange={(e) => setCodexSandbox(e.target.value)}
                          className="w-full rounded-lg border border-white/10 bg-black/60 px-2.5 py-1.5 font-mono text-zinc-100"
                        >
                          <option value="">默认</option>
                          <option value="workspace-write">workspace-write</option>
                          <option value="read-only">read-only</option>
                          <option value="danger-full-access">danger-full-access</option>
                        </select>
                      </label>
                    </div>
                  )}

                  {defaultAgent === 'antigravity' && (
                    <div className="grid grid-cols-3 gap-3">
                      <label className="space-y-1">
                        <span className="text-zinc-400">可执行文件</span>
                        <input
                          value={antigravityBinary}
                          onChange={(e) => setAntigravityBinary(e.target.value)}
                          className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">模型（可选）</span>
                        <input
                          value={antigravityModel}
                          onChange={(e) => setAntigravityModel(e.target.value)}
                          placeholder="留空用默认"
                          className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-zinc-400">执行模式</span>
                        <select
                          value={antigravityMode}
                          onChange={(e) => setAntigravityMode(e.target.value)}
                          className="w-full rounded-lg border border-white/10 bg-black/60 px-2.5 py-1.5 font-mono text-zinc-100"
                        >
                          <option value="accept-edits">accept-edits (推荐)</option>
                          <option value="auto">auto</option>
                          <option value="plan">plan (只读规划)</option>
                          <option value="bypass">bypass (跳过权限确认)</option>
                        </select>
                      </label>
                    </div>
                  )}

                  {defaultAgent === 'custom' && (
                    <div className="space-y-3">
                      <label className="block space-y-1">
                        <span className="text-zinc-400">可执行命令路径</span>
                        <input
                          value={customBinary}
                          onChange={(e) => setCustomBinary(e.target.value)}
                          placeholder="例如 /usr/local/bin/my-agent"
                          className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-zinc-400">
                          参数模板（空格分隔，支持 {'{{prompt}}'} {'{{sessionId}}'} {'{{cwd}}'}）
                        </span>
                        <input
                          value={customRunArgsText}
                          onChange={(e) => setCustomRunArgsText(e.target.value)}
                          className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                      </label>
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'router' && (
              <div className="space-y-4">
                <div>
                  <div className="mb-2 text-[11px] font-medium text-zinc-300">
                    常用厂商预设（点击快速填充，密钥以 0600 权限存入 ~/.router-agent/.env）
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {ROUTER_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelectPreset(p.id)}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          presetId === p.id
                            ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                            : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                  <div className="grid grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="text-zinc-400">Provider</span>
                      <select
                        value={routerProvider}
                        onChange={(e) =>
                          setRouterProvider(e.target.value as SettingsSnapshot['routerLlm']['provider'])
                        }
                        className="w-full rounded-lg border border-white/10 bg-black/60 px-2.5 py-1.5 font-mono text-zinc-100"
                      >
                        <option value="auto">auto (自动检测)</option>
                        <option value="openai">openai (OpenAI / 兼容接口)</option>
                        <option value="gemini">gemini</option>
                        <option value="anthropic">anthropic</option>
                        <option value="ollama">ollama (本地)</option>
                        <option value="pi">pi (无状态子进程兜底)</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-zinc-400">模型名称</span>
                      <input
                        value={routerModel}
                        onChange={(e) => setRouterModel(e.target.value)}
                        placeholder="留空按 provider 默认"
                        className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-zinc-400">Base URL（可选，支持中转代理 / 本地端点）</span>
                    <input
                      value={routerBaseUrl}
                      onChange={(e) => setRouterBaseUrl(e.target.value)}
                      placeholder="例如 https://api.openai.com/v1 或 http://127.0.0.1:11434/v1"
                      className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                    />
                  </label>

                  {routerProvider !== 'ollama' && routerProvider !== 'pi' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-zinc-400">
                          API Key ({activeSecretKeyName})
                          {activeSecretStatus?.configured && !clearSecret && (
                            <span className="ml-2 font-mono text-[10.5px] text-emerald-300">
                              已配置 {activeSecretStatus.masked} ({activeSecretStatus.source})
                            </span>
                          )}
                        </span>
                        {activeSecretStatus?.configured && (
                          <button
                            type="button"
                            onClick={() => {
                              setClearSecret((v) => !v);
                              setApiKeyInput('');
                            }}
                            className="inline-flex items-center gap-1 text-[10.5px] text-rose-300 hover:underline"
                          >
                            <Trash2 className="h-3 w-3" />
                            {clearSecret ? '撤销清除' : '清除已存 Key'}
                          </button>
                        )}
                      </div>
                      <input
                        type="password"
                        value={apiKeyInput}
                        disabled={clearSecret}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                        placeholder={
                          clearSecret
                            ? '保存后将移除该 Key'
                            : activeSecretStatus?.configured
                              ? '留空保留当前密钥，或输入新密钥覆盖'
                              : '粘贴 API Key（不会明文写入 config.json）'
                        }
                        className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100 disabled:opacity-50"
                      />
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      disabled={testing}
                      onClick={() => void handleTestConnection()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/30 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                    >
                      {testing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      测试路由模型连接
                    </button>

                    {testResult && (
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] ${
                          testResult.ok ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {testResult.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5" />
                        )}
                        {testResult.detail}
                      </span>
                    )}
                  </div>
                </div>

                {/* 可选高级项：Layer 0.5 预路由 */}
                <div className="rounded-xl border border-white/[0.06] bg-black/20 p-3">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedPreRouter((v) => !v)}
                    className="flex w-full items-center justify-between text-left text-[11px] font-medium text-zinc-400 hover:text-zinc-200"
                  >
                    <span>高级选项：Layer 0.5 决策预路由 (SystemOne / 百炼专用)</span>
                    <span>{showAdvancedPreRouter ? '收起' : '展开'}</span>
                  </button>
                  {showAdvancedPreRouter && (
                    <div className="mt-3 space-y-2.5 border-t border-white/[0.06] pt-3">
                      <label className="flex items-center gap-2 text-zinc-300">
                        <input
                          type="checkbox"
                          checked={preRouterEnabled}
                          onChange={(e) => setPreRouterEnabled(e.target.checked)}
                          className="rounded border-white/20 bg-black/40"
                        />
                        启用 Layer 0.5 决策模型预路由（默认关闭）
                      </label>
                      <div className="grid grid-cols-2 gap-2.5">
                        <input
                          value={preRouterModel}
                          onChange={(e) => setPreRouterModel(e.target.value)}
                          placeholder="decision-model-preview"
                          className="rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                        <input
                          value={preRouterBaseUrl}
                          onChange={(e) => setPreRouterBaseUrl(e.target.value)}
                          placeholder="SystemOne Base URL（留空继承上方）"
                          className="rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                        />
                      </div>
                      <div className="flex items-center justify-between pt-0.5">
                        <button
                          type="button"
                          disabled={testingDecision}
                          onClick={() => void handleTestDecisionConnection()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-400/30 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
                        >
                          {testingDecision ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          测试决策模型连接
                        </button>
                        {decisionTestResult && (
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] ${
                              decisionTestResult.ok ? 'text-emerald-300' : 'text-rose-300'
                            }`}
                          >
                            {decisionTestResult.ok ? (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5" />
                            )}
                            {decisionTestResult.detail}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'general' && (
              <div className="space-y-4">
                <div className="space-y-2 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                  <label className="block space-y-1">
                    <span className="font-medium text-zinc-200">全局悬浮快搜快捷键</span>
                    <input
                      value={shortcut}
                      onChange={(e) => setShortcut(e.target.value)}
                      placeholder="CommandOrControl+Shift+R"
                      className="w-full rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 font-mono text-zinc-100"
                    />
                    <span className="block text-[10.5px] text-zinc-400">
                      Electron 快捷键格式，例如 CommandOrControl+Shift+R 或 Alt+Space，保存后立即生效。
                    </span>
                  </label>
                </div>

                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-medium text-zinc-200">从父目录批量扫描工作区</div>
                      <div className="text-[10.5px] text-zinc-400">
                        选择一个代码根目录（如 ~/Projects），自动识别其中的 Git/代码仓库并勾选导入。
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={scanning}
                      onClick={() => void handleScanDir()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-400/30 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
                    >
                      {scanning ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <FolderSearch className="h-3.5 w-3.5" />
                      )}
                      选择目录扫描
                    </button>
                  </div>

                  {scannedRepos.length > 0 && (
                    <div className="space-y-2 border-t border-white/[0.06] pt-3">
                      <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                        {scannedRepos.map((repo) => {
                          const checked = selectedRepoPaths.has(repo.path);
                          return (
                            <label
                              key={repo.path}
                              className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.06] bg-black/30 px-2.5 py-1.5 hover:bg-white/[0.04]"
                            >
                              <span className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {
                                    setSelectedRepoPaths((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(repo.path)) next.delete(repo.path);
                                      else next.add(repo.path);
                                      return next;
                                    });
                                  }}
                                />
                                <span className="font-medium text-zinc-200">{repo.name}</span>
                              </span>
                              <span className="font-mono text-[10.5px] text-zinc-400">
                                {repo.techStack.join(', ') || (repo.isGit ? 'Git' : 'Dir')}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handleImportScanned()}
                          className="rounded-lg bg-emerald-500/20 px-3 py-1.5 font-medium text-emerald-200 hover:bg-emerald-500/30"
                        >
                          导入已选 ({selectedRepoPaths.size})
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {snap && (
                  <div className="space-y-1 rounded-xl border border-white/[0.06] bg-black/30 p-3 font-mono text-[10.5px] text-zinc-400">
                    <div className="truncate">配置路径: {snap.configPath}</div>
                    <div className="truncate">密钥文件: {snap.envPath}</div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-white/[0.08] bg-black/25 px-5 py-3">
        <span className="text-[11px] text-zinc-400">
          {snap?.routerResolution ? `当前解析: ${snap.routerResolution.label} (${snap.routerResolution.source})` : ''}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/[0.08]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving || loading}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-indigo-400 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            保存并立即生效
          </button>
        </div>
      </div>
    </dialog>
  );
}
