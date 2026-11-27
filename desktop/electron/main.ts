import path from 'node:path';
import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  Notification,
  screen,
  Tray,
} from 'electron';
import { createRuntime } from 'pi-router-agent/core';
import type { DesktopEvent } from '../shared/ipc-types.js';
import { RouterDesktopService } from './desktop-service.js';
import { hydrateMacOsPath } from './env-path.js';
import { registerIpcHandlers } from './ipc.js';

const QUICK_LAUNCH_SHORTCUT = 'CommandOrControl+Shift+R';

let mainWindow: BrowserWindow | null = null;
let quickWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let service: RouterDesktopService | null = null;
let isQuitting = false;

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

  if (clarifyCount > 0) {
    tray.setTitle(` ${clarifyCount}?`);
  } else if (runningCount > 0) {
    tray.setTitle(` ${runningCount}⚡`);
  } else {
    tray.setTitle('');
  }

  const statusLine =
    runningCount > 0 || queuedCount > 0
      ? `运行中 ${runningCount} · 排队 ${queuedCount} · 已完成 ${stats.completedCount}`
      : `就绪 · 已完成 ${stats.completedCount} 项任务`;

  tray.setToolTip(`Router-Agent — ${statusLine}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: statusLine, enabled: false },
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
        label: '刷新工作区画像',
        click: () => {
          service?.refreshWorkspaces();
        },
      },
      { type: 'separator' },
      {
        label: '退出 Router-Agent',
        accelerator: 'Command+Q',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, '../preload/index.cjs');
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 620,
    show: false,
    title: 'Router-Agent',
    backgroundColor: '#00000000',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 15 },
    vibrancy: 'under-window',
    visualEffectState: 'active',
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

  win.once('ready-to-show', () => {
    win.show();
  });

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
  mainWindow.show();
  mainWindow.focus();
  if (focusSessionId) {
    mainWindow.webContents.send('ra:event', {
      type: 'ui:focus_session',
      payload: { sessionId: focusSessionId },
    } satisfies DesktopEvent);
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

function setupTray(): void {
  tray = new Tray(createTrayIcon());
  updateTrayDisplay();
}

app.whenReady().then(() => {
  hydrateMacOsPath();

  const runtime = createRuntime();
  service = new RouterDesktopService(
    runtime,
    {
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
        if (!Notification.isSupported()) return;
        // 主窗口在前台且为完成通知时不必重复弹窗，歧义确认与失败始终提醒
        const mainFocused = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused());
        if (mainFocused && payload.kind === 'completed') return;

        const notif = new Notification({
          title: payload.title,
          body: payload.body,
          silent: payload.kind === 'completed',
        });
        notif.on('click', () => {
          openMainWindow(payload.sessionId);
        });
        notif.show();
      },
    },
    { quickLaunchShortcut: QUICK_LAUNCH_SHORTCUT },
  );

  registerIpcHandlers(service, {
    openMainWindow,
    hideQuickWindow,
    resizeQuickWindow,
  });

  mainWindow = createMainWindow();
  quickWindow = createQuickWindow();
  setupTray();

  globalShortcut.register(QUICK_LAUNCH_SHORTCUT, () => {
    toggleQuickWindow();
  });

  app.on('activate', () => {
    openMainWindow();
  });
});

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
