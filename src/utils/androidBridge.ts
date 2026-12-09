/**
 * Native Android System Bridge & Runtime Detector for Zoni AI
 *
 * Bridges web/WebView execution cleanly with the native Android Kotlin layer
 * (`window.ZoniAndroidBridge` exposed via @JavascriptInterface in ZoniWebAppInterface.kt),
 * Capacitor native plugins, or installed Android WebAPK / Chrome intents.
 */

import type { ToolExecutionReport } from './assistantActionRegistry';
import {
  DEFAULT_WAKE_WORD_CONFIG,
  type CallControlActionResult,
  type IncomingCallStatusSnapshot,
  type VoiceLifecycleState,
  type WakeWordStatusSnapshot,
} from './voiceLifecycle';

export interface NativeAndroidBridge {
  // Typed 36-tool allowlisted action engine
  executeTypedActionJson?: (requestJson: string) => string;
  confirmPendingActionJson?: (
    pendingActionId: string,
    editedMessage: string,
    useNotificationReply: boolean
  ) => string;
  cancelPendingActionJson?: (pendingActionId: string) => string;
  listInstalledAppsJson?: () => string;
  getRuntimeDiagnosticsJson?: () => string;

  // On-Device Wake Word & 24-Hour Transparent Background Listening
  getWakeWordStatusJson?: () => string;
  setWakeWordEnabled?: (enabled: boolean) => string;
  setWakePhrase?: (phrase: string) => string;
  setWakeConfigJson?: (configJson: string) => string;
  startBackgroundWakeWordJson?: () => string;
  stopBackgroundWakeWordJson?: () => string;
  notifyVoiceSessionState?: (state: string) => boolean;
  pauseWakeWordForVoiceSession?: () => boolean;
  resumeWakeWordAfterVoiceSession?: () => boolean;
  syncAssistantSettingsJson?: (settingsJson: string) => boolean;

  // Incoming & Active Phone Call Control (TelecomManager / InCallService)
  getIncomingCallStatusJson?: () => string;
  answerIncomingCallJson?: () => string;
  rejectIncomingCallJson?: () => string;
  endActiveCallJson?: () => string;
  requestCallControlRole?: () => boolean;

  // Hardware, Calls, Contacts, SMS, WhatsApp
  setFlashlight?: (enable: boolean) => boolean;
  placeCall?: (phoneNumber: string) => boolean;
  callContactDetailedJson?: (queryOrNumber: string) => string;
  searchContactsJson?: (query: string) => string;
  getLocalCallHistoryJson?: () => string;
  clearLocalCallHistory?: () => boolean;
  sendSms?: (phoneNumber: string, message: string) => boolean;
  openWhatsApp?: (phoneNumber: string, message: string) => boolean;
  prepareWhatsAppContactJson?: (contactOrNumber: string, message: string) => string;
  vibrate?: (durationMs: number) => boolean;
  openCamera?: () => boolean;
  adjustVolumeJson?: (action: string) => string;
  getBatteryStatusJson?: () => string;
  launchApp?: (appQuery: string) => boolean;
  launchAppDetailedJson?: (appQuery: string) => string;
  openSystemSettings?: (target: string) => boolean;
  isDefaultDigitalAssistant?: () => boolean;
  requestDefaultDigitalAssistant?: () => boolean;
  requestRuntimePermission?: (permissionKey: string) => boolean;
  requestScreenCaptureConsent?: () => boolean;
  isScreenCaptureActive?: () => boolean;
  captureScreenFrameJson?: () => string;
  stopScreenCapture?: () => boolean;
  saveScreenshotToGalleryJson?: (base64Jpeg: string) => string;
  shareScreenshotJson?: (base64Jpeg: string) => string;
  getStrictAnswerMode?: () => boolean;
  setStrictAnswerMode?: (enabled: boolean) => boolean;
  getVolumeButtonGestureConfigJson?: () => string;
  setVolumeButtonGestureConfigJson?: (configJson: string) => string;
  activateBackgroundCommandModeJson?: (source: string) => string;
  getVisibleScreenText?: () => string;
  readVisibleScreenDetailedJson?: () => string;
  performAccessibilityAction?: (command: string) => boolean;
  performAccessibilityActionDetailedJson?: (command: string) => string;
  executeVerifiedWorkflowJson?: (stepsJson: string) => string;
  scrollScreen?: (direction: string) => boolean;
  enterAccessibleText?: (targetHint: string, text: string) => boolean;
  getRecentNotificationsJson?: () => string;
  clearRecentNotifications?: () => boolean;
  replyToNotification?: (notificationKey: string, replyText: string) => boolean;
  getAutoReplyRulesJson?: () => string;
  saveAutoReplyRulesJson?: (rulesJson: string) => boolean;
  setAutoReplyEnabled?: (enabled: boolean) => boolean;
  setFloatingOrbEnabled?: (enable: boolean) => boolean;
  isFloatingOrbEnabled?: () => boolean;
  showNotification?: (title: string, body: string) => boolean;
  getPermissionsStatusJson?: () => string;
  requestNativePermissions?: () => boolean;
  getDeviceInfoJson?: () => string;
  saveGeminiApiKey?: (apiKey: string) => boolean;
  deleteGeminiApiKey?: () => boolean;
  getGeminiApiKeyStatusJson?: () => string;
  getGeminiApiKeyForRequest?: () => string;
  saveBackendApiToken?: (token: string) => boolean;
  deleteBackendApiToken?: () => boolean;
  getBackendApiTokenStatusJson?: () => string;
  getBackendApiTokenForRequest?: () => string;
  openOnboardingWizard?: () => boolean;

  // Permanent Local Conversation Memory & Encrypted Long-Term Memory (Room v3)
  saveLocalConversationMessage?: (role: string, text: string, language: string) => boolean;
  saveLocalConversationRecordJson?: (recordJson: string) => string;
  getLocalConversationHistoryJson?: (limit: number, offset: number) => string;
  searchLocalConversationsJson?: (paramsJson: string) => string;
  getLocalConversationDatesJson?: (limit: number, offset: number) => string;
  exportEncryptedBackupJson?: (passphrase: string) => string;
  restoreEncryptedBackupJson?: (
    encryptedArchiveJson: string,
    passphrase: string,
    replaceExisting: boolean
  ) => string;
  getDatabaseHealthJson?: () => string;
  recoverPendingWritesJson?: () => string;
  getLocalMemorySummaryJson?: () => string;
  recallLocalMemoryJson?: (query: string, language: string) => string;
  buildCompactMemoryContext?: (query: string) => string;
  clearLocalConversationHistory?: () => boolean;
  clearLocalLongTermMemory?: () => boolean;

  // Network Quality Snapshot (Low-Internet Optimization)
  getNetworkQualityJson?: () => string;

  // Optional Consent-Based On-Device Speaker Verification (Local AES-256-GCM Encrypted)
  getSpeakerVerificationStatusJson?: () => string;
  saveSpeakerVoiceprintJson?: (voiceprintJson: string) => boolean;
  setSpeakerVerificationConfigJson?: (configJson: string) => string;
  clearSpeakerVoiceprint?: () => boolean;
}

