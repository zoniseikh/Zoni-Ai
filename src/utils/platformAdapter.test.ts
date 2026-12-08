import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  AndroidAdapter,
  WebFallbackAdapter,
  WindowsDesktopAdapter,
  createPlatformAdapter,
  detectZoniPlatform,
  mapAssistantActionToDesktopRequest,
  type DesktopBridgeApi,
} from './platformAdapter.ts';

const require = createRequire(import.meta.url);
const desktopPolicy = require('../../electron/desktopPolicy.cjs');
const windowsAutomation = require('../../electron/windowsAutomation.cjs');

function createMockDesktopBridge(): DesktopBridgeApi {
  const executed: Array<{ actionType: string; args?: Record<string, unknown> }> = [];
  return {
    getPlatformInfo: async () => ({
      platform: 'windows',
      appVersion: '1.0.0',
      electronVersion: '45.0.0',
      chromeVersion: '134.0.0',
      nodeVersion: '22.0.0',
      system: {
        platform: 'win32',
        osType: 'Windows_NT',
        osRelease: '10.0.22631',
        arch: 'x64',
        cpuCount: 8,
        totalMemoryGb: 16,
        freeMemoryGb: 8,
        uptimeMinutes: 120,
        nativeWindowsAutomationAvailable: true,
      },
    }),
    getPermissions: async () => ({ ...desktopPolicy.DEFAULT_DESKTOP_PERMISSIONS }),
    setPermissions: async (partial) => ({ ...desktopPolicy.DEFAULT_DESKTOP_PERMISSIONS, ...partial }),
    executeAction: async (req) => {
      executed.push(req);
      return {
        actionId: req.actionId || 'desk_1',
        actionType: req.actionType,
        success: true,
        verified: true,
        status: 'completed',
        message: `Executed ${req.actionType}`,
        data: { args: req.args },
      };
    },
    confirmPendingAction: async (id) => ({
      actionId: id,
      actionType: 'window_close',
      success: true,
      verified: true,
      status: 'window_closed',
      message: 'Confirmed and closed window.',
    }),
    cancelPendingAction: async (id) => ({
      actionId: id,
      actionType: 'cancel_pending_action',
      success: true,
      verified: true,
      status: 'cancelled',
      message: 'Cancelled pending action.',
    }),
    executeMultiStepTask: async (steps) => ({
      success: true,
      completedSteps: steps.length,
      totalSteps: steps.length,
      status: 'completed',
      message: `Completed ${steps.length} steps`,
      results: steps.map((s, i) => ({
        actionId: s.actionId || `s_${i}`,
        actionType: s.actionType,
        success: true,
        verified: true,
        status: 'completed',
        message: 'ok',
      })),
    }),
    captureAuthorizedScreen: async () => ({
      success: true,
      blocked: false,
      status: 'captured',
      imageBase64: 'ZmFrZQ==',
      mimeType: 'image/jpeg',
      windowTitle: 'Notepad',
      processName: 'notepad',
    }),
    getActiveWindowContext: async () => ({
      supported: true,
      windowTitle: 'Notepad',
      processName: 'notepad',
      processId: 1234,
      platform: 'win32',
    }),
    getExecutionHistory: async () => [],
  };
}

test('detectZoniPlatform & createPlatformAdapter select WindowsDesktopAdapter when ZoniDesktop is present', () => {
  const mockBridge = createMockDesktopBridge();
  const fakeWin = { ZoniDesktop: mockBridge } as unknown as typeof window;
  assert.equal(detectZoniPlatform(fakeWin), 'windows');

  const adapter = createPlatformAdapter(fakeWin);
  assert.equal(adapter.platform, 'windows');
  assert.equal(adapter instanceof WindowsDesktopAdapter, true);
  assert.equal(adapter.getCapabilities().supportsMouseKeyboardControl, true);
  assert.equal(adapter.getCapabilities().supportsSimCalling, false);
});

