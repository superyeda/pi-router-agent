export interface AgentRunRequest {
  cwd: string;
  externalSessionId: string;
  prompt: string;
  title?: string;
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
  readonly name: 'pi';
  run(request: AgentRunRequest, callbacks?: AgentStreamCallbacks): Promise<AgentRunResult>;
  attach(cwd: string, externalSessionId: string): Promise<number>;
  healthCheck(): Promise<{ ok: boolean; detail: string }>;
}