export type AndroidRuntimeMode =
  | 'native-android-apk'
  | 'capacitor-android'
  | 'android-pwa'
  | 'android-browser'
  | 'web-desktop';

export interface AndroidDeviceInfo {
  manufacturer: string;
  model: string;
  sdkInt: number;
  release: string;
  appVersion: string;
  packageName?: string;
}

export interface NativePermissionSnapshot {
  recordAudio: boolean;
  camera: boolean;
  callPhone: boolean;
  readContacts: boolean;
  sendSms: boolean;
  location: boolean;
  notifications: boolean;
  bluetooth?: boolean;
  readPhoneState?: boolean;
  answerPhoneCalls?: boolean;
  defaultDialerRole?: boolean;
  wakeWordEnabled?: boolean;
  backgroundWakeWordRunning?: boolean;
  batteryOptimizationIgnored: boolean;
  overlayAllowed: boolean;
  notificationListenerEnabled: boolean;
  accessibilityEnabled: boolean;
  defaultAssistant?: boolean;
  screenCaptureActive?: boolean;
}

export interface NativeNotificationItem {
  key: string;
  packageName: string;
  appName: string;
  title: string;
  text: string;
  isWhatsApp: boolean;
  canReply: boolean;
  timestampMillis: number;
}

export interface InstalledAppEntry {
  label: string;
  packageName: string;
}

export interface NativeDetailedActionResponse {
  status: string;
  message: string;
  success?: boolean;
  verified?: boolean;
  contactName?: string;
  phoneNumber?: string;
  usedDirectCall?: boolean;
  appLabel?: string;
  packageName?: string;
  numbers?: string[];
  candidates?: Array<{ id?: string; name?: string; label?: string; phone?: string; packageName?: string }>;
}

declare global {
  interface Window {
    ZoniAndroidBridge?: NativeAndroidBridge;
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  }
}

export function getNativeAndroidBridge(): NativeAndroidBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.ZoniAndroidBridge;
  if (bridge && typeof bridge === 'object') {
    return bridge;
  }
  return null;
}

export function detectAndroidRuntimeMode(
  win: typeof window | undefined = typeof window !== 'undefined' ? window : undefined,
  nav: Navigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined
): AndroidRuntimeMode {
  if (!win) return 'web-desktop';

  if (win.ZoniAndroidBridge && typeof win.ZoniAndroidBridge === 'object') {
    return 'native-android-apk';
  }

  if (
    Boolean(win.Capacitor?.isNativePlatform?.()) ||
    win.location?.protocol === 'capacitor:' ||
    win.location?.protocol === 'ionic:'
  ) {
    return 'capacitor-android';
  }

  const ua = (nav?.userAgent || '').toLowerCase();
  const isAndroidUa = ua.includes('android');
  const isStandalone =
    typeof win.matchMedia === 'function' &&
    win.matchMedia('(display-mode: standalone)').matches;

  if (isAndroidUa && isStandalone) {
    return 'android-pwa';
  }
  if (isAndroidUa) {
    return 'android-browser';
  }
  return 'web-desktop';
}

export function isRunningOnNativeAndroid(): boolean {
  const mode = detectAndroidRuntimeMode();
  return mode === 'native-android-apk' || mode === 'capacitor-android';
}

/**
 * Known Android package names for deep intent launching from Chrome / WebAPK
 */
export const ANDROID_APP_PACKAGES: Record<string, string> = {
  youtube: 'com.google.android.youtube',
  ইউটিউব: 'com.google.android.youtube',
  यूट्यूब: 'com.google.android.youtube',
  whatsapp: 'com.whatsapp',
  হোয়াটসঅ্যাপ: 'com.whatsapp',
  হোয়াটসঅ্যাপ: 'com.whatsapp',
  व्हाट्सएप: 'com.whatsapp',
  chrome: 'com.android.chrome',
  ক্রোম: 'com.android.chrome',
  क्रोम: 'com.android.chrome',
  maps: 'com.google.android.apps.maps',
  ম্যাপ: 'com.google.android.apps.maps',
  मैप्स: 'com.google.android.apps.maps',
  gmail: 'com.google.android.gm',
  জিমেইল: 'com.google.android.gm',
  जीमेल: 'com.google.android.gm',
  facebook: 'com.facebook.katana',
  ফেসবুক: 'com.facebook.katana',
  फेसबुक: 'com.facebook.katana',
  instagram: 'com.instagram.android',
  ইনস্টাগ্রাম: 'com.instagram.android',
  इंस्टाग्राम: 'com.instagram.android',
  telegram: 'org.telegram.messenger',
  টেলিগ্রাম: 'org.telegram.messenger',
  spotify: 'com.spotify.music',
  স্পটিফাই: 'com.spotify.music',
  camera: 'com.android.camera',
  ক্যামেরা: 'com.android.camera',
  कैमरा: 'com.android.camera',
  clock: 'com.google.android.deskclock',
  calculator: 'com.google.android.calculator',
  ক্যালকুলেটর: 'com.google.android.calculator',
  settings: 'com.android.settings',
  সেটিংস: 'com.android.settings',
  सेटिंग्स: 'com.android.settings',
};

export function resolveAndroidPackageForQuery(appQuery: string): string | null {
  const clean = appQuery.trim().toLowerCase();
  if (!clean) return null;
  for (const [key, pkg] of Object.entries(ANDROID_APP_PACKAGES)) {
    if (clean.includes(key)) {
      return pkg;
    }
  }
  return null;
}

export function buildAndroidIntentUrl(packageName: string, fallbackUrl?: string): string {
  const fallbackParam = fallbackUrl
    ? `;S.browser_fallback_url=${encodeURIComponent(fallbackUrl)}`
    : '';
  return `intent://#Intent;package=${packageName}${fallbackParam};end`;
}

export function parseNativeBatteryJson(
  rawJson: string | undefined | null
): { level: number; charging: boolean } | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson);
    if (typeof parsed?.level === 'number') {
      return {
        level: Math.max(0, Math.min(100, Math.round(parsed.level))),
        charging: Boolean(parsed.charging),
      };
    }
  } catch {
    // ignore malformed bridge JSON
  }
  return null;
}

export function executeTypedActionViaNativeBridge(
  actionType: string,
  args: Record<string, string | boolean | number>,
  actionId?: string
): ToolExecutionReport | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.executeTypedActionJson) return null;
  try {
    const payload = JSON.stringify({
      actionId: actionId || `act_${Date.now()}`,
      actionType,
      arguments: args,
    });
    const raw = bridge.executeTypedActionJson(payload);
    const parsed = JSON.parse(raw) as ToolExecutionReport;
    return {
      ...parsed,
      target:
        parsed.target ||
        String(parsed.data?.target || parsed.data?.contactName || parsed.data?.title || ''),
      executionStatus: parsed.executionStatus || parsed.status || 'unknown',
      status: parsed.status || parsed.executionStatus || 'unknown',
    };
  } catch {
    return null;
  }
}