test('WindowsDesktopAdapter maps shared tools cleanly and honestly rejects mobile-only hardware tools', async () => {
  const adapter = new WindowsDesktopAdapter(createMockDesktopBridge());

  const openCalc = await adapter.executeAssistantAction('open_app', { app_name: 'Calculator' }, 'a1');
  assert.equal(openCalc.success, true);
  assert.equal(openCalc.actionType, 'launch_app');

  const searchYt = mapAssistantActionToDesktopRequest('search_youtube', { query: 'lofi beats' }, 'a2');
  assert.ok(!('unsupportedReason' in searchYt));
  assert.equal(searchYt.actionType, 'open_url');
  assert.match(String(searchYt.args?.url), /youtube\.com\/results\?search_query=lofi%20beats/);

  const flashlight = await adapter.executeAssistantAction('flashlight_control', { enable: true }, 'a3');
  assert.equal(flashlight.success, false);
  assert.equal(flashlight.status, 'unsupported_platform');

  const simCall = await adapter.executeAssistantAction('call_contact', { recipient: 'Ma' }, 'a4');
  assert.equal(simCall.success, false);
  assert.equal(simCall.status, 'unsupported_platform');
});

test('AndroidAdapter honestly rejects Windows-only desktop actions', async () => {
  const adapter = new AndroidAdapter();
  const res = await adapter.executeAssistantAction('window_close', { titleQuery: 'Chrome' }, 'w1');
  assert.ok(res);
  assert.equal(res.success, false);
  assert.equal(res.status, 'unsupported_platform');
});

test('WebFallbackAdapter honestly reports OS-level limitations', async () => {
  const adapter = new WebFallbackAdapter();
  const res = await adapter.executeAssistantAction('open_app', { app_name: 'Chrome' }, 'w2');
  assert.equal(res.success, false);
  assert.equal(res.status, 'unsupported_platform');
  const screen = await adapter.captureScreen();
  assert.equal(screen.imageBase64, '');
  assert.ok(screen.error);
});

test('desktopPolicy blocks banking, password managers, OTP prompts, shell payloads, and unsafe URLs', () => {
  assert.equal(
    desktopPolicy.evaluateSensitiveContext({ windowTitle: 'SBI Online NetBanking', processName: 'chrome' }).blocked,
    true
  );
  assert.equal(
    desktopPolicy.evaluateSensitiveContext({ windowTitle: 'Sign in - Enter Password', processName: 'msedge' }).blocked,
    true
  );
  assert.equal(
    desktopPolicy.evaluateSensitiveContext({ windowTitle: 'My Vault', processName: '1Password' }).blocked,
    true
  );
  assert.equal(
    desktopPolicy.evaluateSensitiveContext({ windowTitle: 'Untitled - Notepad', processName: 'notepad' }).blocked,
    false
  );

  const badType = desktopPolicy.validateDesktopActionRequest({
    actionType: 'keyboard_type',
    args: { text: 'hello && cmd.exe /c dir' },
  });
  assert.equal(badType.valid, false);
  assert.equal(badType.status, 'blocked');

  const badUrl = desktopPolicy.validateDesktopActionRequest({
    actionType: 'open_url',
    args: { url: 'file:///C:/Windows/System32/cmd.exe' },
  });
  assert.equal(badUrl.valid, false);
  assert.equal(badUrl.status, 'blocked');

  const closeReq = desktopPolicy.validateDesktopActionRequest({
    actionType: 'window_close',
    args: { titleQuery: 'Notepad' },
  });
  assert.equal(closeReq.valid, true);
  assert.equal(closeReq.request.requiresConfirmation, true);

  const altF4Req = desktopPolicy.validateDesktopActionRequest({
    actionType: 'keyboard_shortcut',
    args: { keys: 'alt+f4' },
  });
  assert.equal(altF4Req.valid, true);
  assert.equal(altF4Req.request.requiresConfirmation, true);
});

test('windowsAutomation reports system info cleanly and honestly handles non-Windows hosts', async () => {
  const sysInfo = windowsAutomation.getSystemInfo();
  assert.ok(sysInfo.cpuCount >= 1);
  assert.ok(sysInfo.totalMemoryGb > 0);

  if (process.platform !== 'win32') {
    const res = await windowsAutomation.executeValidatedWindowsAction({
      actionId: 't_win_1',
      actionType: 'mouse_click',
      args: { x: 100, y: 100, button: 'left', doubleClick: false },
    });
    assert.equal(res.success, false);
    assert.equal(res.status, 'unsupported_platform');
  }
});
