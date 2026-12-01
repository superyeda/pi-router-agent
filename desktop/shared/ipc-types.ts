import type {
  AgentAdapterName,
  DetectedAgentInfo,
  DiscoveredWorkspaceRepo,
  JobManagerStats,
  JobRecord,
  PiAgentMessage,
  PiBashResult,
  PiCommandInfo,
  PiCompactionResult,
  PiExtensionUiRequest,
  PiExtensionUiResponse,
  PiModelInfo,
  PiSessionState,
  PiSessionStats,
  RouterCallKind,
  RouterLlmResolution,
  RouterMetricsRow,
  RoutingCandidate,
  RoutingDecision,
  RoutingLogRecord,
  SecretEnvStatusItem,
  SessionCard,
  WorkspaceProfile,
} from 'pi-router-agent/core';

export type {
  AgentAdapterName,
  DetectedAgentInfo,
  DiscoveredWorkspaceRepo,
  JobManagerStats,
  JobRecord,
  PiAgentMessage,
  PiBashResult,
  PiCommandInfo,
  PiCompactionResult,
  PiExtensionUiRequest,
  PiExtensionUiResponse,
  PiModelInfo,
  PiSessionState,
  PiSessionStats,
  RouterCallKind,
  RouterLlmResolution,
  RouterMetricsRow,
  RoutingCandidate,
  RoutingDecision,
  RoutingLogRecord,
  SecretEnvStatusItem,
  SessionCard,
  WorkspaceProfile,
};

export interface ToolStep {
  id: string;
  toolName: string;
  summary: string;
  status: 'running' | 'done' | 'error';
  startedAt: string;
  durationMs?: number;
}

export interface JobRoutingMeta {
  decision: RoutingDecision;
  clarified: boolean;
  latencyMs: number;
  isNewSession: boolean;
}

export interface LiveJobState {
  jobId: string;
  sessionId: string;
  workspaceId: string;
  prompt: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  queueDepth?: number;
  routing?: JobRoutingMeta;
  tools: ToolStep[];
  output: string;
  errorMessage?: string;
  durationMs?: number;
  createdAt: string;
}

export interface PendingClarification {
  id: string;
  prompt: string;
  decision: RoutingDecision;
  workspaces: WorkspaceProfile[];
  createdAt: string;
  sourceWindow: 'main' | 'quick';
}

export interface ParsedJobLog {
  jobId: string;
  prompt: string;
  tools: ToolStep[];
  reply: string;
  raw: string;
  completedBanner?: string;
}

export interface DoctorReport {
  configPath: string;
  envPath: string;
  dbPath: string;
  piHealth: { ok: boolean; detail: string };
  defaultAgent: AgentAdapterName;
  agentHealth: { ok: boolean; detail: string };
  detectedAgents: DetectedAgentInfo[];
  routerModel: string;
  routerResolution: RouterLlmResolution;
  llmProbe?: TestConnectionResult;
  decisionProbe?: TestConnectionResult;
  workspaceCount: number;
  workspacePaths: string[];
  resetLocks: number;
  quickLaunchShortcut: string;
  detectedTerminal: string;
}

export interface SettingsSnapshot {
  configPath: string;
  envPath: string;
  defaultAgent: AgentAdapterName;
  workspaceOverrides: Record<string, AgentAdapterName>;
  agents: {
    pi: {
      binary: string;
      model: string;
      provider: string;
      thinking: string;
      approveProjectResources: boolean;
    };
    claudeCode: { binary: string; model: string; permissionMode: string };
    codex: { binary: string; model: string; sandbox: string };
    geminiCli: { binary: string; model: string; approvalMode: string };
    custom: { binary: string; runArgs: string[]; attachArgs: string[] };
  };
  routerLlm: {
    provider: 'auto' | 'openai' | 'gemini' | 'anthropic' | 'ollama' | 'pi';
    model: string;
    baseUrl: string;
    thinking: string;
  };
  decisionPreRouter: {
    enabled: boolean;
    model: string;
    baseUrl: string;
  };
  desktop: {
    quickLaunchShortcut: string;
  };
  secrets: Record<string, SecretEnvStatusItem>;
  detectedAgents: DetectedAgentInfo[];
  routerResolution: RouterLlmResolution;
}

