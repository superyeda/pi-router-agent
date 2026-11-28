import { ipcMain, shell } from 'electron';
import { z } from 'zod';
import type { RouterDesktopService } from './desktop-service.js';

const SubmitPromptSchema = z.object({
  prompt: z.string().min(1).max(20_000),
  dryRun: z.boolean().optional(),
  forceRefresh: z.boolean().optional(),
  sourceWindow: z.enum(['main', 'quick']).optional(),
});

const RoutingCandidateSchema = z.object({
  workspaceId: z.string().min(1),
  action: z.enum(['reuse', 'new', 'carry_over']),
  sessionId: z.string().nullable(),
  label: z.string(),
  hint: z.string(),
});

const ResolveClarificationSchema = z.object({
  clarifyId: z.string().min(1),
  candidate: RoutingCandidateSchema.nullable(),
});

const FixTargetSchema = z.object({
  prompt: z.string().min(1).max(20_000),
  auditLogId: z.number().int().positive().optional(),
  target: z.object({
    workspaceId: z.string().min(1),
    action: z.enum(['reuse', 'new', 'carry_over']),
    sessionId: z.string().nullable(),
  }),
});

const AgentTypeSchema = z.enum(['pi', 'claude-code', 'codex', 'gemini-cli', 'custom']);
const RouterProviderSchema = z.enum(['auto', 'openai', 'gemini', 'anthropic', 'ollama', 'pi']);

const SaveSettingsSchema = z.object({
  defaultAgent: AgentTypeSchema.optional(),
  workspaceOverrides: z.record(z.string(), AgentTypeSchema).optional(),
  agents: z
    .object({
      pi: z
        .object({
          binary: z.string().optional(),
          model: z.string().optional(),
          provider: z.string().optional(),
          thinking: z.string().optional(),
        })
        .optional(),
      claudeCode: z
        .object({
          binary: z.string().optional(),
          model: z.string().optional(),
          permissionMode: z.string().optional(),
        })
        .optional(),
      codex: z
        .object({
          binary: z.string().optional(),
          model: z.string().optional(),
          sandbox: z.string().optional(),
        })
        .optional(),
      geminiCli: z
        .object({
          binary: z.string().optional(),
          model: z.string().optional(),
          approvalMode: z.string().optional(),
        })
        .optional(),
      custom: z
        .object({
          binary: z.string().optional(),
          runArgs: z.array(z.string()).optional(),
          attachArgs: z.array(z.string()).optional(),
        })
        .optional(),
    })
    .optional(),
  routerLlm: z
    .object({
      provider: RouterProviderSchema.optional(),
      model: z.string().optional(),
      baseUrl: z.string().optional(),
      thinking: z.string().optional(),
    })
    .optional(),
  decisionPreRouter: z
    .object({
      enabled: z.boolean().optional(),
      model: z.string().optional(),
      baseUrl: z.string().optional(),
    })
    .optional(),
  desktop: z
    .object({
      quickLaunchShortcut: z.string().optional(),
    })
    .optional(),
  secrets: z.record(z.string(), z.string().nullable()).optional(),
});

const TestConnectionSchema = z
  .object({
    provider: RouterProviderSchema.optional(),
    model: z.string().optional(),
    baseUrl: z.string().optional(),
    thinking: z.string().optional(),
    apiKey: z.string().optional(),
    secretKeyName: z.string().optional(),
  })
  .optional();

const TestDecisionConnectionSchema = z
  .object({
    model: z.string().optional(),
    baseUrl: z.string().optional(),
    routerBaseUrl: z.string().optional(),
    apiKey: z.string().optional(),
    secretKeyName: z.string().optional(),
  })
  .optional();

export interface WindowControllers {
  openMainWindow: (focusSessionId?: string) => void;
  hideQuickWindow: () => void;
  resizeQuickWindow: (height: number) => void;
  pickWorkspaceDirs: () => Promise<string[] | null>;
  pickSingleDir: () => Promise<string | null>;
}