export function confirmPendingActionViaNativeBridge(
  pendingActionId: string,
  editedMessage: string = '',
  useNotificationReply: boolean = false
): ToolExecutionReport | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.confirmPendingActionJson) return null;
  try {
    return JSON.parse(
      bridge.confirmPendingActionJson(pendingActionId, editedMessage, useNotificationReply)
    ) as ToolExecutionReport;
  } catch {
    return null;
  }
}

export function cancelPendingActionViaNativeBridge(pendingActionId: string): ToolExecutionReport | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.cancelPendingActionJson) return null;
  try {
    return JSON.parse(bridge.cancelPendingActionJson(pendingActionId)) as ToolExecutionReport;
  } catch {
    return null;
  }
}

export function listInstalledAppsViaNativeBridge(): InstalledAppEntry[] | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.listInstalledAppsJson) return null;
  try {
    const parsed = JSON.parse(bridge.listInstalledAppsJson());
    return Array.isArray(parsed?.apps) ? (parsed.apps as InstalledAppEntry[]) : [];
  } catch {
    return null;
  }
}

export interface NativeRuntimeDiagnostics {
  bridgeConnected: boolean;
  accessibilityEnabled: boolean | null;
  contactsPermissionGranted: boolean | null;
  callPhonePermissionGranted?: boolean | null;
  recordAudioPermissionGranted?: boolean | null;
  notificationsPermissionGranted?: boolean | null;
  notificationListenerEnabled?: boolean | null;
  installedAppDiscoveryStatus: string;
  installedAppCount: number | null;
  lastActionRequested: string;
  lastActionResult: string;
  lastFailureReason: string;
}

function readOptionalBoolean(
  obj: Record<string, unknown>,
  ...keys: string[]
): boolean | null {
  for (const key of keys) {
    if (typeof obj[key] === 'boolean') {
      return obj[key] as boolean;
    }
  }
  return null;
}

function readOptionalFiniteNumber(
  obj: Record<string, unknown>,
  ...keys: string[]
): number | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
  }
  return null;
}

function readOptionalString(
  obj: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

/**
 * Validates and normalizes JSON returned by Android's `getRuntimeDiagnosticsJson()`.
 * Handles both the canonical schema (`accessibilityEnabled`, `installedAppDiscoveryStatus`, `installedAppCount`)
 * and legacy Android APK payloads (`accessibilityConnected`, `readContactsGranted`, `installedAppsCount`, `packageVisibilityOk`)
 * without fabricating missing values or throwing on omitted optional keys.
 */
export function parseNativeRuntimeDiagnosticsJson(
  rawJson: string | undefined | null
): NativeRuntimeDiagnostics | null {
  if (!rawJson || typeof rawJson !== 'string') return null;
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;

    const installedCount = readOptionalFiniteNumber(
      record,
      'installedAppCount',
      'installedAppsCount'
    );
    const packageVisibilityOk = readOptionalBoolean(record, 'packageVisibilityOk');
    const explicitDiscoveryStatus = readOptionalString(
      record,
      'installedAppDiscoveryStatus'
    );

    const installedAppDiscoveryStatus =
      explicitDiscoveryStatus ||
      (installedCount !== null && installedCount < 0
        ? 'error'
        : packageVisibilityOk === true || (installedCount !== null && installedCount > 0)
        ? 'ready'
        : packageVisibilityOk === false || installedCount === 0
        ? 'restricted_or_empty'
        : 'unavailable');

    return {
      bridgeConnected: readOptionalBoolean(record, 'bridgeConnected') ?? true,
      accessibilityEnabled: readOptionalBoolean(
        record,
        'accessibilityEnabled',
        'accessibilityConnected'
      ),
      contactsPermissionGranted: readOptionalBoolean(
        record,
        'contactsPermissionGranted',
        'readContactsGranted'
      ),
      callPhonePermissionGranted: readOptionalBoolean(
        record,
        'callPhonePermissionGranted',
        'callPhoneGranted'
      ),
      recordAudioPermissionGranted: readOptionalBoolean(
        record,
        'recordAudioPermissionGranted',
        'recordAudioGranted'
      ),
      notificationsPermissionGranted: readOptionalBoolean(
        record,
        'notificationsPermissionGranted',
        'postNotificationsGranted'
      ),
      notificationListenerEnabled: readOptionalBoolean(
        record,
        'notificationListenerEnabled'
      ),
      installedAppDiscoveryStatus,
      installedAppCount: installedCount,
      lastActionRequested: readOptionalString(record, 'lastActionRequested') || 'none',
      lastActionResult: readOptionalString(record, 'lastActionResult') || 'idle',
      lastFailureReason: readOptionalString(record, 'lastFailureReason'),
    };
  } catch {
    return null;
  }
}

/**
 * Formats the Settings Diagnostics "APP DISCOVERY" status label safely without ever calling
 * `.toUpperCase()` on undefined or printing `undefined APPS`.
 */
export function formatInstalledAppDiscoveryLabel(
  nativeDiag: Partial<NativeRuntimeDiagnostics> | null | undefined,
  fallbackAppCount: number | null,
  hasBridge: boolean
): string {
  if (nativeDiag) {
    const rawStatus =
      typeof nativeDiag.installedAppDiscoveryStatus === 'string'
        ? nativeDiag.installedAppDiscoveryStatus.trim()
        : '';
    const count =
      typeof nativeDiag.installedAppCount === 'number' &&
      Number.isFinite(nativeDiag.installedAppCount)
        ? nativeDiag.installedAppCount
        : fallbackAppCount;

    const statusLabel = (
      rawStatus ||
      (count !== null && count < 0
        ? 'error'
        : count !== null && count > 0
        ? 'ready'
        : count === 0
        ? 'restricted_or_empty'
        : 'unavailable')
    )
      .replace(/_/g, ' ')
      .toUpperCase();

    return count !== null && count >= 0
      ? `${statusLabel} (${count} APPS)`
      : statusLabel;
  }

  if (hasBridge) {
    return fallbackAppCount !== null && fallbackAppCount > 0
      ? `READY (${fallbackAppCount} APPS)`
      : 'RESTRICTED OR EMPTY';
  }

  return 'WEB PREVIEW (APK REQUIRED)';
}

export function getNativeRuntimeDiagnostics(): NativeRuntimeDiagnostics | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getRuntimeDiagnosticsJson) return null;
  try {
    const raw = bridge.getRuntimeDiagnosticsJson();
    return parseNativeRuntimeDiagnosticsJson(raw);
  } catch {
    return null;
  }
}

export function executeVerifiedWorkflowViaNativeBridge(
  steps: Array<Record<string, string | number>>
): ToolExecutionReport | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.executeVerifiedWorkflowJson) return null;
  try {
    return JSON.parse(bridge.executeVerifiedWorkflowJson(JSON.stringify(steps))) as ToolExecutionReport;
  } catch {
    return null;
  }
}

export function isDefaultDigitalAssistantViaNativeBridge(): boolean | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.isDefaultDigitalAssistant) return null;
  try {
    return Boolean(bridge.isDefaultDigitalAssistant());
  } catch {
    return null;
  }
}