export interface SaveSettingsRequest {
  defaultAgent?: AgentAdapterName;
  workspaceOverrides?: Record<string, AgentAdapterName>;
  agents?: {
    pi?: {
      binary?: string;
      model?: string;
      provider?: string;
      thinking?: string;
      approveProjectResources?: boolean;
    };
    claudeCode?: { binary?: string; model?: string; permissionMode?: string };
    codex?: { binary?: string; model?: string; sandbox?: string };
    geminiCli?: { binary?: string; model?: string; approvalMode?: string };
    custom?: { binary?: string; runArgs?: string[]; attachArgs?: string[] };
  };
  routerLlm?: {
    provider?: 'auto' | 'openai' | 'gemini' | 'anthropic' | 'ollama' | 'pi';
    model?: string;
    baseUrl?: string;
    thinking?: string;
  };
  decisionPreRouter?: {
    enabled?: boolean;
    model?: string;
    baseUrl?: string;
  };
  desktop?: {
    quickLaunchShortcut?: string;
  };
  secrets?: Record<string, string | null>;
}

export interface TestConnectionRequest {
  provider?: 'auto' | 'openai' | 'gemini' | 'anthropic' | 'ollama' | 'pi';
  model?: string;
  baseUrl?: string;
  thinking?: string;
  apiKey?: string;
  secretKeyName?: string;
}

export interface TestConnectionResult {
  ok: boolean;
  latencyMs: number;
  label: string;
  detail: string;
}

export interface TestDecisionConnectionRequest {
  model?: string;
  baseUrl?: string;
  routerBaseUrl?: string;
  apiKey?: string;
  secretKeyName?: string;
}

export interface ScanWorkspaceDirResult {
  cancelled: boolean;
  parentDir?: string;
  candidates: DiscoveredWorkspaceRepo[];
}

export interface PickWorkspacesResult {
  cancelled: boolean;
  added: WorkspaceProfile[];
  skipped: string[];
  workspaces: WorkspaceProfile[];
}

export interface RemoveWorkspaceResult {
  ok: boolean;
  removedId?: string;
  workspaces: WorkspaceProfile[];
}

export interface InitialSnapshot {
  workspaces: WorkspaceProfile[];
  sessions: SessionCard[];
  jobs: JobRecord[];
  auditLogs: RoutingLogRecord[];
  routerMetrics: RouterMetricsRow[];
  stats: JobManagerStats;
  liveJobs: Record<string, LiveJobState>;
  pendingClarifications: PendingClarification[];
  routingInFlight: number;
  quickLaunchShortcut: string;
  carryOverTurnLimit: number;
  defaultAgent: AgentAdapterName;
  routerModelLabel: string;
  needsSetup: boolean;
}

export interface SubmitPromptRequest {
  prompt: string;
  dryRun?: boolean;
  forceRefresh?: boolean;
  sourceWindow?: 'main' | 'quick';
}

export interface SubmitPromptResponse {
  accepted: boolean;
  dryRun?: boolean;
  decision?: RoutingDecision;
  workspace?: WorkspaceProfile | null;
  session?: SessionCard | null;
  error?: string;
}

export interface ResolveClarificationRequest {
  clarifyId: string;
  candidate: RoutingCandidate | null;
}

export interface FixTargetRequest {
  prompt: string;
  auditLogId?: number;
  target: {
    workspaceId: string;
    action: 'reuse' | 'new' | 'carry_over';
    sessionId: string | null;
  };
}

export interface PiSessionSnapshot {
  sessionId: string;
  externalSessionId: string;
  workspaceId: string;
  connected: boolean;
  state: PiSessionState;
  stats: PiSessionStats | null;
  messages: PiAgentMessage[];
  commands: PiCommandInfo[];
  availableModels: PiModelInfo[];
  availableThinkingLevels: string[];
  pendingUiRequests: PiExtensionUiRequest[];
  queuedSteering: string[];
  queuedFollowUp: string[];
  statusEntries: Record<string, string>;
  widgets: Record<string, { lines: string[]; placement: 'aboveEditor' | 'belowEditor' }>;
}

