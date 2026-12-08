/**
 * ZONI AI — Shared Cross-Platform Adapter Architecture
 *
 * Unifies Android APK (`AndroidAdapter`), Windows Desktop Electron (`WindowsDesktopAdapter`),
 * and Web Browser fallback (`WebFallbackAdapter`) behind one clean contract so Zoni AI's
 * conversation, voice, command interpretation, task planning, memory, and tool execution
 * share a single core while honestly reporting platform-specific availability.
 */

import type { ToolExecutionReport } from './assistantActionRegistry';
import {
  cancelPendingActionViaNativeBridge,
  captureNativeScreenSnapshot,
  confirmPendingActionViaNativeBridge,
  detectAndroidRuntimeMode,
  executeTypedActionViaNativeBridge,
  executeVerifiedWorkflowViaNativeBridge,
  getNativeAndroidBridge,
} from './androidBridge';

export type ZoniPlatform = 'android' | 'windows' | 'web';

export interface PlatformCapabilities {
  platform: ZoniPlatform;
  osName: string;
  isNativeShell: boolean;
  supportsAppLaunch: boolean;
  supportsScreenUnderstanding: boolean;
  supportsMouseKeyboardControl: boolean;
  supportsWindowManagement: boolean;
  supportsMultiStepTasks: boolean;
  supportsSimCalling: boolean;
  supportsSms: boolean;
  supportsFlashlight: boolean;
  supportsWakeWord: boolean;
  supportsNotifications: boolean;
}

export interface DesktopPermissionState {
  automationEnabled: boolean;
  screenCaptureAuthorized: boolean;
  appLaunchEnabled: boolean;
  windowManagementEnabled: boolean;
  inputControlEnabled: boolean;
  requireConfirmationForDestructive: boolean;
}

export type DesktopActionName =
  | 'launch_app'
  | 'mouse_click'
  | 'keyboard_type'
  | 'keyboard_shortcut'
  | 'scroll'
  | 'window_focus'
  | 'window_minimize'
  | 'window_maximize'
  | 'window_close'
  | 'list_windows'
  | 'capture_screen'
  | 'analyze_screen'
  | 'system_info'
  | 'volume_control'
  | 'open_url';

export interface DesktopActionRequest {
  actionId?: string;
  actionType: DesktopActionName | string;
  args?: Record<string, string | boolean | number>;
}

export interface DesktopMultiStepReport {
  success: boolean;
  completedSteps: number;
  totalSteps: number;
  status: string;
  message: string;
  results: ToolExecutionReport[];
}

export interface DesktopScreenCaptureResult {
  success: boolean;
  blocked?: boolean;
  status: string;
  imageBase64?: string;
  mimeType?: string;
  windowTitle?: string;
  processName?: string;
  error?: string;
}

export interface DesktopWindowContext {
  supported: boolean;
  windowTitle: string;
  processName: string;
  processId: number;
  platform: string;
  error?: string;
}

export interface DesktopPlatformInfo {
  platform: string;
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  system: {
    platform: string;
    osType: string;
    osRelease: string;
    arch: string;
    cpuCount: number;
    totalMemoryGb: number;
    freeMemoryGb: number;
    uptimeMinutes: number;
    nativeWindowsAutomationAvailable: boolean;
  };
}

export interface DesktopExecutionRecord {
  actionId: string;
  actionType: string;
  success: boolean;
  status: string;
  message: string;
  timestampIso: string;
}

export interface DesktopBridgeApi {
  readonly isElectron?: boolean;
  getPlatformInfo: () => Promise<DesktopPlatformInfo>;
  getPermissions: () => Promise<DesktopPermissionState>;
  setPermissions: (partial: Partial<DesktopPermissionState>) => Promise<DesktopPermissionState>;
  executeAction: (request: DesktopActionRequest) => Promise<ToolExecutionReport>;
  confirmPendingAction: (pendingActionId: string) => Promise<ToolExecutionReport>;
  cancelPendingAction: (pendingActionId: string) => Promise<ToolExecutionReport>;
  executeMultiStepTask: (steps: DesktopActionRequest[]) => Promise<DesktopMultiStepReport>;
  captureAuthorizedScreen: () => Promise<DesktopScreenCaptureResult>;
  getActiveWindowContext: () => Promise<DesktopWindowContext>;
  getExecutionHistory: () => Promise<DesktopExecutionRecord[]>;
}

declare global {
  interface Window {
    ZoniDesktop?: DesktopBridgeApi;
  }
}

export interface ScreenCapturePayload {
  imageBase64: string;
  visibleText: string;
  windowTitle?: string;
  blocked?: boolean;
  error?: string;
}