export function registerIpcHandlers(
  service: RouterDesktopService,
  windows: WindowControllers,
): void {
  ipcMain.handle('ra:getSnapshot', (_evt, includeArchived?: unknown) => {
    const include = typeof includeArchived === 'boolean' ? includeArchived : true;
    return service.getSnapshot(include);
  });

  ipcMain.handle('ra:submitPrompt', (_evt, raw: unknown) => {
    const req = SubmitPromptSchema.parse(raw);
    return service.submitPrompt(req);
  });

  ipcMain.handle('ra:resolveClarification', (_evt, raw: unknown) => {
    const req = ResolveClarificationSchema.parse(raw);
    return service.resolveClarification(req);
  });

  ipcMain.handle('ra:fixTarget', (_evt, raw: unknown) => {
    const req = FixTargetSchema.parse(raw);
    return service.fixTarget(req);
  });

  ipcMain.handle('ra:getSessionJobs', (_evt, rawSessionId: unknown) => {
    const sessionId = z.string().min(1).max(64).parse(rawSessionId);
    return service.getSessionJobs(sessionId);
  });

  ipcMain.handle('ra:getJobLog', (_evt, rawJobId: unknown) => {
    const jobId = z.string().min(1).max(64).parse(rawJobId);
    return service.getJobLog(jobId);
  });

  ipcMain.handle('ra:refreshWorkspaces', () => {
    return service.refreshWorkspaces();
  });

  ipcMain.handle('ra:pickWorkspaces', async () => {
    const dirs = await windows.pickWorkspaceDirs();
    if (!dirs || dirs.length === 0) {
      return {
        cancelled: true,
        added: [],
        skipped: [],
        workspaces: service.getSnapshot(true).workspaces,
      };
    }
    const res = service.addWorkspaces(dirs);
    return {
      cancelled: false,
      ...res,
    };
  });

  ipcMain.handle('ra:addWorkspaces', (_evt, rawPaths: unknown) => {
    const paths = z.array(z.string().min(1)).parse(rawPaths);
    const res = service.addWorkspaces(paths);
    return {
      cancelled: false,
      ...res,
    };
  });

  ipcMain.handle('ra:scanWorkspaceDir', async () => {
    const dir = await windows.pickSingleDir();
    if (!dir) {
      return { cancelled: true, candidates: [] };
    }
    return {
      cancelled: false,
      parentDir: dir,
      candidates: service.scanWorkspaceDir(dir),
    };
  });

  ipcMain.handle('ra:removeWorkspace', (_evt, rawWorkspaceId: unknown) => {
    const workspaceId = z.string().min(1).max(256).parse(rawWorkspaceId);
    return service.removeWorkspace(workspaceId);
  });

  ipcMain.handle('ra:archiveSession', (_evt, rawSessionId: unknown) => {
    const sessionId = z.string().min(1).max(64).parse(rawSessionId);
    return service.archiveSession(sessionId);
  });

  ipcMain.handle('ra:attachSession', (_evt, rawSessionId: unknown) => {
    const sessionId = z.string().min(1).max(64).parse(rawSessionId);
    return service.attachSession(sessionId);
  });

  ipcMain.handle('ra:runDoctor', (_evt, rawOpts?: unknown) => {
    const opts = z.object({ probe: z.boolean().optional() }).optional().parse(rawOpts);
    return service.runDoctor(opts);
  });

  ipcMain.handle('ra:getSettings', () => {
    return service.getSettings();
  });

  ipcMain.handle('ra:saveSettings', (_evt, raw: unknown) => {
    const req = SaveSettingsSchema.parse(raw);
    return service.saveSettings(req);
  });

  ipcMain.handle('ra:testRouterConnection', (_evt, raw?: unknown) => {
    const req = TestConnectionSchema.parse(raw);
    return service.testRouterConnection(req);
  });

  ipcMain.handle('ra:testDecisionConnection', (_evt, raw?: unknown) => {
    const req = TestDecisionConnectionSchema.parse(raw);
    return service.testDecisionConnection(req);
  });

  ipcMain.handle('ra:openMainWindow', (_evt, focusSessionId?: unknown) => {
    const sid = typeof focusSessionId === 'string' && focusSessionId ? focusSessionId : undefined;
    windows.openMainWindow(sid);
  });

  ipcMain.handle('ra:hideQuickWindow', () => {
    windows.hideQuickWindow();
  });

  ipcMain.handle('ra:resizeQuickWindow', (_evt, rawHeight: unknown) => {
    const height = z.number().int().min(80).max(560).parse(rawHeight);
    windows.resizeQuickWindow(height);
  });

  ipcMain.handle('ra:openExternal', async (_evt, rawUrl: unknown) => {
    const urlStr = z.string().url().parse(rawUrl);
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`不允许打开该协议链接: ${parsed.protocol}`);
    }
    await shell.openExternal(urlStr);
  });
}