export type PiLiveEvent =
  | { type: 'connected'; snapshot: PiSessionSnapshot }
  | { type: 'disconnected'; reason?: string }
  | { type: 'error'; message: string }
  | { type: 'state_changed'; state: Partial<PiSessionState> }
  | { type: 'messages_sync'; messages: PiAgentMessage[] }
  | { type: 'stats_updated'; stats: PiSessionStats }
  | { type: 'commands_updated'; commands: PiCommandInfo[] }
  | { type: 'agent_start' }
  | { type: 'agent_settled'; aborted: boolean }
  | { type: 'message_start'; message: PiAgentMessage }
  | {
      type: 'message_update';
      assistantMessageEvent: {
        type: string;
        contentIndex?: number;
        delta?: string;
        content?: string;
        id?: string;
        toolName?: string;
        toolCall?: unknown;
        error?: { errorMessage?: string };
      };
    }
  | { type: 'message_end'; message: PiAgentMessage }
  | {
      type: 'tool_execution_start';
      toolCallId?: string;
      toolName: string;
      args?: unknown;
    }
  | {
      type: 'tool_execution_update';
      toolCallId?: string;
      toolName: string;
      args?: unknown;
      partialResult?: unknown;
    }
  | {
      type: 'tool_execution_end';
      toolCallId?: string;
      toolName: string;
      result?: unknown;
      isError: boolean;
      durationMs?: number;
    }
  | { type: 'bash_execution_update'; id?: string; delta: string }
  | { type: 'compaction_start'; reason?: string }
  | { type: 'compaction_end'; result?: PiCompactionResult; aborted?: boolean; errorMessage?: string }
  | { type: 'auto_retry_start'; attempt: number; maxAttempts: number; delayMs: number; errorMessage?: string }
  | { type: 'auto_retry_end'; success: boolean; attempt: number; finalError?: string }
  | { type: 'queue_update'; steering: string[]; followUp: string[] }
  | { type: 'extension_ui_request'; request: PiExtensionUiRequest }
  | { type: 'extension_ui_resolved'; requestId: string }
  | { type: 'extension_error'; extensionPath?: string; event?: string; error: string };

export interface PiSendInputResult {
  ok: boolean;
  handledBy?: 'prompt' | 'steer' | 'followUp' | 'control' | 'tui_only';
  message?: string;
  disposition?: string;
}

export interface WorkspaceFileSuggestion {
  path: string;
  isDirectory: boolean;
}

export interface PiAutocompleteItem {
  value: string;
  label: string;
  description?: string;
}

export interface PiAutocompleteResult {
  items: PiAutocompleteItem[];
  prefix: string;
  source: 'pi-native' | 'fallback';
}

export interface PiApplyCompletionResult {
  lines: string[];
  cursorLine: number;
  cursorCol: number;
}

export type DesktopEvent =
  | { type: 'snapshot:sync'; payload: InitialSnapshot }
  | { type: 'routing:state'; payload: { inFlight: number } }
  | { type: 'routing:metrics'; payload: RouterMetricsRow[] }
  | {
      type: 'routing:receipt';
      payload: {
        jobId: string;
        session: SessionCard;
        workspace: WorkspaceProfile;
        routing: JobRoutingMeta;
        sourceWindow: 'main' | 'quick';
      };
    }
  | { type: 'routing:error'; payload: { prompt: string; message: string; sourceWindow: 'main' | 'quick' } }
  | { type: 'clarification:required'; payload: PendingClarification }
  | { type: 'clarification:resolved'; payload: { clarifyId: string; cancelled: boolean } }
  | { type: 'job:queued'; payload: { job: JobRecord; live: LiveJobState } }
  | { type: 'job:started'; payload: { job: JobRecord; live: LiveJobState } }
  | { type: 'job:tool_start'; payload: { jobId: string; step: ToolStep } }
  | {
      type: 'job:tool_end';
      payload: { jobId: string; toolName: string; isError: boolean; durationMs?: number };
    }
  | { type: 'job:text_delta'; payload: { jobId: string; delta: string } }
  | {
      type: 'job:completed';
      payload: {
        job: JobRecord;
        session: SessionCard | null;
        durationMs: number;
        reply: string;
      };
    }
  | {
      type: 'job:failed';
      payload: {
        job: JobRecord;
        errorMessage: string;
        durationMs: number;
      };
    }
  | { type: 'stats:changed'; payload: JobManagerStats }
  | { type: 'ui:focus_session'; payload: { sessionId: string } }
  | { type: 'pi:event'; payload: { sessionId: string; event: PiLiveEvent } }
  | { type: 'terminal:data'; payload: { sessionId: string; data: string } }
  | { type: 'terminal:exit'; payload: { sessionId: string; exitCode: number; error?: string } };

