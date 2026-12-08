/**
 * ZONI AI — Windows Desktop Electron Main Process
 *
 * Wraps the existing ZONI AI React/TypeScript frontend with a hardened Electron shell:
 * - contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true
 * - Loopback-only (`127.0.0.1`) embedded HTTP server serving the built Vite `dist/` bundle
 *   plus lightweight local `/health` and `/api/time` fallbacks (or proxies to `ZONI_DEV_URL` in dev)
 * - Permission-aware native Windows automation via `desktopPolicy.cjs` + `windowsAutomation.cjs`
 * - Explicit user authorization for screen capture (`desktopCapturer`) with sensitive-screen blocking
 * - Explicit confirmation gates for destructive/consequential actions
 * - Global shortcut (`Ctrl+Shift+Z`) & System Tray integration
 */

'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const {
  app,
  BrowserWindow,
  ipcMain,
  desktopCapturer,
  shell,
  globalShortcut,
  Tray,
  Menu,
  nativeImage,
} = require('electron');

const {
  DEFAULT_DESKTOP_PERMISSIONS,
  evaluateSensitiveContext,
  validateDesktopActionRequest,
  sanitizeString,
} = require('./desktopPolicy.cjs');
const {
  getActiveWindowContext,
  getSystemInfo,
  executeValidatedWindowsAction,
} = require('./windowsAutomation.cjs');

const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const ICON_PATH = path.resolve(__dirname, '..', 'public', 'pwa-192x192.png');
const PENDING_TTL_MS = 2 * 60 * 1000;
const MAX_HISTORY_ENTRIES = 50;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

let mainWindow = null;
let tray = null;
let staticServer = null;
let staticOrigin = '';

const pendingConfirmations = new Map();
const executionHistory = [];
let desktopPermissions = { ...DEFAULT_DESKTOP_PERMISSIONS };

function getPermissionsFilePath() {
  return path.join(app.getPath('userData'), 'zoni-desktop-permissions.json');
}

function loadDesktopPermissions() {
  try {
    const filePath = getPermissionsFilePath();
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        desktopPermissions = {
          automationEnabled: Boolean(parsed.automationEnabled ?? DEFAULT_DESKTOP_PERMISSIONS.automationEnabled),
          screenCaptureAuthorized: Boolean(
            parsed.screenCaptureAuthorized ?? DEFAULT_DESKTOP_PERMISSIONS.screenCaptureAuthorized
          ),
          appLaunchEnabled: Boolean(parsed.appLaunchEnabled ?? DEFAULT_DESKTOP_PERMISSIONS.appLaunchEnabled),
          windowManagementEnabled: Boolean(
            parsed.windowManagementEnabled ?? DEFAULT_DESKTOP_PERMISSIONS.windowManagementEnabled
          ),
          inputControlEnabled: Boolean(
            parsed.inputControlEnabled ?? DEFAULT_DESKTOP_PERMISSIONS.inputControlEnabled
          ),
          requireConfirmationForDestructive: Boolean(
            parsed.requireConfirmationForDestructive ?? DEFAULT_DESKTOP_PERMISSIONS.requireConfirmationForDestructive
          ),
        };
      }
    }
  } catch {
    desktopPermissions = { ...DEFAULT_DESKTOP_PERMISSIONS };
  }
}

function saveDesktopPermissions() {
  try {
    const filePath = getPermissionsFilePath();
    fs.writeFileSync(filePath, JSON.stringify(desktopPermissions, null, 2), 'utf8');
  } catch {
    // Non-fatal persistence failure
  }
}

function recordHistory(entry) {
  executionHistory.unshift({
    ...entry,
    timestampIso: new Date().toISOString(),
  });
  if (executionHistory.length > MAX_HISTORY_ENTRIES) {
    executionHistory.length = MAX_HISTORY_ENTRIES;
  }
}

function purgeExpiredConfirmations() {
  const now = Date.now();
  for (const [id, item] of pendingConfirmations.entries()) {
    if (now - item.createdAtMs > PENDING_TTL_MS) {
      pendingConfirmations.delete(id);
    }
  }
}

