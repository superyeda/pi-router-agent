export type AgentAdapterName = 'pi' | 'claude-code' | 'codex' | 'antigravity' | 'custom';

export interface AgentRunRequest {
  cwd: string;
  externalSessionId: string;
  prompt: string;
  title?: string;
  isNewSession?: boolean;
}

export interface AgentAttachOptions {
  isNewSession?: boolean;
}

export interface AgentAttachSpec {
  binary: string;
  args: string[];
  cwd: string;
}

export interface AgentStreamCallbacks {
  onSessionHeader?: (sessionId: string) => void;
  onTextDelta?: (delta: string) => void;
  onToolStart?: (toolName: string, summary: string) => void;
  onToolEnd?: (toolName: string, isError: boolean, durationMs?: number) => void;
}

export interface AgentRunResult {
  externalSessionId: string;
  assistantReply: string;
  observedFiles: string[];
  aborted: boolean;
  stopReason: string;
}

export interface AgentAdapter {
  readonly name: AgentAdapterName;
  readonly displayName?: string;
  run(request: AgentRunRequest, callbacks?: AgentStreamCallbacks): Promise<AgentRunResult>;
  attach(cwd: string, externalSessionId: string, options?: AgentAttachOptions): Promise<number>;
  buildAttachSpec?(
    cwd: string,
    externalSessionId: string,
    options?: AgentAttachOptions,
  ): AgentAttachSpec;
  healthCheck(): Promise<{ ok: boolean; detail: string }>;
  dispose?(): void | Promise<void>;
}
