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
  removeWorkspace: (workspaceId) => ipcRenderer.invoke('ra:removeWorkspace', workspaceId),
  archiveSession: (sessionId) => ipcRenderer.invoke('ra:archiveSession', sessionId),
  attachSession: (sessionId) => ipcRenderer.invoke('ra:attachSession', sessionId),
  runDoctor: () => ipcRenderer.invoke('ra:runDoctor'),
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