export function requestDefaultDigitalAssistantViaNativeBridge(): boolean {
  const bridge = getNativeAndroidBridge();
  if (bridge?.requestDefaultDigitalAssistant) {
    try {
      return Boolean(bridge.requestDefaultDigitalAssistant());
    } catch {
      return false;
    }
  }
  if (bridge?.openSystemSettings) {
    try {
      return Boolean(bridge.openSystemSettings('default_assistant'));
    } catch {
      return false;
    }
  }
  return false;
}

export function getNativePermissionsSnapshot(): NativePermissionSnapshot | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getPermissionsStatusJson) return null;
  try {
    const raw = bridge.getPermissionsStatusJson();
    if (!raw) return null;
    return JSON.parse(raw) as NativePermissionSnapshot;
  } catch {
    return null;
  }
}

export function getNativeDeviceInfo(): AndroidDeviceInfo | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getDeviceInfoJson) return null;
  try {
    const raw = bridge.getDeviceInfoJson();
    if (!raw) return null;
    return JSON.parse(raw) as AndroidDeviceInfo;
  } catch {
    return null;
  }
}

export function toggleNativeFloatingOrb(enable: boolean): boolean {
  const bridge = getNativeAndroidBridge();
  if (bridge?.setFloatingOrbEnabled) {
    try {
      return Boolean(bridge.setFloatingOrbEnabled(enable));
    } catch {
      return false;
    }
  }
  return false;
}

export function callContactViaNativeBridge(queryOrNumber: string): NativeDetailedActionResponse | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.callContactDetailedJson) return null;
  try {
    return JSON.parse(bridge.callContactDetailedJson(queryOrNumber)) as NativeDetailedActionResponse;
  } catch {
    return null;
  }
}

export function prepareWhatsAppContactViaNativeBridge(
  contactOrNumber: string,
  message: string
): NativeDetailedActionResponse | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.prepareWhatsAppContactJson) return null;
  try {
    return JSON.parse(
      bridge.prepareWhatsAppContactJson(contactOrNumber, message)
    ) as NativeDetailedActionResponse;
  } catch {
    return null;
  }
}

export function launchAppDetailedViaNativeBridge(appQuery: string): NativeDetailedActionResponse | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.launchAppDetailedJson) return null;
  try {
    return JSON.parse(bridge.launchAppDetailedJson(appQuery)) as NativeDetailedActionResponse;
  } catch {
    return null;
  }
}

export function getRecentNativeNotifications(): NativeNotificationItem[] {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getRecentNotificationsJson) return [];
  try {
    const parsed = JSON.parse(bridge.getRecentNotificationsJson());
    return Array.isArray(parsed) ? (parsed as NativeNotificationItem[]) : [];
  } catch {
    return [];
  }
}

export function replyToNativeNotification(notificationKey: string, replyText: string): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.replyToNotification) return false;
  try {
    return Boolean(bridge.replyToNotification(notificationKey, replyText));
  } catch {
    return false;
  }
}

export function captureNativeScreenSnapshot(): {
  imageBase64: string;
  visibleText: string;
  error?: string;
} {
  const bridge = getNativeAndroidBridge();
  const visibleText = bridge?.getVisibleScreenText ? String(bridge.getVisibleScreenText() || '') : '';
  let imageBase64 = '';
  let error: string | undefined;

  if (bridge?.captureScreenFrameJson) {
    try {
      const parsed = JSON.parse(bridge.captureScreenFrameJson());
      if (parsed?.success && parsed.base64Jpeg) {
        imageBase64 = parsed.base64Jpeg;
      } else if (parsed?.error) {
        error = parsed.error;
      }
    } catch {
      error = 'Could not parse native screen capture result.';
    }
  }

  return { imageBase64, visibleText, error };
}

export type VolumeControlAction = 'up' | 'down' | 'set' | 'mute' | 'unmute' | 'max' | 'status';
export type VolumeStreamName = 'media' | 'ring' | 'alarm' | 'call' | 'notification';

export interface NativeVolumeResult {
  success: boolean;
  verified?: boolean;
  action?: string;
  stream?: VolumeStreamName;
  streamLabel?: string;
  volumePercent?: number;
  streamIndex?: number;
  streamMin?: number;
  streamMax?: number;
  isMuted?: boolean;
  message: string;
}

export function buildNativeVolumePayload(
  action: VolumeControlAction,
  options?: { percent?: number; stream?: VolumeStreamName }
): string {
  const hasPercent = typeof options?.percent === 'number' && Number.isFinite(options.percent);
  const clampedPercent = hasPercent
    ? Math.max(0, Math.min(100, Math.round(options!.percent!)))
    : undefined;
  const stream = options?.stream;

  if (action === 'set' || clampedPercent !== undefined || (stream && stream !== 'media')) {
    return JSON.stringify({
      action,
      ...(clampedPercent !== undefined ? { percent: clampedPercent } : {}),
      ...(stream ? { stream } : {}),
    });
  }
  return action;
}

export function adjustNativeVolume(
  action: VolumeControlAction,
  options?: { percent?: number; stream?: VolumeStreamName }
): NativeVolumeResult {
  const bridge = getNativeAndroidBridge();
  if (bridge?.adjustVolumeJson) {
    try {
      const payload = buildNativeVolumePayload(action, options);
      const parsed = JSON.parse(bridge.adjustVolumeJson(payload));
      return {
        success: Boolean(parsed?.success),
        verified: typeof parsed?.verified === 'boolean' ? parsed.verified : Boolean(parsed?.success),
        action: typeof parsed?.action === 'string' ? parsed.action : action,
        stream: typeof parsed?.stream === 'string' ? (parsed.stream as VolumeStreamName) : options?.stream || 'media',
        streamLabel: typeof parsed?.streamLabel === 'string' ? parsed.streamLabel : undefined,
        volumePercent: typeof parsed?.volumePercent === 'number' ? parsed.volumePercent : undefined,
        streamIndex: typeof parsed?.streamIndex === 'number' ? parsed.streamIndex : undefined,
        streamMin: typeof parsed?.streamMin === 'number' ? parsed.streamMin : undefined,
        streamMax: typeof parsed?.streamMax === 'number' ? parsed.streamMax : undefined,
        isMuted: typeof parsed?.isMuted === 'boolean' ? parsed.isMuted : undefined,
        message: typeof parsed?.message === 'string' ? parsed.message : 'Volume updated.',
      };
    } catch {
      return { success: false, verified: false, message: 'Failed to parse native volume response.' };
    }
  }
  return {
    success: false,
    verified: false,
    message: 'Hardware volume control is available inside the native Android APK.',
  };
}

export function openNativeCamera(): boolean {
  const bridge = getNativeAndroidBridge();
  if (bridge?.openCamera) {
    try {
      return Boolean(bridge.openCamera());
    } catch {
      return false;
    }
  }
  return false;
}

export function performNativeAccessibilityCommand(command: string): boolean {
  const bridge = getNativeAndroidBridge();
  if (bridge?.performAccessibilityAction) {
    try {
      return Boolean(bridge.performAccessibilityAction(command));
    } catch {
      return false;
    }
  }
  return false;
}