export interface ZoniPlatformAdapter {
  readonly platform: ZoniPlatform;
  getCapabilities(): PlatformCapabilities;
  executeAssistantAction(
    actionType: string,
    args: Record<string, string | boolean | number>,
    actionId?: string
  ): Promise<ToolExecutionReport | null>;
  confirmPendingAction(
    pendingActionId: string,
    editedMessage?: string,
    useNotificationReply?: boolean
  ): Promise<ToolExecutionReport | null>;
  cancelPendingAction(pendingActionId: string): Promise<ToolExecutionReport | null>;
  captureScreen(): Promise<ScreenCapturePayload>;
  executeMultiStepTask(
    steps: Array<{ actionType: string; args: Record<string, string | boolean | number> }>
  ): Promise<DesktopMultiStepReport>;
}

const ANDROID_ONLY_ACTIONS = new Set([
  'flashlight_control',
  'call_contact',
  'prepare_sms',
  'answer_incoming_call',
  'reject_incoming_call',
  'end_active_call',
  'contact_search',
  'read_notifications',
  'whatsapp_delete_message',
  'whatsapp_delete_chat',
]);

const WINDOWS_ONLY_ACTIONS = new Set([
  'mouse_click',
  'keyboard_shortcut',
  'window_focus',
  'window_minimize',
  'window_maximize',
  'window_close',
  'list_windows',
  'system_info',
]);

export function getDesktopBridge(
  win: typeof window | undefined = typeof window !== 'undefined' ? window : undefined
): DesktopBridgeApi | null {
  if (!win) return null;
  if (win.ZoniDesktop && typeof win.ZoniDesktop === 'object') {
    return win.ZoniDesktop;
  }
  return null;
}

export function detectZoniPlatform(
  win: typeof window | undefined = typeof window !== 'undefined' ? window : undefined,
  nav: Navigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined
): ZoniPlatform {
  if (getDesktopBridge(win)) {
    return 'windows';
  }
  const androidMode = detectAndroidRuntimeMode(win, nav);
  if (androidMode === 'native-android-apk' || androidMode === 'capacitor-android') {
    return 'android';
  }
  return 'web';
}

/**
 * Translates shared ZONI AI assistant actions into allowlisted Windows Desktop IPC actions.
 */
export function mapAssistantActionToDesktopRequest(
  actionType: string,
  args: Record<string, string | boolean | number>,
  actionId?: string
): DesktopActionRequest | { unsupportedReason: string } {
  const cleanType = String(actionType || '').trim().toLowerCase();

  if (ANDROID_ONLY_ACTIONS.has(cleanType)) {
    return {
      unsupportedReason: `Action "${cleanType}" requires Android mobile telephony/hardware and is not available on Windows Desktop.`,
    };
  }

  switch (cleanType) {
    case 'open_app':
    case 'launch_app':
      return {
        actionId,
        actionType: 'launch_app',
        args: { appName: String(args.app_name || args.appName || '') },
      };

    case 'open_system_settings':
      return {
        actionId,
        actionType: 'launch_app',
        args: { appName: 'settings' },
      };

    case 'scroll_screen':
    case 'scroll':
      return {
        actionId,
        actionType: 'scroll',
        args: {
          direction: String(args.direction || 'down'),
          amount: Number(args.amount || 3),
        },
      };

    case 'enter_text_in_visible_field':
    case 'keyboard_type':
      return {
        actionId,
        actionType: 'keyboard_type',
        args: {
          text: String(args.text || ''),
          pressEnter: Boolean(args.pressEnter),
        },
      };

    case 'capture_screenshot':
    case 'capture_screen':
      return {
        actionId,
        actionType: 'capture_screen',
        args: {},
      };

    case 'read_visible_screen':
    case 'analyze_screen':
      return {
        actionId,
        actionType: 'analyze_screen',
        args: { question: String(args.question || '') },
      };

    case 'volume_control':
      return {
        actionId,
        actionType: 'volume_control',
        args: { action: String(args.action || 'up') },
      };

    case 'search_web': {
      const query = String(args.query || '').trim();
      return {
        actionId,
        actionType: 'open_url',
        args: {
          url: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
        },
      };
    }

    case 'search_youtube': {
      const query = String(args.query || '').trim();
      return {
        actionId,
        actionType: 'open_url',
        args: {
          url: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
        },
      };
    }

    case 'mouse_click':
    case 'keyboard_shortcut':
    case 'window_focus':
    case 'window_minimize':
    case 'window_maximize':
    case 'window_close':
    case 'list_windows':
    case 'system_info':
    case 'open_url':
      return {
        actionId,
        actionType: cleanType,
        args,
      };

    default:
      return {
        unsupportedReason: `Action "${cleanType}" is not mapped for Windows Desktop automation.`,
      };
  }
}