export interface RouterDesktopApi {
  getSnapshot(includeArchived?: boolean): Promise<InitialSnapshot>;
  submitPrompt(req: SubmitPromptRequest): Promise<SubmitPromptResponse>;
  resolveClarification(req: ResolveClarificationRequest): Promise<{ ok: boolean }>;
  fixTarget(req: FixTargetRequest): Promise<{ job: JobRecord; session: SessionCard }>;
  getSessionJobs(sessionId: string): Promise<{ jobs: JobRecord[]; logs: Record<string, ParsedJobLog> }>;
  getJobLog(jobId: string): Promise<ParsedJobLog | null>;
  refreshWorkspaces(): Promise<WorkspaceProfile[]>;
  pickWorkspaces(): Promise<PickWorkspacesResult>;
  addWorkspaces(paths: string[]): Promise<PickWorkspacesResult>;
  scanWorkspaceDir(): Promise<ScanWorkspaceDirResult>;
  removeWorkspace(workspaceId: string): Promise<RemoveWorkspaceResult>;
  archiveSession(sessionId: string): Promise<{ ok: boolean }>;
  attachSession(sessionId: string): Promise<{ ok: boolean; terminal: string }>;
  getPiCommands(workspaceId?: string): Promise<PiCommandInfo[]>;
  piConnectSession(sessionId: string): Promise<PiSessionSnapshot>;
  piDisconnectSession(sessionId: string): Promise<{ ok: boolean }>;
  piRefreshSession(sessionId: string): Promise<PiSessionSnapshot>;
  piSendInput(req: {
    sessionId: string;
    input: string;
    mode?: 'prompt' | 'steer' | 'followUp';
  }): Promise<PiSendInputResult>;
  piAbort(sessionId: string): Promise<{ ok: boolean }>;
  piClearQueue(sessionId: string): Promise<{ steering: string[]; followUp: string[] }>;
  piSetModel(req: { sessionId: string; provider: string; modelId: string }): Promise<PiModelInfo>;
  piSetThinkingLevel(req: { sessionId: string; level: string }): Promise<{ ok: boolean }>;
  piCompact(req: { sessionId: string; customInstructions?: string }): Promise<{
    ok: boolean;
    summary?: string;
    skipped?: boolean;
    message?: string;
  }>;
  piListFiles(req: {
    sessionId: string;
    query?: string;
    limit?: number;
  }): Promise<WorkspaceFileSuggestion[]>;
  piPickFiles(sessionId: string): Promise<{
    cancelled: boolean;
    files: WorkspaceFileSuggestion[];
  }>;
  piAutocomplete(req: {
    sessionId: string;
    lines: string[];
    cursorLine: number;
    cursorCol: number;
    force?: boolean;
  }): Promise<PiAutocompleteResult | null>;
  piApplyCompletion(req: {
    sessionId: string;
    lines: string[];
    cursorLine: number;
    cursorCol: number;
    item: PiAutocompleteItem;
    prefix: string;
  }): Promise<PiApplyCompletionResult>;
  terminalOpen(req: {
    sessionId: string;
    cols: number;
    rows: number;
  }): Promise<{ ok: boolean; replay?: string }>;
  terminalWrite(req: { sessionId: string; data: string }): Promise<{ ok: boolean }>;
  terminalResize(req: {
    sessionId: string;
    cols: number;
    rows: number;
  }): Promise<{ ok: boolean }>;
  terminalClose(sessionId: string): Promise<{ ok: boolean }>;
  piRunBash(req: {
    sessionId: string;
    command: string;
    excludeFromContext?: boolean;
  }): Promise<PiBashResult>;
  piAbortBash(sessionId: string): Promise<{ ok: boolean }>;
  piSetSessionName(req: { sessionId: string; name: string }): Promise<{ ok: boolean }>;
  piExportHtml(req: { sessionId: string; outputPath?: string }): Promise<{ path: string }>;
  piRespondExtensionUi(req: {
    sessionId: string;
    response: PiExtensionUiResponse;
  }): Promise<{ ok: boolean }>;
  runDoctor(options?: { probe?: boolean }): Promise<DoctorReport>;
  getSettings(): Promise<SettingsSnapshot>;
  saveSettings(req: SaveSettingsRequest): Promise<SettingsSnapshot>;
  testRouterConnection(req?: TestConnectionRequest): Promise<TestConnectionResult>;
  testDecisionConnection(req?: TestDecisionConnectionRequest): Promise<TestConnectionResult>;
  openMainWindow(focusSessionId?: string): Promise<void>;
  hideQuickWindow(): Promise<void>;
  resizeQuickWindow(height: number): Promise<void>;
  openExternal(url: string): Promise<void>;
  onEvent(listener: (event: DesktopEvent) => void): () => void;
}