export function performNativeAccessibilityDetailed(command: string): ToolExecutionReport | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.performAccessibilityActionDetailedJson) return null;
  try {
    return JSON.parse(bridge.performAccessibilityActionDetailedJson(command)) as ToolExecutionReport;
  } catch {
    return null;
  }
}

// --- Wake Word, Background Service & Unified Voice Lifecycle Helpers ---

export interface WakeWordBridgeResponse {
  success: boolean;
  status: string;
  message: string;
  wakePhrase?: string;
  snapshot?: WakeWordStatusSnapshot;
}

export function getNativeWakeWordStatus(): WakeWordStatusSnapshot | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getWakeWordStatusJson) return null;
  try {
    return JSON.parse(bridge.getWakeWordStatusJson()) as WakeWordStatusSnapshot;
  } catch {
    return null;
  }
}

export function startNativeBackgroundWakeWord(): WakeWordBridgeResponse {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.startBackgroundWakeWordJson) {
    return {
      success: false,
      status: 'native_bridge_unavailable',
      message: '24-hour background microphone wake-word service is available inside the installed Android APK.',
    };
  }
  try {
    return JSON.parse(bridge.startBackgroundWakeWordJson()) as WakeWordBridgeResponse;
  } catch {
    return {
      success: false,
      status: 'parse_error',
      message: 'Failed to parse native wake-word start response.',
    };
  }
}

export function stopNativeBackgroundWakeWord(): WakeWordBridgeResponse {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.stopBackgroundWakeWordJson) {
    return {
      success: false,
      status: 'native_bridge_unavailable',
      message: 'Background wake-word service is not running in browser preview.',
    };
  }
  try {
    return JSON.parse(bridge.stopBackgroundWakeWordJson()) as WakeWordBridgeResponse;
  } catch {
    return {
      success: false,
      status: 'parse_error',
      message: 'Failed to parse native wake-word stop response.',
    };
  }
}

const LOCAL_WAKE_PHRASE_KEY = 'zoni_wake_phrase';

export function loadLocalWakePreferences(): {
  wakePhrase: string;
} {
  if (typeof window === 'undefined') {
    return {
      wakePhrase: DEFAULT_WAKE_WORD_CONFIG.wakePhrase,
    };
  }
  try {
    const savedPhrase =
      window.localStorage.getItem(LOCAL_WAKE_PHRASE_KEY)?.trim().slice(0, 32) ||
      DEFAULT_WAKE_WORD_CONFIG.wakePhrase;
    return { wakePhrase: savedPhrase };
  } catch {
    return {
      wakePhrase: DEFAULT_WAKE_WORD_CONFIG.wakePhrase,
    };
  }
}

function saveLocalWakePreferences(params: { wakePhrase?: string }): void {
  if (typeof window === 'undefined') return;
  try {
    if (params.wakePhrase !== undefined) {
      window.localStorage.setItem(LOCAL_WAKE_PHRASE_KEY, params.wakePhrase);
    }
  } catch {
    // ignore storage quota failures
  }
}

export function setNativeWakePhrase(phrase: string): WakeWordBridgeResponse {
  const clean = phrase.trim().slice(0, 32) || DEFAULT_WAKE_WORD_CONFIG.wakePhrase;
  saveLocalWakePreferences({ wakePhrase: clean });
  const bridge = getNativeAndroidBridge();
  if (!bridge?.setWakePhrase) {
    return {
      success: true,
      status: 'saved_locally',
      wakePhrase: clean,
      message: `Wake phrase saved as "${clean}" (active inside Android APK).`,
    };
  }
  try {
    return JSON.parse(bridge.setWakePhrase(clean)) as WakeWordBridgeResponse;
  } catch {
    return {
      success: false,
      status: 'parse_error',
      message: 'Failed to update wake phrase on Android bridge.',
    };
  }
}

export function setNativeWakeConfig(config: {
  wakePhrase?: string;
}): WakeWordBridgeResponse {
  const cleanPhrase = config.wakePhrase?.trim().slice(0, 32) || undefined;
  saveLocalWakePreferences({ wakePhrase: cleanPhrase });
  const bridge = getNativeAndroidBridge();
  if (!bridge?.setWakeConfigJson) {
    return {
      success: true,
      status: 'saved_locally',
      wakePhrase: cleanPhrase,
      message: 'Wake configuration saved locally.',
    };
  }
  try {
    return JSON.parse(
      bridge.setWakeConfigJson(
        JSON.stringify({
          ...(cleanPhrase ? { wakePhrase: cleanPhrase } : {}),
        })
      )
    ) as WakeWordBridgeResponse;
  } catch {
    return {
      success: false,
      status: 'parse_error',
      message: 'Failed to update wake configuration on Android bridge.',
    };
  }
}

export function notifyNativeVoiceSessionState(state: VoiceLifecycleState): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.notifyVoiceSessionState) return false;
  try {
    return Boolean(bridge.notifyVoiceSessionState(state));
  } catch {
    return false;
  }
}

export function pauseNativeWakeWordForVoice(): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.pauseWakeWordForVoiceSession) return false;
  try {
    return Boolean(bridge.pauseWakeWordForVoiceSession());
  } catch {
    return false;
  }
}

export function resumeNativeWakeWordAfterVoice(): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.resumeWakeWordAfterVoiceSession) return false;
  try {
    return Boolean(bridge.resumeWakeWordAfterVoiceSession());
  } catch {
    return false;
  }
}

export function syncAssistantSettingsToNative(settings: {
  affectionName?: string;
  languageCode?: string;
  modeId?: string;
  voiceId?: string;
  voiceMuted?: boolean;
  strictAnswerMode?: boolean;
  halfDuplexEnabled?: boolean;
  responseSpeed?: 'fast' | 'balanced' | 'careful';
  echoSettleMs?: number;
}): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.syncAssistantSettingsJson) return false;
  try {
    return Boolean(bridge.syncAssistantSettingsJson(JSON.stringify(settings)));
  } catch {
    return false;
  }
}

// --- Incoming & Active Phone Call Control Helpers ---

export function getNativeIncomingCallStatus(): IncomingCallStatusSnapshot | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getIncomingCallStatusJson) return null;
  try {
    return JSON.parse(bridge.getIncomingCallStatusJson()) as IncomingCallStatusSnapshot;
  } catch {
    return null;
  }
}

export function answerNativeIncomingCall(): CallControlActionResult {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.answerIncomingCallJson) {
    return {
      success: false,
      verified: false,
      action: 'answer',
      resultingCallState: 'IDLE',
      status: 'native_bridge_unavailable',
      message: 'Incoming call control requires the installed Android APK with Telecom permissions.',
    };
  }
  try {
    return JSON.parse(bridge.answerIncomingCallJson()) as CallControlActionResult;
  } catch {
    return {
      success: false,
      verified: false,
      action: 'answer',
      resultingCallState: 'IDLE',
      status: 'parse_error',
      message: 'Could not parse Android answer-call result.',
    };
  }
}