function resolveSafeDistFile(urlPath) {
  const cleanPath = decodeURIComponent(String(urlPath || '/').split('?')[0]);
  const relative = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  const resolved = path.resolve(DIST_DIR, relative);
  if (!resolved.startsWith(DIST_DIR + path.sep) && resolved !== DIST_DIR) {
    return null;
  }
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    return resolved;
  }
  const fallback = path.join(DIST_DIR, 'index.html');
  return fs.existsSync(fallback) ? fallback : null;
}

function startEmbeddedStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = String(req.url || '/');

      // Lightweight local health & time probes for standalone desktop mode
      if (reqUrl === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            status: 'ok',
            service: 'zoni-ai-desktop-shell',
            platform: process.platform,
            timestamp: new Date().toISOString(),
          })
        );
        return;
      }

      if (reqUrl.startsWith('/api/time')) {
        const now = new Date();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            timeZone: 'Asia/Kolkata',
            time12: now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour12: true }),
            time24: now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour12: false }),
            date: now.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', dateStyle: 'full' }),
            iso: now.toISOString(),
          })
        );
        return;
      }

      const filePath = resolveSafeDistFile(reqUrl);
      if (!filePath) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('ZONI AI frontend bundle not found. Run npm run build first.');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      fs.readFile(filePath, (readErr, data) => {
        if (readErr) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Failed to read ZONI AI frontend asset.');
          return;
        }
        const headers = {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
        };
        if (ext === '.html') {
          headers['Content-Security-Policy'] = [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src 'self' data: https://fonts.gstatic.com",
            "img-src 'self' data: blob: https:",
            "media-src 'self' data: blob:",
            "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:* https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com https://api.open-meteo.com https://geocoding-api.open-meteo.com https:",
            "worker-src 'self' blob:",
            "object-src 'none'",
            "base-uri 'self'",
          ].join('; ');
        }
        res.writeHead(200, headers);
        res.end(data);
      });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      staticServer = server;
      staticOrigin = `http://127.0.0.1:${address.port}`;
      resolve(staticOrigin);
    });
  });
}

async function captureAuthorizedScreen() {
  if (!desktopPermissions.screenCaptureAuthorized) {
    return {
      success: false,
      blocked: false,
      status: 'permission_missing',
      error: 'Screen capture is not authorized. Grant Screen Understanding consent in ZONI AI Desktop Permissions first.',
    };
  }

  const activeCtx = await getActiveWindowContext();
  const sens = evaluateSensitiveContext({
    windowTitle: activeCtx.windowTitle,
    processName: activeCtx.processName,
  });
  if (sens.blocked) {
    return {
      success: false,
      blocked: true,
      status: 'blocked',
      error: sens.reason,
      windowTitle: activeCtx.windowTitle,
      processName: activeCtx.processName,
    };
  }

  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1280, height: 720 },
    });
    const primary = sources[0];
    if (!primary || !primary.thumbnail) {
      return {
        success: false,
        blocked: false,
        status: 'failed',
        error: 'No desktop screen source could be captured.',
      };
    }
    const jpegBuffer = primary.thumbnail.toJPEG(82);
    return {
      success: true,
      blocked: false,
      status: 'captured',
      imageBase64: jpegBuffer.toString('base64'),
      mimeType: 'image/jpeg',
      windowTitle: activeCtx.windowTitle || primary.name || 'Desktop Screen',
      processName: activeCtx.processName || '',
    };
  } catch (err) {
    return {
      success: false,
      blocked: false,
      status: 'failed',
      error: sanitizeString(err && err.message ? err.message : 'Screen capture failed.', 240),
    };
  }
}