export class AndroidAdapter implements ZoniPlatformAdapter {
  readonly platform: ZoniPlatform = 'android';

  getCapabilities(): PlatformCapabilities {
    const hasNative = Boolean(getNativeAndroidBridge());
    return {
      platform: 'android',
      osName: 'Android',
      isNativeShell: hasNative,
      supportsAppLaunch: hasNative,
      supportsScreenUnderstanding: hasNative,
      supportsMouseKeyboardControl: false,
      supportsWindowManagement: false,
      supportsMultiStepTasks: hasNative,
      supportsSimCalling: hasNative,
      supportsSms: hasNative,
      supportsFlashlight: hasNative,
      supportsWakeWord: hasNative,
      supportsNotifications: hasNative,
    };
  }

  async executeAssistantAction(
    actionType: string,
    args: Record<string, string | boolean | number>,
    actionId?: string
  ): Promise<ToolExecutionReport | null> {
    if (WINDOWS_ONLY_ACTIONS.has(actionType)) {
      return {
        actionId: actionId || `act_${Date.now()}`,
        actionType,
        success: false,
        verified: true,
        status: 'unsupported_platform',
        message: `Desktop action "${actionType}" is only available in the ZONI AI Windows Desktop app.`,
      };
    }
    return executeTypedActionViaNativeBridge(actionType, args, actionId);
  }

  async confirmPendingAction(
    pendingActionId: string,
    editedMessage: string = '',
    useNotificationReply: boolean = false
  ): Promise<ToolExecutionReport | null> {
    return confirmPendingActionViaNativeBridge(pendingActionId, editedMessage, useNotificationReply);
  }

  async cancelPendingAction(pendingActionId: string): Promise<ToolExecutionReport | null> {
    return cancelPendingActionViaNativeBridge(pendingActionId);
  }

  async captureScreen(): Promise<ScreenCapturePayload> {
    const snap = captureNativeScreenSnapshot();
    return {
      imageBase64: snap.imageBase64,
      visibleText: snap.visibleText,
      error: snap.error,
    };
  }

  async executeMultiStepTask(
    steps: Array<{ actionType: string; args: Record<string, string | boolean | number> }>
  ): Promise<DesktopMultiStepReport> {
    const nativeSteps = steps.map((s) => ({
      action: s.actionType,
      ...Object.fromEntries(
        Object.entries(s.args).map(([k, v]) => [k, typeof v === 'boolean' ? String(v) : v])
      ),
    }));
    const report = executeVerifiedWorkflowViaNativeBridge(nativeSteps);
    if (!report) {
      return {
        success: false,
        completedSteps: 0,
        totalSteps: steps.length,
        status: 'native_bridge_unavailable',
        message: 'Android Accessibility workflow bridge is unavailable.',
        results: [],
      };
    }
    return {
      success: report.success,
      completedSteps: report.success ? steps.length : 0,
      totalSteps: steps.length,
      status: report.status,
      message: report.message,
      results: [report],
    };
  }
}

export class WindowsDesktopAdapter implements ZoniPlatformAdapter {
  readonly platform: ZoniPlatform = 'windows';
  private readonly bridge: DesktopBridgeApi;

  constructor(bridge: DesktopBridgeApi) {
    this.bridge = bridge;
  }

  getCapabilities(): PlatformCapabilities {
    return {
      platform: 'windows',
      osName: 'Windows Desktop',
      isNativeShell: true,
      supportsAppLaunch: true,
      supportsScreenUnderstanding: true,
      supportsMouseKeyboardControl: true,
      supportsWindowManagement: true,
      supportsMultiStepTasks: true,
      supportsSimCalling: false,
      supportsSms: false,
      supportsFlashlight: false,
      supportsWakeWord: false,
      supportsNotifications: true,
    };
  }

  async executeAssistantAction(
    actionType: string,
    args: Record<string, string | boolean | number>,
    actionId?: string
  ): Promise<ToolExecutionReport> {
    const mapped = mapAssistantActionToDesktopRequest(actionType, args, actionId);
    if ('unsupportedReason' in mapped) {
      return {
        actionId: actionId || `desk_${Date.now()}`,
        actionType,
        success: false,
        verified: true,
        status: 'unsupported_platform',
        message: mapped.unsupportedReason,
      };
    }
    return this.bridge.executeAction(mapped);
  }