export function rejectNativeIncomingCall(): CallControlActionResult {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.rejectIncomingCallJson) {
    return {
      success: false,
      verified: false,
      action: 'reject',
      resultingCallState: 'IDLE',
      status: 'native_bridge_unavailable',
      message: 'Incoming call rejection requires the installed Android APK with Telecom permissions.',
    };
  }
  try {
    return JSON.parse(bridge.rejectIncomingCallJson()) as CallControlActionResult;
  } catch {
    return {
      success: false,
      verified: false,
      action: 'reject',
      resultingCallState: 'IDLE',
      status: 'parse_error',
      message: 'Could not parse Android reject-call result.',
    };
  }
}

export function endNativeActiveCall(): CallControlActionResult {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.endActiveCallJson) {
    return {
      success: false,
      verified: false,
      action: 'end',
      resultingCallState: 'IDLE',
      status: 'native_bridge_unavailable',
      message: 'Ending an active phone call requires the installed Android APK with Telecom permissions.',
    };
  }
  try {
    return JSON.parse(bridge.endActiveCallJson()) as CallControlActionResult;
  } catch {
    return {
      success: false,
      verified: false,
      action: 'end',
      resultingCallState: 'IDLE',
      status: 'parse_error',
      message: 'Could not parse Android end-call result.',
    };
  }
}

export function requestNativeCallControlRole(): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.requestCallControlRole) return false;
  try {
    return Boolean(bridge.requestCallControlRole());
  } catch {
    return false;
  }
}

// --- Pure Gemini BYOK Keystore Bridge Helpers ---

export interface NativeGeminiApiKeyStatus {
  configured: boolean;
  maskedPreview: string;
  keystoreBacked: boolean;
  storageKind?: string;
}

export function getNativeGeminiApiKeyStatus(): NativeGeminiApiKeyStatus | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getGeminiApiKeyStatusJson) return null;
  try {
    const parsed = JSON.parse(bridge.getGeminiApiKeyStatusJson());
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      configured: Boolean(parsed.configured),
      maskedPreview: typeof parsed.maskedPreview === 'string' ? parsed.maskedPreview : '',
      keystoreBacked: parsed.keystoreBacked !== false,
      storageKind: typeof parsed.storageKind === 'string' ? parsed.storageKind : undefined,
    };
  } catch {
    return null;
  }
}

export function saveNativeGeminiApiKey(apiKey: string): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.saveGeminiApiKey) return false;
  try {
    return Boolean(bridge.saveGeminiApiKey(apiKey));
  } catch {
    return false;
  }
}

export function deleteNativeGeminiApiKey(): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.deleteGeminiApiKey) return false;
  try {
    return Boolean(bridge.deleteGeminiApiKey());
  } catch {
    return false;
  }
}

/**
 * Retrieves the user's Gemini API key from Android Keystore strictly for
 * authorized direct Google Gemini API requests. Never log or display this value.
 */
export function getNativeGeminiApiKeyForRequest(): string {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getGeminiApiKeyForRequest) return '';
  try {
    return String(bridge.getGeminiApiKeyForRequest() || '').trim();
  } catch {
    return '';
  }
}

export function getNativeBackendApiTokenStatus(): NativeGeminiApiKeyStatus | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getBackendApiTokenStatusJson) return null;
  try {
    const parsed = JSON.parse(bridge.getBackendApiTokenStatusJson());
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      configured: Boolean(parsed.configured),
      maskedPreview: typeof parsed.maskedPreview === 'string' ? parsed.maskedPreview : '',
      keystoreBacked: parsed.keystoreBacked !== false,
      storageKind: typeof parsed.storageKind === 'string' ? parsed.storageKind : undefined,
    };
  } catch {
    return null;
  }
}

export function saveNativeBackendApiToken(token: string): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.saveBackendApiToken) return false;
  try {
    return Boolean(bridge.saveBackendApiToken(token));
  } catch {
    return false;
  }
}

export function deleteNativeBackendApiToken(): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.deleteBackendApiToken) return false;
  try {
    return Boolean(bridge.deleteBackendApiToken());
  } catch {
    return false;
  }
}

export function getNativeBackendApiTokenForRequest(): string {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getBackendApiTokenForRequest) return '';
  try {
    return String(bridge.getBackendApiTokenForRequest() || '').trim();
  } catch {
    return '';
  }
}

// --- Native Room Local Conversation & Long-Term Memory Bridge Helpers ---

export interface NativeNetworkQualitySnapshot {
  quality: 'offline' | 'weak' | 'strong';
  online: boolean;
  weak: boolean;
}

export interface NativeConversationRecordDto {
  id: string;
  conversationId?: string;
  role: 'user' | 'assistant';
  text: string;
  language: string;
  createdAtMs: number;
  inputType?: 'voice' | 'text';
  commandName?: string;
  executionStatus?: string;
  dateBucket?: string;
}

export interface NativeWriteVerificationDto {
  success: boolean;
  verified: boolean;
  messageId: string;
  conversationId: string;
  errorCode: string;
  errorMessage: string;
  queuedForRecovery: boolean;
}

export interface NativeConversationDateBucketDto {
  dateBucket: string;
  messageCount: number;
  firstTimestampMs: number;
  lastTimestampMs: number;
}

export interface NativeDatabaseHealthDto {
  healthy: boolean;
  integrityStatus: string;
  lowStorage: boolean;
  availableBytes: number;
  pendingRecoveryCount: number;
  totalConversations: number;
  totalMemories: number;
  encryptedAtRest: boolean;
  lastWriteError: string;
}

export interface NativeBackupExportDto {
  success: boolean;
  encryptedArchiveJson: string;
  messageCount: number;
  memoryCount: number;
  error: string;
}

export interface NativeBackupRestoreDto {
  success: boolean;
  restoredMessages: number;
  restoredMemories: number;
  skippedSensitive: number;
  error: string;
}

export function saveLocalConversationMessageViaNativeBridge(
  role: 'user' | 'assistant',
  text: string,
  language: string = 'bn-BD'
): boolean | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.saveLocalConversationMessage) return null;
  try {
    return Boolean(bridge.saveLocalConversationMessage(role, text, language));
  } catch {
    return null;
  }
}

export function saveLocalConversationRecordViaNativeBridge(record: {
  id?: string;
  conversationId?: string;
  role: 'user' | 'assistant';
  text: string;
  language?: string;
  createdAtMs?: number;
  inputType?: 'voice' | 'text';
  commandName?: string;
  executionStatus?: string;
}): NativeWriteVerificationDto | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.saveLocalConversationRecordJson) return null;
  try {
    const parsed = JSON.parse(bridge.saveLocalConversationRecordJson(JSON.stringify(record)));
    return {
      success: Boolean(parsed?.success),
      verified: Boolean(parsed?.verified),
      messageId: String(parsed?.messageId || record.id || ''),
      conversationId: String(parsed?.conversationId || record.conversationId || 'default'),
      errorCode: String(parsed?.errorCode || ''),
      errorMessage: String(parsed?.errorMessage || ''),
      queuedForRecovery: Boolean(parsed?.queuedForRecovery),
    };
  } catch {
    return null;
  }
}

export function getLocalConversationHistoryViaNativeBridge(
  limit: number = 60,
  offset: number = 0
): NativeConversationRecordDto[] | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getLocalConversationHistoryJson) return null;
  try {
    const parsed = JSON.parse(bridge.getLocalConversationHistoryJson(limit, offset));
    return Array.isArray(parsed?.messages) ? (parsed.messages as NativeConversationRecordDto[]) : [];
  } catch {
    return null;
  }
}

