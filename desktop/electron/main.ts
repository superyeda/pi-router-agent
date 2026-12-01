import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  Menu,
  nativeImage,
  Notification,
  screen,
  shell,
  Tray,
} from 'electron';
import { createRuntime } from 'pi-router-agent/core';
import type { DesktopEvent } from '../shared/ipc-types.js';
import { RouterDesktopService } from './desktop-service.js';
import { hydrateShellEnvironment } from './env-path.js';
import { registerIpcHandlers } from './ipc.js';

const DEFAULT_SHORTCUT = 'CommandOrControl+Shift+R';
let activeShortcut = DEFAULT_SHORTCUT;

let mainWindow: BrowserWindow | null = null;
let quickWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let service: RouterDesktopService | null = null;
let isQuitting = false;
let unreadCompletions = 0;
let latestCompletedSessionId: string | undefined;
const notifications = new Set<Notification>();

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    openMainWindow();
  });
}

/**
 * 使用 SVG DataURL 动态生成 macOS 菜单栏 Template 图标（18x18 极简路由节点符号），
 * 自动适配系统明暗菜单栏，无需外部二进制图标文件。
 */
function createTrayIcon() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18">
    <circle cx="4" cy="9" r="2.2" fill="black"/>
    <circle cx="13.5" cy="4.5" r="2" fill="black"/>
    <circle cx="13.5" cy="13.5" r="2" fill="black"/>
    <path d="M6 8.2 L11.7 5.3 M6 9.8 L11.7 12.7" stroke="black" stroke-width="1.6" stroke-linecap="round"/>
  </svg>`;
  const image = nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
  );
  image.setTemplateImage(true);
  return image;
}

function broadcastEvent(event: DesktopEvent): void {
  for (const win of [mainWindow, quickWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('ra:event', event);
    }
  }
}

function updateTrayDisplay(): void {
  if (!tray || !service) return;
  const stats = service.getStats();
  const clarifyCount = service.getPendingClarificationCount();
  const runningCount = stats.running.length;
  const queuedCount = stats.queued.length;

  const badge = clarifyCount > 0 ? `${clarifyCount}?` : runningCount > 0 ? `${runningCount}⚡` : '';
  const title = [badge, unreadCompletions > 0 ? `${unreadCompletions}✓` : ''].filter(Boolean).join(' ');
  tray.setTitle(title ? ` ${title}` : '');

  const statusLine =
    runningCount > 0 || queuedCount > 0
      ? `运行中 ${runningCount} · 排队 ${queuedCount} · 已完成 ${stats.completedCount}`
      : `就绪 · 已完成 ${stats.completedCount} 项任务`;

  tray.setToolTip(`RouterAgent — ${statusLine}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: statusLine, enabled: false },
      ...(unreadCompletions > 0 ? [{
        label: `${unreadCompletions} 项新完成任务 · 查看最新会话`,
        click: () => openMainWindow(latestCompletedSessionId),
      }] : []),
      { type: 'separator' },
      {
        label: '快速派发需求 (⌘⇧R)',
        click: () => toggleQuickWindow(),
      },
      {
        label: '打开指挥台主窗口',
        click: () => openMainWindow(),
      },
      {
        label: '添加工作区…',
        click: () => {
          void pickWorkspaceDirs().then((dirs) => {
            if (dirs && dirs.length > 0) {
              service?.addWorkspaces(dirs);
            }
          });
        },
      },
      {
        label: '刷新工作区画像',
        click: () => {
          service?.refreshWorkspaces();
        },
      },
      { type: 'separator' },
      {
        label: '退出 RouterAgent',
        accelerator: 'Command+Q',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function clearUnreadCompletions(): void {
  if (unreadCompletions === 0) return;
  unreadCompletions = 0;
  if (process.platform === 'darwin') {
    app.dock?.setBadge('');
  }
  updateTrayDisplay();
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, '../preload/index.cjs');
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 620,
    show: false,
    title: 'RouterAgent',
    backgroundColor: isMac ? '#00000000' : '#0b0e14',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 15 },
          vibrancy: 'under-window' as const,
          visualEffectState: 'active' as const,
        }
      : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/index.html`);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  let shown = false;
  const ensureShown = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.show();
  };

  win.once('ready-to-show', ensureShown);
  const showFallbackTimer = setTimeout(ensureShown, 2500);
  win.once('closed', () => clearTimeout(showFallbackTimer));

  win.webContents.on('did-fail-load', (_evt, errorCode, errorDescription, validatedURL) => {
    console.error(`RouterAgent main window failed to load (${errorCode}): ${errorDescription} [${validatedURL}]`);
    ensureShown();
  });
  win.webContents.on('render-process-gone', (_evt, details) => {
    console.error('RouterAgent renderer process gone:', details.reason, details.exitCode);
  });

  win.on('focus', clearUnreadCompletions);

  // 关闭主窗口时隐藏到菜单栏常驻，而非退出后台任务调度器
  win.on('close', (evt) => {
    if (!isQuitting && process.platform === 'darwin') {
      evt.preventDefault();
      win.hide();
    }
  });

  return win;
}

function createQuickWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, '../preload/index.cjs');
  const win = new BrowserWindow({
    width: 660,
    height: 112,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: true,
    vibrancy: 'hud',
    visualEffectState: 'active',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/quick.html`);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/quick.html'));
  }

  win.on('blur', () => {
    if (win.isVisible()) {
      win.hide();
    }
  });

  return win;
}

