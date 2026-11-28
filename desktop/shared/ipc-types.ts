import type {
  JobManagerStats,
  JobRecord,
  RoutingCandidate,
  RoutingDecision,
  RoutingLogRecord,
  SessionCard,
  WorkspaceProfile,
  RouterCallKind,
  RouterMetricsRow,
} from 'pi-router-agent/core';

export type {
  JobManagerStats,
  JobRecord,
  RoutingCandidate,
  RoutingDecision,
  RoutingLogRecord,
  SessionCard,
  WorkspaceProfile,
  RouterCallKind,
  RouterMetricsRow,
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
  dbPath: string;
  piHealth: { ok: boolean; detail: string };
  routerModel: string;
  workspaceCount: number;
  workspacePaths: string[];
  resetLocks: number;
  quickLaunchShortcut: string;
  detectedTerminal: string;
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
  removeWorkspace(workspaceId: string): Promise<RemoveWorkspaceResult>;
  archiveSession(sessionId: string): Promise<{ ok: boolean }>;
  attachSession(sessionId: string): Promise<{ ok: boolean; terminal: string }>;
  runDoctor(): Promise<DoctorReport>;
  openMainWindow(focusSessionId?: string): Promise<void>;
  hideQuickWindow(): Promise<void>;
  resizeQuickWindow(height: number): Promise<void>;
  openExternal(url: string): Promise<void>;
  onEvent(listener: (event: DesktopEvent) => void): () => void;
}