async function executeDesktopActionWithPolicy(rawRequest) {
  purgeExpiredConfirmations();
  const validation = validateDesktopActionRequest(rawRequest, desktopPermissions);
  if (!validation.valid) {
    const failedReport = {
      actionId: sanitizeString((rawRequest && rawRequest.actionId) || `desk_${Date.now()}`, 64),
      actionType: sanitizeString((rawRequest && rawRequest.actionType) || 'unknown', 64),
      success: false,
      verified: true,
      status: validation.status,
      message: validation.reason,
      failureReason: validation.status,
      requiredPermissions: validation.missingPermission ? [validation.missingPermission] : [],
    };
    recordHistory(failedReport);
    return failedReport;
  }

  const req = validation.request;

  // Handle screen capture / screen analyze directly through authorized Electron desktopCapturer
  if (req.actionType === 'capture_screen' || req.actionType === 'analyze_screen') {
    const cap = await captureAuthorizedScreen();
    const report = {
      actionId: req.actionId,
      actionType: req.actionType,
      success: Boolean(cap.success),
      verified: Boolean(cap.success || cap.blocked),
      status: cap.status,
      message: cap.success
        ? `Captured authorized desktop screen (${cap.windowTitle || 'Primary Display'}).`
        : cap.error || 'Could not capture desktop screen.',
      data: cap.success
        ? {
            imageBase64: cap.imageBase64,
            mimeType: cap.mimeType,
            windowTitle: cap.windowTitle,
            processName: cap.processName,
          }
        : undefined,
    };
    recordHistory({ ...report, data: undefined });
    return report;
  }

  // Gate destructive/consequential actions behind explicit confirmation unless already confirmed
  if (req.requiresConfirmation) {
    const pendingActionId = `desk_confirm_${crypto.randomBytes(6).toString('hex')}`;
    pendingConfirmations.set(pendingActionId, {
      pendingActionId,
      request: req,
      createdAtMs: Date.now(),
    });
    const awaitingReport = {
      actionId: req.actionId,
      actionType: req.actionType,
      success: true,
      verified: true,
      awaitingConfirmation: true,
      pendingActionId,
      status: 'awaiting_confirmation',
      message: `Confirmation required before executing consequential desktop action "${req.actionType}" (${req.args.titleQuery || req.args.keys || 'target'}).`,
      data: { ...req.args },
    };
    recordHistory(awaitingReport);
    return awaitingReport;
  }

  const report = await executeValidatedWindowsAction(req, {
    openExternal: (safeUrl) => shell.openExternal(safeUrl),
  });
  recordHistory(report);
  return report;
}

