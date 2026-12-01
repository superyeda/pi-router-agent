import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopEvent, RouterDesktopApi } from '../shared/ipc-types.js';

const api: RouterDesktopApi = {
  getSnapshot: (includeArchived = true) => ipcRenderer.invoke('ra:getSnapshot', includeArchived),
  submitPrompt: (req) => ipcRenderer.invoke('ra:submitPrompt', req),
  resolveClarification: (req) => ipcRenderer.invoke('ra:resolveClarification', req),
  fixTarget: (req) => ipcRenderer.invoke('ra:fixTarget', req),
  getSessionJobs: (sessionId) => ipcRenderer.invoke('ra:getSessionJobs', sessionId),
  getJobLog: (jobId) => ipcRenderer.invoke('ra:getJobLog', jobId),
  refreshWorkspaces: () => ipcRenderer.invoke('ra:refreshWorkspaces'),
  pickWorkspaces: () => ipcRenderer.invoke('ra:pickWorkspaces'),
  addWorkspaces: (paths) => ipcRenderer.invoke('ra:addWorkspaces', paths),
  scanWorkspaceDir: () => ipcRenderer.invoke('ra:scanWorkspaceDir'),
  removeWorkspace: (workspaceId) => ipcRenderer.invoke('ra:removeWorkspace', workspaceId),
  archiveSession: (sessionId) => ipcRenderer.invoke('ra:archiveSession', sessionId),
  attachSession: (sessionId) => ipcRenderer.invoke('ra:attachSession', sessionId),
  getPiCommands: (workspaceId) => ipcRenderer.invoke('ra:getPiCommands', workspaceId),
  piConnectSession: (sessionId) => ipcRenderer.invoke('ra:piConnectSession', sessionId),
  piDisconnectSession: (sessionId) => ipcRenderer.invoke('ra:piDisconnectSession', sessionId),
  piRefreshSession: (sessionId) => ipcRenderer.invoke('ra:piRefreshSession', sessionId),
  piSendInput: (req) => ipcRenderer.invoke('ra:piSendInput', req),
  piAbort: (sessionId) => ipcRenderer.invoke('ra:piAbort', sessionId),
  piClearQueue: (sessionId) => ipcRenderer.invoke('ra:piClearQueue', sessionId),
  piSetModel: (req) => ipcRenderer.invoke('ra:piSetModel', req),
  piSetThinkingLevel: (req) => ipcRenderer.invoke('ra:piSetThinkingLevel', req),
  piCompact: (req) => ipcRenderer.invoke('ra:piCompact', req),
  piListFiles: (req) => ipcRenderer.invoke('ra:piListFiles', req),
  piPickFiles: (sessionId) => ipcRenderer.invoke('ra:piPickFiles', sessionId),
  piAutocomplete: (req) => ipcRenderer.invoke('ra:piAutocomplete', req),
  piApplyCompletion: (req) => ipcRenderer.invoke('ra:piApplyCompletion', req),
  terminalOpen: (req) => ipcRenderer.invoke('ra:terminalOpen', req),
  terminalWrite: (req) => ipcRenderer.invoke('ra:terminalWrite', req),
  terminalResize: (req) => ipcRenderer.invoke('ra:terminalResize', req),
  terminalClose: (sessionId) => ipcRenderer.invoke('ra:terminalClose', sessionId),
  piRunBash: (req) => ipcRenderer.invoke('ra:piRunBash', req),
  piAbortBash: (sessionId) => ipcRenderer.invoke('ra:piAbortBash', sessionId),
  piSetSessionName: (req) => ipcRenderer.invoke('ra:piSetSessionName', req),
  piExportHtml: (req) => ipcRenderer.invoke('ra:piExportHtml', req),
  piRespondExtensionUi: (req) => ipcRenderer.invoke('ra:piRespondExtensionUi', req),
  runDoctor: (options) => ipcRenderer.invoke('ra:runDoctor', options),
  getSettings: () => ipcRenderer.invoke('ra:getSettings'),
  saveSettings: (req) => ipcRenderer.invoke('ra:saveSettings', req),
  testRouterConnection: (req) => ipcRenderer.invoke('ra:testRouterConnection', req),
  testDecisionConnection: (req) => ipcRenderer.invoke('ra:testDecisionConnection', req),
  openMainWindow: (focusSessionId) => ipcRenderer.invoke('ra:openMainWindow', focusSessionId),
  hideQuickWindow: () => ipcRenderer.invoke('ra:hideQuickWindow'),
  resizeQuickWindow: (height) => ipcRenderer.invoke('ra:resizeQuickWindow', height),
  openExternal: (url) => ipcRenderer.invoke('ra:openExternal', url),
  onEvent: (listener: (event: DesktopEvent) => void) => {
    const wrapped = (_evt: Electron.IpcRendererEvent, payload: DesktopEvent) => {
      listener(payload);
    };
    ipcRenderer.on('ra:event', wrapped);
    return () => {
      ipcRenderer.off('ra:event', wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('routerDesktop', api);