function openMainWindow(focusSessionId?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (process.platform === 'darwin') {
    app.show();
    app.focus({ steal: true });
  }
  mainWindow.show();
  mainWindow.focus();
  clearUnreadCompletions();
  if (focusSessionId) {
    const contents = mainWindow.webContents;
    const focusSession = () => contents.send('ra:event', {
      type: 'ui:focus_session',
      payload: { sessionId: focusSessionId },
    } satisfies DesktopEvent);
    if (contents.isLoadingMainFrame()) contents.once('did-finish-load', focusSession);
    else focusSession();
  }
}

function positionQuickWindow(win: BrowserWindow): void {
  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint);
  const { x, y, width, height } = display.workArea;
  const [winWidth] = win.getSize();
  const targetX = Math.round(x + (width - winWidth) / 2);
  const targetY = Math.round(y + Math.min(180, height * 0.2));
  win.setPosition(targetX, targetY, false);
}

function toggleQuickWindow(): void {
  if (!quickWindow || quickWindow.isDestroyed()) {
    quickWindow = createQuickWindow();
  }
  if (quickWindow.isVisible()) {
    quickWindow.hide();
    return;
  }
  positionQuickWindow(quickWindow);
  quickWindow.show();
  quickWindow.focus();
}

function hideQuickWindow(): void {
  if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) {
    quickWindow.hide();
  }
}

function resizeQuickWindow(height: number): void {
  if (!quickWindow || quickWindow.isDestroyed()) return;
  const [width] = quickWindow.getSize();
  quickWindow.setSize(width, height, true);
}

async function pickWorkspaceDirs(): Promise<string[] | null> {
  const options: Electron.OpenDialogOptions = {
    title: '选择工作区目录',
    buttonLabel: '添加工作区',
    properties: ['openDirectory', 'multiSelections'],
  };
  const result =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths;
}

async function pickSingleDir(): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title: '选择包含多个项目的父目录',
    buttonLabel: '扫描此目录',
    properties: ['openDirectory'],
  };
  const result =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0] ?? null;
}

async function pickFiles(defaultPath?: string): Promise<string[] | null> {
  const options: Electron.OpenDialogOptions = {
    title: '选择要引用的文件或目录',
    buttonLabel: '插入引用 (@)',
    ...(defaultPath ? { defaultPath } : {}),
    properties: ['openFile', 'openDirectory', 'multiSelections'],
  };
  const result =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths;
}

function registerQuickShortcut(shortcut: string): void {
  globalShortcut.unregisterAll();
  const target = shortcut.trim() || DEFAULT_SHORTCUT;
  try {
    globalShortcut.register(target, () => {
      toggleQuickWindow();
    });
    activeShortcut = target;
  } catch {
    globalShortcut.register(DEFAULT_SHORTCUT, () => {
      toggleQuickWindow();
    });
    activeShortcut = DEFAULT_SHORTCUT;
  }
}

function setupTray(): void {
  tray = new Tray(createTrayIcon());
  updateTrayDisplay();
}

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    app.setName('RouterAgent');
    if (!app.isPackaged && process.platform === 'darwin') {
      const dockIcon = nativeImage.createFromPath(path.join(app.getAppPath(), 'build/icon.png'));
      if (!dockIcon.isEmpty()) {
        app.dock?.setIcon(dockIcon);
      }
    }
    hydrateShellEnvironment();

    const runtime = createRuntime();
    activeShortcut = runtime.config.desktop?.quickLaunchShortcut ?? DEFAULT_SHORTCUT;
    service = new RouterDesktopService(
      runtime,
      {
        onShortcutChanged(nextShortcut) {
          registerQuickShortcut(nextShortcut);
        },
        onEvent(event) {
          broadcastEvent(event);
          if (
            event.type === 'stats:changed' ||
            event.type === 'clarification:required' ||
            event.type === 'clarification:resolved'
          ) {
            updateTrayDisplay();
          }
        },
        onNotify(payload) {
          const mainFocused = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused());
          if (payload.kind === 'completed' || payload.kind === 'failed') {
            if (mainFocused && payload.kind === 'completed') return;
            if (!mainFocused) {
              unreadCompletions += 1;
              latestCompletedSessionId = payload.sessionId;
              updateTrayDisplay();
              if (process.platform === 'darwin') {
                app.dock?.setBadge(String(unreadCompletions));
                app.dock?.bounce(payload.kind === 'failed' ? 'critical' : 'informational');
              }
            }
          }
          if (!Notification.isSupported()) {
            if (!mainFocused) shell.beep();
            return;
          }

          try {
            const notif = new Notification({ title: payload.title, body: payload.body });
            const release = () => notifications.delete(notif);
            notif.on('close', release);
            notif.on('failed', (_event, error) => {
              release();
              console.warn('RouterAgent notification failed:', error);
              if (!mainFocused) shell.beep();
            });
            notif.on('click', () => {
              release();
              openMainWindow(payload.sessionId);
            });
            notifications.add(notif);
            if (notifications.size > 20) notifications.delete(notifications.values().next().value!);
            notif.show();
          } catch (error) {
            console.warn('RouterAgent notification failed:', error);
            if (!mainFocused) shell.beep();
          }
        },
      },
      { quickLaunchShortcut: activeShortcut },
    );

    registerIpcHandlers(service, {
      openMainWindow,
      hideQuickWindow,
      resizeQuickWindow,
      pickWorkspaceDirs,
      pickSingleDir,
      pickFiles,
    });

    mainWindow = createMainWindow();
    quickWindow = createQuickWindow();
    setupTray();

    registerQuickShortcut(activeShortcut);

    app.on('activate', () => {
      openMainWindow();
    });
  }).catch((err: unknown) => {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    console.error('RouterAgent startup failed:', message);
    dialog.showErrorBox('RouterAgent 启动失败', message);
    app.quit();
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  service?.dispose();
  service = null;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