export function searchLocalConversationsViaNativeBridge(params: {
  query?: string;
  dateBucket?: string;
  startMs?: number;
  endMs?: number;
  inputType?: '' | 'voice' | 'text';
  limit?: number;
  offset?: number;
}): {
  success: boolean;
  count: number;
  hasMore: boolean;
  dateRangeLabel: string;
  messages: NativeConversationRecordDto[];
  error?: string;
} | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.searchLocalConversationsJson) return null;
  try {
    const parsed = JSON.parse(bridge.searchLocalConversationsJson(JSON.stringify(params)));
    return {
      success: Boolean(parsed?.success),
      count: Number(parsed?.count || 0),
      hasMore: Boolean(parsed?.hasMore),
      dateRangeLabel: String(parsed?.dateRangeLabel || ''),
      messages: Array.isArray(parsed?.messages)
        ? (parsed.messages as NativeConversationRecordDto[])
        : [],
      error: typeof parsed?.error === 'string' ? parsed.error : undefined,
    };
  } catch {
    return null;
  }
}

export function getLocalConversationDatesViaNativeBridge(
  limit: number = 90,
  offset: number = 0
): NativeConversationDateBucketDto[] | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getLocalConversationDatesJson) return null;
  try {
    const parsed = JSON.parse(bridge.getLocalConversationDatesJson(limit, offset));
    return Array.isArray(parsed?.dates) ? (parsed.dates as NativeConversationDateBucketDto[]) : [];
  } catch {
    return null;
  }
}

export function exportEncryptedBackupViaNativeBridge(
  passphrase: string
): NativeBackupExportDto | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.exportEncryptedBackupJson) return null;
  try {
    const parsed = JSON.parse(bridge.exportEncryptedBackupJson(passphrase));
    return {
      success: Boolean(parsed?.success),
      encryptedArchiveJson: String(parsed?.encryptedArchiveJson || ''),
      messageCount: Number(parsed?.messageCount || 0),
      memoryCount: Number(parsed?.memoryCount || 0),
      error: String(parsed?.error || ''),
    };
  } catch {
    return null;
  }
}

export function restoreEncryptedBackupViaNativeBridge(
  encryptedArchiveJson: string,
  passphrase: string,
  replaceExisting: boolean = false
): NativeBackupRestoreDto | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.restoreEncryptedBackupJson) return null;
  try {
    const parsed = JSON.parse(
      bridge.restoreEncryptedBackupJson(encryptedArchiveJson, passphrase, replaceExisting)
    );
    return {
      success: Boolean(parsed?.success),
      restoredMessages: Number(parsed?.restoredMessages || 0),
      restoredMemories: Number(parsed?.restoredMemories || 0),
      skippedSensitive: Number(parsed?.skippedSensitive || 0),
      error: String(parsed?.error || ''),
    };
  } catch {
    return null;
  }
}

export function getDatabaseHealthViaNativeBridge(): NativeDatabaseHealthDto | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getDatabaseHealthJson) return null;
  try {
    const parsed = JSON.parse(bridge.getDatabaseHealthJson());
    return {
      healthy: Boolean(parsed?.healthy),
      integrityStatus: String(parsed?.integrityStatus || 'unknown'),
      lowStorage: Boolean(parsed?.lowStorage),
      availableBytes: Number(parsed?.availableBytes ?? -1),
      pendingRecoveryCount: Number(parsed?.pendingRecoveryCount || 0),
      totalConversations: Number(parsed?.totalConversations || 0),
      totalMemories: Number(parsed?.totalMemories || 0),
      encryptedAtRest: Boolean(parsed?.encryptedAtRest),
      lastWriteError: String(parsed?.lastWriteError || ''),
    };
  } catch {
    return null;
  }
}

export function recoverPendingWritesViaNativeBridge(): number | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.recoverPendingWritesJson) return null;
  try {
    const parsed = JSON.parse(bridge.recoverPendingWritesJson());
    return Number(parsed?.recoveredCount || 0);
  } catch {
    return null;
  }
}

export function getLocalMemorySummaryViaNativeBridge(): {
  conversationCount: number;
  memoryCount: number;
  encryptedAtRest: boolean;
} | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getLocalMemorySummaryJson) return null;
  try {
    const parsed = JSON.parse(bridge.getLocalMemorySummaryJson());
    return {
      conversationCount: Number(parsed?.conversationCount || 0),
      memoryCount: Number(parsed?.memoryCount || 0),
      encryptedAtRest: Boolean(parsed?.encryptedAtRest),
    };
  } catch {
    return null;
  }
}

export function recallLocalMemoryViaNativeBridge(
  query: string,
  language: string = 'bn-BD'
): {
  isMemoryQuery: boolean;
  handledOffline: boolean;
  foundEvidence?: boolean;
  replyText: string;
} | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.recallLocalMemoryJson) return null;
  try {
    const parsed = JSON.parse(bridge.recallLocalMemoryJson(query, language));
    return {
      isMemoryQuery: Boolean(parsed?.isMemoryQuery),
      handledOffline: Boolean(parsed?.handledOffline),
      foundEvidence:
        typeof parsed?.foundEvidence === 'boolean' ? parsed.foundEvidence : undefined,
      replyText: String(parsed?.replyText || ''),
    };
  } catch {
    return null;
  }
}

export function buildCompactMemoryContextViaNativeBridge(query: string): string | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.buildCompactMemoryContext) return null;
  try {
    return String(bridge.buildCompactMemoryContext(query) || '');
  } catch {
    return null;
  }
}

export function clearLocalConversationHistoryViaNativeBridge(): boolean | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.clearLocalConversationHistory) return null;
  try {
    return Boolean(bridge.clearLocalConversationHistory());
  } catch {
    return null;
  }
}

export function clearLocalLongTermMemoryViaNativeBridge(): boolean | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.clearLocalLongTermMemory) return null;
  try {
    return Boolean(bridge.clearLocalLongTermMemory());
  } catch {
    return null;
  }
}

export function getNativeNetworkQuality(): NativeNetworkQualitySnapshot | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getNetworkQualityJson) return null;
  try {
    const parsed = JSON.parse(bridge.getNetworkQualityJson());
    const q = parsed?.quality === 'offline' || parsed?.quality === 'weak' ? parsed.quality : 'strong';
    return {
      quality: q,
      online: q !== 'offline',
      weak: q === 'weak',
    };
  } catch {
    return null;
  }
}

export interface NativeSpeakerVerificationStatus {
  enabled: boolean;
  strictMode: boolean;
  acceptThreshold: number;
  uncertainThreshold: number;
  enrolled: boolean;
  sampleCount: number;
  enrolledAtMs: number;
  encryptedLocalOnly: boolean;
}