function registerIpcHandlers() {
  ipcMain.handle('zoni-desktop:get-platform-info', async () => ({
    platform: process.platform === 'win32' ? 'windows' : process.platform,
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    system: getSystemInfo(),
  }));

  ipcMain.handle('zoni-desktop:get-permissions', async () => ({ ...desktopPermissions }));

  ipcMain.handle('zoni-desktop:set-permissions', async (_event, partial) => {
    if (partial && typeof partial === 'object') {
      for (const key of Object.keys(DEFAULT_DESKTOP_PERMISSIONS)) {
        if (typeof partial[key] === 'boolean') {
          desktopPermissions[key] = partial[key];
        }
      }
      saveDesktopPermissions();
    }
    return { ...desktopPermissions };
  });

  ipcMain.handle('zoni-desktop:execute-action', async (_event, request) =>
    executeDesktopActionWithPolicy(request)
  );

  ipcMain.handle('zoni-desktop:confirm-pending-action', async (_event, pendingActionId) => {
    purgeExpiredConfirmations();
    const id = sanitizeString(String(pendingActionId || ''), 80);
    const pending = pendingConfirmations.get(id);
    if (!pending) {
      return {
        actionId: id || 'unknown',
        actionType: 'unknown',
        success: false,
        verified: true,
        status: 'not_found',
        message: 'Pending desktop confirmation was not found or has expired.',
      };
    }
    pendingConfirmations.delete(id);
    const report = await executeValidatedWindowsAction(pending.request, {
      openExternal: (safeUrl) => shell.openExternal(safeUrl),
    });
    recordHistory(report);
    return report;
  });

  ipcMain.handle('zoni-desktop:cancel-pending-action', async (_event, pendingActionId) => {
    const id = sanitizeString(String(pendingActionId || ''), 80);
    const existed = pendingConfirmations.delete(id);
    return {
      actionId: id || 'unknown',
      actionType: 'cancel_pending_action',
      success: existed,
      verified: true,
      status: existed ? 'cancelled' : 'not_found',
      message: existed
        ? 'Pending desktop action was cancelled safely.'
        : 'No matching pending desktop action was found.',
    };
  });

  ipcMain.handle('zoni-desktop:execute-multi-step-task', async (_event, steps) => {
    if (!Array.isArray(steps) || steps.length === 0) {
      return {
        success: false,
        completedSteps: 0,
        totalSteps: 0,
        status: 'invalid_request',
        message: 'Provide at least one desktop task step.',
        results: [],
      };
    }

    const boundedSteps = steps.slice(0, 10);
    const results = [];
    for (let i = 0; i < boundedSteps.length; i++) {
      const stepReport = await executeDesktopActionWithPolicy(boundedSteps[i]);
      results.push(stepReport);
      if (!stepReport.success || stepReport.awaitingConfirmation) {
        return {
          success: false,
          completedSteps: i,
          totalSteps: boundedSteps.length,
          status: stepReport.awaitingConfirmation ? 'awaiting_confirmation' : 'halted_on_step_error',
          message: stepReport.message,
          results,
        };
      }
      if (i < boundedSteps.length - 1) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    return {
      success: true,
      completedSteps: boundedSteps.length,
      totalSteps: boundedSteps.length,
      status: 'completed',
      message: `Completed all ${boundedSteps.length} desktop task steps successfully.`,
      results,
    };
  });

  ipcMain.handle('zoni-desktop:capture-screen', async () => captureAuthorizedScreen());
  ipcMain.handle('zoni-desktop:get-active-window', async () => getActiveWindowContext());
  ipcMain.handle('zoni-desktop:get-execution-history', async () => executionHistory.slice(0, 25));
}

async function createMainWindow() {
  const isSmokeMode = process.env.ZONI_DESKTOP_SMOKE_TEST === '1';
  const devUrl = process.env.ZONI_DESKTOP_DEV_URL;
  let targetUrl = devUrl;

  if (!targetUrl) {
    targetUrl = await startEmbeddedStaticServer();
  }

  const allowedOrigin = new URL(targetUrl).origin;

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: !isSmokeMode,
    title: 'ZONI AI — Jarvis MK-IX Desktop',
    backgroundColor: '#020617',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  // Block untrusted in-window navigation; open approved external links in default OS browser
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      const targetOrigin = new URL(url).origin;
      if (targetOrigin !== allowedOrigin) {
        event.preventDefault();
        if (url.startsWith('https://') || url.startsWith('http://')) {
          shell.openExternal(url);
        }
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (isSmokeMode) {
    const resultFile = process.env.ZONI_DESKTOP_SMOKE_RESULT_FILE || '';
    let smokeFinalized = false;
    const finishSmoke = (ok, payload) => {
      if (smokeFinalized) return;
      smokeFinalized = true;
      clearTimeout(smokeTimeout);
      const serialized = JSON.stringify({
        ok,
        packaged: app.isPackaged,
        ...payload,
      });
      if (resultFile) {
        try {
          fs.writeFileSync(resultFile, serialized, 'utf8');
        } catch {
          // fallback to stdout/stderr below
        }
      }
      if (ok) {
        console.log('ZONI_ELECTRON_SMOKE_OK:' + serialized);
        app.exit(0);
      } else {
        console.error('ZONI_ELECTRON_SMOKE_FAIL:' + serialized);
        app.exit(1);
      }
    };

    const smokeTimeout = setTimeout(() => {
      finishSmoke(false, {
        error: 'Timed out waiting for renderer, preload bridge, and IPC verification.',
      });
    }, 25000);

    mainWindow.webContents.on('render-process-gone', (_e, details) => {
      finishSmoke(false, {
        error: `Renderer crashed: ${(details && details.reason) || 'unknown'}`,
      });
    });

    mainWindow.webContents.on('preload-error', (_e, preloadPath, err) => {
      finishSmoke(false, {
        error: `Preload script error (${preloadPath}): ${err && err.message ? err.message : String(err)}`,
      });
    });

    mainWindow.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
      finishSmoke(false, {
        error: `Renderer failed to load ${validatedURL || targetUrl}: ${errorCode} ${errorDescription}`,
      });
    });

    try {
      await mainWindow.loadURL(targetUrl);

      const smokeResult = await mainWindow.webContents.executeJavaScript(`
        (async () => {
          const nodeIntegrationDisabled =
            typeof window.require === 'undefined' &&
            typeof window.module === 'undefined' &&
            typeof window.process === 'undefined';
          const preloadBridgeLoaded = Boolean(
            window.ZoniDesktop &&
            window.ZoniDesktop.isElectron === true &&
            typeof window.ZoniDesktop.getPlatformInfo === 'function' &&
            typeof window.ZoniDesktop.getPermissions === 'function' &&
            typeof window.ZoniDesktop.executeAction === 'function'
          );
          const contextIsolationVerified = nodeIntegrationDisabled && preloadBridgeLoaded;
          if (!preloadBridgeLoaded) {
            return {
              ok: false,
              error: 'window.ZoniDesktop preload bridge missing',
              bridgePresent: Boolean(window.ZoniDesktop),
              bridgeIsElectron: Boolean(window.ZoniDesktop && window.ZoniDesktop.isElectron === true),
              bridgeKeys: window.ZoniDesktop ? Object.keys(window.ZoniDesktop) : [],
              nodeIntegrationDisabled,
              contextIsolationVerified,
              preloadBridgeLoaded,
            };
          }
          const info = await window.ZoniDesktop.getPlatformInfo();
          const perms = await window.ZoniDesktop.getPermissions();
          const sysReport = await window.ZoniDesktop.executeAction({
            actionType: 'system_info',
            args: {},
          });
          const blockedReport = await window.ZoniDesktop.executeAction({
            actionType: 'launch_app',
            args: { appName: 'cmd.exe' },
          });
          const ipcRoundTripVerified = Boolean(
            info &&
            info.electronVersion &&
            perms &&
            typeof perms.automationEnabled === 'boolean' &&
            sysReport &&
            sysReport.success === true
          );
          const securityPolicyEnforcedOverIpc = Boolean(
            blockedReport &&
            blockedReport.success === false &&
            blockedReport.status === 'blocked'
          );
          return {
            ok: Boolean(
              document.getElementById('root') &&
              contextIsolationVerified &&
              nodeIntegrationDisabled &&
              preloadBridgeLoaded &&
              ipcRoundTripVerified &&
              securityPolicyEnforcedOverIpc
            ),
            title: document.title,
            rootMounted: Boolean(document.getElementById('root')),
            platform: info && info.platform,
            electronVersion: info && info.electronVersion,
            screenCaptureDefault: Boolean(perms && perms.screenCaptureAuthorized),
            contextIsolationVerified,
            nodeIntegrationDisabled,
            preloadBridgeLoaded,
            ipcRoundTripVerified,
            securityPolicyEnforcedOverIpc,
          };
        })()
      `);
      if (!smokeResult || !smokeResult.ok) {
        finishSmoke(false, smokeResult || { error: 'Smoke verification returned empty payload' });
        return;
      }
      finishSmoke(true, smokeResult);
    } catch (err) {
      finishSmoke(false, {
        error: err && err.message ? err.message : String(err),
      });
    }
    return;
  }

  await mainWindow.loadURL(targetUrl);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function setupTrayAndShortcuts() {
  if (process.env.ZONI_DESKTOP_SMOKE_TEST === '1') {
    return;
  }
  try {
    if (fs.existsSync(ICON_PATH)) {
      const trayIcon = nativeImage.createFromPath(ICON_PATH).resize({ width: 16, height: 16 });
      tray = new Tray(trayIcon);
      tray.setToolTip('ZONI AI — Jarvis MK-IX');
      tray.setContextMenu(
        Menu.buildFromTemplate([
          {
            label: 'Show ZONI AI',
            click: () => {
              if (mainWindow) {
                mainWindow.show();
                mainWindow.focus();
              }
            },
          },
          { type: 'separator' },
          {
            label: 'Quit ZONI AI',
            click: () => app.quit(),
          },
        ])
      );
      tray.on('double-click', () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      });
    }
  } catch {
    // Tray optional on headless CI environments
  }

  try {
    globalShortcut.register('CommandOrControl+Shift+Z', () => {
      if (!mainWindow) return;
      if (mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.minimize();
      } else {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch {
    // Non-fatal if OS already bound shortcut
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    loadDesktopPermissions();
    registerIpcHandlers();
    await createMainWindow();
    setupTrayAndShortcuts();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (staticServer) {
      try {
        staticServer.close();
      } catch {
        // ignore close error
      }
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createMainWindow();
    }
  });
}
