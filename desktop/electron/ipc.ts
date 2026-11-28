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

export interface WindowControllers {
  openMainWindow: (focusSessionId?: string) => void;
  hideQuickWindow: () => void;
  resizeQuickWindow: (height: number) => void;
  pickWorkspaceDirs: () => Promise<string[] | null>;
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

  ipcMain.handle('ra:runDoctor', () => {
    return service.runDoctor();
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