export function getNativeSpeakerVerificationStatus(): NativeSpeakerVerificationStatus | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getSpeakerVerificationStatusJson) return null;
  try {
    const parsed = JSON.parse(bridge.getSpeakerVerificationStatusJson());
    return {
      enabled: Boolean(parsed?.enabled),
      strictMode: Boolean(parsed?.strictMode),
      acceptThreshold: Number(parsed?.acceptThreshold ?? 0.78),
      uncertainThreshold: Number(parsed?.uncertainThreshold ?? 0.56),
      enrolled: Boolean(parsed?.enrolled),
      sampleCount: Number(parsed?.sampleCount ?? 0),
      enrolledAtMs: Number(parsed?.enrolledAtMs ?? 0),
      encryptedLocalOnly: Boolean(parsed?.encryptedLocalOnly),
    };
  } catch {
    return null;
  }
}

export function saveNativeSpeakerVoiceprint(voiceprintJson: string): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.saveSpeakerVoiceprintJson) return false;
  try {
    return Boolean(bridge.saveSpeakerVoiceprintJson(voiceprintJson));
  } catch {
    return false;
  }
}

export function setNativeSpeakerVerificationConfig(config: {
  enabled: boolean;
  strictMode?: boolean;
  acceptThreshold?: number;
  uncertainThreshold?: number;
}): NativeSpeakerVerificationStatus | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.setSpeakerVerificationConfigJson) return null;
  try {
    const raw = bridge.setSpeakerVerificationConfigJson(JSON.stringify(config));
    const parsed = JSON.parse(raw);
    return {
      enabled: Boolean(parsed?.enabled),
      strictMode: Boolean(parsed?.strictMode),
      acceptThreshold: Number(parsed?.acceptThreshold ?? 0.78),
      uncertainThreshold: Number(parsed?.uncertainThreshold ?? 0.56),
      enrolled: Boolean(parsed?.enrolled),
      sampleCount: Number(parsed?.sampleCount ?? 0),
      enrolledAtMs: Number(parsed?.enrolledAtMs ?? 0),
      encryptedLocalOnly: Boolean(parsed?.encryptedLocalOnly),
    };
  } catch {
    return null;
  }
}

export function clearNativeSpeakerVoiceprint(): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.clearSpeakerVoiceprint) return false;
  try {
    return Boolean(bridge.clearSpeakerVoiceprint());
  } catch {
    return false;
  }
}

export interface NativeScreenshotActionResult {
  success: boolean;
  savedPath?: string;
  message?: string;
  error?: string;
}

export function saveNativeScreenshotToGallery(base64Jpeg: string): NativeScreenshotActionResult {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.saveScreenshotToGalleryJson) {
    return {
      success: false,
      error: 'Native Gallery save requires the Android APK.',
    };
  }
  try {
    const parsed = JSON.parse(bridge.saveScreenshotToGalleryJson(base64Jpeg));
    return {
      success: Boolean(parsed?.success),
      savedPath: typeof parsed?.savedPath === 'string' ? parsed.savedPath : undefined,
      message: typeof parsed?.message === 'string' ? parsed.message : undefined,
      error: typeof parsed?.error === 'string' ? parsed.error : undefined,
    };
  } catch {
    return { success: false, error: 'Failed to parse gallery save response.' };
  }
}

export function shareNativeScreenshot(base64Jpeg: string): NativeScreenshotActionResult {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.shareScreenshotJson) {
    return {
      success: false,
      error: 'Native Android Share Sheet requires the Android APK.',
    };
  }
  try {
    const parsed = JSON.parse(bridge.shareScreenshotJson(base64Jpeg));
    return {
      success: Boolean(parsed?.success),
      savedPath: typeof parsed?.savedPath === 'string' ? parsed.savedPath : undefined,
      message: typeof parsed?.message === 'string' ? parsed.message : undefined,
      error: typeof parsed?.error === 'string' ? parsed.error : undefined,
    };
  } catch {
    return { success: false, error: 'Failed to parse Android share response.' };
  }
}

export function getNativeStrictAnswerMode(): boolean | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getStrictAnswerMode) return null;
  try {
    return Boolean(bridge.getStrictAnswerMode());
  } catch {
    return null;
  }
}

export function setNativeStrictAnswerMode(enabled: boolean): boolean {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.setStrictAnswerMode) return false;
  try {
    return Boolean(bridge.setStrictAnswerMode(enabled));
  } catch {
    return false;
  }
}

export type NativeVolumeGestureType =
  | 'double_volume_up'
  | 'volume_up_down_chord'
  | 'long_press_volume_down';

export interface NativeVolumeButtonGestureConfig {
  enabled: boolean;
  gestureType: NativeVolumeGestureType;
  accessibilityConnected: boolean;
  foregroundServiceRunning: boolean;
  backgroundCommandModeActive: boolean;
}

export function getNativeVolumeButtonGestureConfig(): NativeVolumeButtonGestureConfig | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.getVolumeButtonGestureConfigJson) return null;
  try {
    const parsed = JSON.parse(bridge.getVolumeButtonGestureConfigJson());
    const rawType = String(parsed?.gestureType || 'double_volume_up');
    const gestureType: NativeVolumeGestureType =
      rawType === 'volume_up_down_chord' || rawType === 'long_press_volume_down'
        ? rawType
        : 'double_volume_up';
    return {
      enabled: Boolean(parsed?.enabled),
      gestureType,
      accessibilityConnected: Boolean(parsed?.accessibilityConnected),
      foregroundServiceRunning: Boolean(parsed?.foregroundServiceRunning),
      backgroundCommandModeActive: Boolean(parsed?.backgroundCommandModeActive),
    };
  } catch {
    return null;
  }
}

export function setNativeVolumeButtonGestureConfig(config: {
  enabled?: boolean;
  gestureType?: NativeVolumeGestureType;
}): NativeVolumeButtonGestureConfig | null {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.setVolumeButtonGestureConfigJson) return null;
  try {
    const raw = bridge.setVolumeButtonGestureConfigJson(JSON.stringify(config));
    const parsed = JSON.parse(raw);
    const rawType = String(parsed?.gestureType || config.gestureType || 'double_volume_up');
    const gestureType: NativeVolumeGestureType =
      rawType === 'volume_up_down_chord' || rawType === 'long_press_volume_down'
        ? rawType
        : 'double_volume_up';
    return {
      enabled: Boolean(parsed?.enabled),
      gestureType,
      accessibilityConnected: Boolean(parsed?.accessibilityConnected),
      foregroundServiceRunning: Boolean(parsed?.foregroundServiceRunning),
      backgroundCommandModeActive: Boolean(parsed?.backgroundCommandModeActive),
    };
  } catch {
    return null;
  }
}

export function activateNativeBackgroundCommandMode(source: string = 'volume_button'): WakeWordBridgeResponse {
  const bridge = getNativeAndroidBridge();
  if (!bridge?.activateBackgroundCommandModeJson) {
    return {
      success: false,
      status: 'native_bridge_unavailable',
      message: 'Silent background command mode requires the installed Android APK.',
    };
  }
  try {
    return JSON.parse(bridge.activateBackgroundCommandModeJson(source)) as WakeWordBridgeResponse;
  } catch {
    return {
      success: false,
      status: 'parse_error',
      message: 'Failed to parse background command mode response.',
    };
  }
}




