import type {
  AgentAdapterName,
  DetectedAgentInfo,
  DiscoveredWorkspaceRepo,
  JobManagerStats,
  JobRecord,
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
    pi: { binary: string; model: string; provider: string; thinking: string };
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
    pi?: { binary?: string; model?: string; provider?: string; thinking?: string };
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
  | { type: 'ui:focus_session'; payload: { sessionId: string } };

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