  async confirmPendingAction(pendingActionId: string): Promise<ToolExecutionReport> {
    return this.bridge.confirmPendingAction(pendingActionId);
  }

  async cancelPendingAction(pendingActionId: string): Promise<ToolExecutionReport> {
    return this.bridge.cancelPendingAction(pendingActionId);
  }

  async captureScreen(): Promise<ScreenCapturePayload> {
    const result = await this.bridge.captureAuthorizedScreen();
    return {
      imageBase64: result.imageBase64 || '',
      visibleText: result.windowTitle ? `Active Window: ${result.windowTitle}` : '',
      windowTitle: result.windowTitle,
      blocked: Boolean(result.blocked),
      error: result.error,
    };
  }

  async executeMultiStepTask(
    steps: Array<{ actionType: string; args: Record<string, string | boolean | number> }>
  ): Promise<DesktopMultiStepReport> {
    const mappedSteps: DesktopActionRequest[] = [];
    for (let i = 0; i < steps.length; i++) {
      const mapped = mapAssistantActionToDesktopRequest(
        steps[i].actionType,
        steps[i].args,
        `desk_step_${i + 1}`
      );
      if ('unsupportedReason' in mapped) {
        return {
          success: false,
          completedSteps: 0,
          totalSteps: steps.length,
          status: 'unsupported_platform',
          message: mapped.unsupportedReason,
          results: [],
        };
      }
      mappedSteps.push(mapped);
    }
    return this.bridge.executeMultiStepTask(mappedSteps);
  }
}

export class WebFallbackAdapter implements ZoniPlatformAdapter {
  readonly platform: ZoniPlatform = 'web';

  getCapabilities(): PlatformCapabilities {
    return {
      platform: 'web',
      osName: 'Web Browser',
      isNativeShell: false,
      supportsAppLaunch: false,
      supportsScreenUnderstanding: false,
      supportsMouseKeyboardControl: false,
      supportsWindowManagement: false,
      supportsMultiStepTasks: false,
      supportsSimCalling: false,
      supportsSms: false,
      supportsFlashlight: false,
      supportsWakeWord: false,
      supportsNotifications: typeof Notification !== 'undefined',
    };
  }

  async executeAssistantAction(
    actionType: string,
    _args: Record<string, string | boolean | number>,
    actionId?: string
  ): Promise<ToolExecutionReport> {
    return {
      actionId: actionId || `web_${Date.now()}`,
      actionType,
      success: false,
      verified: true,
      status: 'unsupported_platform',
      message: `OS-level action "${actionType}" requires the installed ZONI AI Android APK or Windows Desktop application.`,
    };
  }

  async confirmPendingAction(pendingActionId: string): Promise<ToolExecutionReport> {
    return {
      actionId: pendingActionId,
      actionType: 'confirm_pending_action',
      success: false,
      verified: true,
      status: 'unsupported_platform',
      message: 'Native pending action confirmation is unavailable in web preview.',
    };
  }

  async cancelPendingAction(pendingActionId: string): Promise<ToolExecutionReport> {
    return {
      actionId: pendingActionId,
      actionType: 'cancel_pending_action',
      success: false,
      verified: true,
      status: 'unsupported_platform',
      message: 'Native pending action cancellation is unavailable in web preview.',
    };
  }

  async captureScreen(): Promise<ScreenCapturePayload> {
    return {
      imageBase64: '',
      visibleText: '',
      error: 'Screen capture requires the installed ZONI AI Android APK or Windows Desktop application.',
    };
  }

  async executeMultiStepTask(
    steps: Array<{ actionType: string; args: Record<string, string | boolean | number> }>
  ): Promise<DesktopMultiStepReport> {
    return {
      success: false,
      completedSteps: 0,
      totalSteps: steps.length,
      status: 'unsupported_platform',
      message: 'Multi-step OS automation requires the ZONI AI Android APK or Windows Desktop application.',
      results: [],
    };
  }
}

export function createPlatformAdapter(
  win: typeof window | undefined = typeof window !== 'undefined' ? window : undefined,
  nav: Navigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined
): ZoniPlatformAdapter {
  const desktopBridge = getDesktopBridge(win);
  if (desktopBridge) {
    return new WindowsDesktopAdapter(desktopBridge);
  }
  const platform = detectZoniPlatform(win, nav);
  if (platform === 'android') {
    return new AndroidAdapter();
  }
  return new WebFallbackAdapter();
}

export function getActivePlatformAdapter(): ZoniPlatformAdapter {
  return createPlatformAdapter();
}
