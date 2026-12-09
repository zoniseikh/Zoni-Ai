import { useState, useEffect, useRef, useCallback } from 'react';
import { AssistantState, CompanionMode, ChatMessage, SystemVitals, SupportedLanguage } from './types';
import { ArcReactor } from './components/ArcReactor';
import { HudHeader } from './components/HudHeader';
import { ControlDock } from './components/ControlDock';
import { ChatTranscriptDrawer } from './components/ChatTranscriptDrawer';
import { ApkExportModal } from './components/ApkExportModal';
import { PermissionsSetupModal } from './components/PermissionsSetupModal';
import { ZoniSettingsModal, BackendHealthSnapshot } from './components/ZoniSettingsModal';
import { SimCallingModal } from './components/SimCallingModal';
import { ScreenshotModal } from './components/ScreenshotModal';
import { WeatherModal } from './components/WeatherModal';
import { ActionConfirmationCard, PendingActionDraftState } from './components/ActionConfirmationCard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AlertTriangle, PhoneIncoming, PhoneOff, RefreshCw, Settings2, X } from 'lucide-react';
import { OfflineIndicator } from './components/PWAInstallButton';
import {
  formatWeatherVoiceReply,
  parseWeatherVoiceQuery,
  type LiveWeatherReport,
} from './utils/weatherService';
import {
  FastEndOfSpeechDetector,
  LiveAudioPlayer,
  NearFieldSpeechGate,
  SpeechHighPassFilter,
  pcm16ToBase64,
  playProceduralSfx,
  registerProceduralSfxSpeechGate,
  getAudioContext,
  resampleFloat32Pcm,
  stopAllBrowserSpeech,
} from './utils/audio';
import {
  AssistantSpeechGate,
  AudioStreamEndGuard,
  DEFAULT_ECHO_SETTLE_MS,
  DEFAULT_PREFIX_PADDING_MS,
  clampEchoSettleMs,
  estimatePcm16Base64DurationMs,
  getSilenceDurationForResponseSpeed,
  normalizeResponseSpeedPreset,
  type AssistantSpeechGateDiagnostics,
  type ResponseSpeedPreset,
} from './utils/assistantSpeechGate';
import { audioDiagnostics } from './utils/audioDiagnostics';
import { VoiceLatencyTracker, type VoiceLatencySummary } from './utils/voiceLatency';
import {
  detectAssistantIntent,
  detectLanguageSwitchCommand,
  executeAssistantActionDirectly,
  sendSystemNotification,
  toggleFlashlight,
  isFlashlightOnCommand,
  isFlashlightOffCommand,
} from './utils/mobileAssistant';
import {
  detectDateTimeQuery,
  formatBengaliSpokenTime,
  formatBengaliDate,
  formatBengaliWeekday,
} from './utils/bengaliDateTime';
import {
  checkAllPermissions,
  listenToPermissionChanges,
  ChromePermissionsReport,
  requestMicrophoneAccess,
} from './utils/permissionManager';
import {
  buildBackendAuthHeaders,
  buildServerApiUrl,
  buildServerLiveWsUrl,
  cleanupLegacyBackendStorage,
  fetchServerStatus,
  getGeminiApiKeyForRequest,
  getGeminiApiKeyStatus,
  getGeminiConfigError,
  sanitizeErrorText,
  sanitizeGeminiSecret,
} from './utils/apiConfig';
import {
  DIRECT_CHAT_MODEL_CANDIDATES,
  DIRECT_LIVE_MODEL_CANDIDATES,
  analyzeScreenDirectGemini,
  buildDirectLiveAudioMessage,
  buildDirectLiveAudioStreamEndMessage,
  buildDirectLiveClientTextMessage,
  buildDirectLiveSetupMessage,
  buildDirectLiveToolResponseMessage,
  buildDirectLiveWebSocketUrl,
  buildZoniSystemInstruction,
  decodeDirectLiveFrame,
  parseDirectLiveServerMessage,
  sendDirectGeminiChat,
  sendDirectGeminiToolFeedback,
  shouldDropLiveAudioForBackpressure,
  streamDirectGeminiChat,
  synthesizeDirectGeminiTts,
  verifyDirectGeminiApiKey,
} from './utils/geminiDirectClient';
import { StreamingTtsQueue } from './utils/streamingTts';
import {
  LocalCommandDeduplicator,
  buildEnhancedLocalTaskPlan,
  formatImmediateLocalFeedback,
  requiresExplicitConsequentialAuthorization,
  routeVoiceCommandLocalFirst,
} from './utils/localCommandRouter';
import { parseSmartSocketVoiceCommand } from './utils/smartSocketIoT';
import {
  clearAllLocalConversationHistory,
  clearAllLocalLongTermMemory,
  getCompactLocalMemoryContext,
  hydrateWebPermanentArchiveCache,
  loadLocalConversationHistory,
  persistVerifiedConversationRecord,
  tryOfflineLocalMemoryRecall,
} from './utils/localMemory';
import { deduplicateContactCandidates } from './utils/simCalling';
import {
  getNativeAndroidBridge,
  detectAndroidRuntimeMode,
  getNativePermissionsSnapshot,
  getNativeRuntimeDiagnostics,
  formatInstalledAppDiscoveryLabel,
  executeTypedActionViaNativeBridge,
  cancelPendingActionViaNativeBridge,
  listInstalledAppsViaNativeBridge,
  executeVerifiedWorkflowViaNativeBridge,
  requestDefaultDigitalAssistantViaNativeBridge,
  launchAppDetailedViaNativeBridge,
  captureNativeScreenSnapshot,
  getRecentNativeNotifications,
  adjustNativeVolume,
  openNativeCamera,
  performNativeAccessibilityDetailed,
  resolveAndroidPackageForQuery,
  buildAndroidIntentUrl,
  getNativeWakeWordStatus,
  startNativeBackgroundWakeWord,
  stopNativeBackgroundWakeWord,
  setNativeWakePhrase,
  loadLocalWakePreferences,
  notifyNativeVoiceSessionState,
  pauseNativeWakeWordForVoice,
  resumeNativeWakeWordAfterVoice,
  syncAssistantSettingsToNative,
  getNativeIncomingCallStatus,
  answerNativeIncomingCall,
  rejectNativeIncomingCall,
  endNativeActiveCall,
  requestNativeCallControlRole,
  getNativeStrictAnswerMode,
  setNativeStrictAnswerMode,
} from './utils/androidBridge';
import {
  DEFAULT_WAKE_WORD_CONFIG,
  deriveVoiceLifecycleState,
  isStopCommandModePhrase,
  stripWakePhraseFromCommand,
  type WakeWordStatusSnapshot,
  type IncomingCallStatusSnapshot,
  type VoiceLifecycleState,
} from './utils/voiceLifecycle';
import {
  buildVoiceSelectionNotice,
  loadSavedVoiceModulationPreference,
  persistVoiceModulationPreference,
  resolveVoiceModulationProfile,
} from './utils/voiceModulation';
import { TaskStep } from './utils/taskExecutionEngine';
import {
  ASSISTANT_TOOL_SPECS,
  validateGeminiToolCall,
  formatLocalizedActionOutcome,
  ToolExecutionReport,
  ValidatedActionRequest,
} from './utils/assistantActionRegistry';
import {
  decideIntentExecutionRoute,
  RecentActionDeduplicator,
  DeviceActionDiagnosticsState,
  sanitizeDiagnosticActionLabel,
  sanitizeDiagnosticMessage,
} from './utils/liveToolRelay';
import {
  WsConnectionStatus,
  CLIENT_WS_PING_INTERVAL_MS,
  CLIENT_WS_STALE_TIMEOUT_MS,
  HEALTHY_SESSION_RESET_MS,
  buildClientTextPayload,
  classifyLiveWsCloseCode,
  extractActionTagFromText,
  upsertAssistantTurnMessage,
  upsertUserSpeechTurnMessage,
  getReconnectDelayMs,
  shouldAutoReconnectLiveWs,
  shouldUseHttpChatFallback,
} from './utils/liveSessionProtocol';

const SUPPORTED_GENERIC_CHAT_APPS = new Set(['telegram', 'instagram', 'messenger']);

function mapTaskStepToAssistantTool(
  step: TaskStep,
  fallbackText: string
): { name: string; args: Record<string, unknown> } | null {
  switch (step.tool) {
    case 'sim_call':
      return {
        name: 'call_contact',
        args: {
          recipient: String(step.args.contactQuery || step.args.phoneNumber || step.args.target || ''),
        },
      };
    case 'whatsapp_prepare':
      return {
        name: 'prepare_whatsapp_message',
        args: {
          recipient: String(step.args.contactQuery || step.args.phoneNumber || ''),
          message: String(step.args.message || ''),
        },
      };
    case 'app_chat_prepare':
      return {
        name: 'prepare_app_chat_message',
        args: {
          app_name: String(step.args.appName || ''),
          recipient: String(step.args.contactQuery || step.args.recipient || ''),
          message: String(step.args.message || ''),
        },
      };
    case 'sms_compose':
      return {
        name: 'prepare_sms',
        args: {
          recipient: String(step.args.contactQuery || step.args.phoneNumber || ''),
          message: String(step.args.message || ''),
        },
      };
    case 'open_app':
      return {
        name: 'open_app',
        args: { app_name: String(step.args.appQuery || '') },
      };
    case 'app_search_workflow': {
      const targetApp = String(step.args.appQuery || 'YouTube').trim();
      const query = String(step.args.searchQuery || '').trim();
      if (targetApp.toLowerCase() === 'youtube' && query) {
        return { name: 'search_youtube', args: { query } };
      }
      return {
        name: 'open_app',
        args: {
          app_name: targetApp,
          search_query: query,
        },
      };
    }
    case 'list_installed_apps':
      return { name: 'list_installed_apps', args: {} };
    case 'open_settings':
      return {
        name: 'open_system_settings',
        args: { target: String(step.args.target || 'main') },
      };
    case 'screen_analyze':
      return {
        name: 'read_visible_screen',
        args: { question: String(step.args.question || fallbackText) },
      };
    case 'notification_read':
      return {
        name: 'read_notifications',
        args: { whatsapp_only: Boolean(step.args.whatsappOnly) },
      };
    case 'accessibility_action': {
      const cmd = String(step.args.command || '');
      if (cmd === 'scroll_down') return { name: 'scroll_screen', args: { direction: 'down' } };
      if (cmd === 'scroll_up') return { name: 'scroll_screen', args: { direction: 'up' } };
      if (cmd === 'back') return { name: 'go_back', args: {} };
      if (cmd === 'home') return { name: 'go_home', args: {} };
      if (cmd.startsWith('tap:')) {
        return { name: 'tap_visible_element', args: { element_text: cmd.slice(4).trim() } };
      }
      return null;
    }
    case 'camera_open':
      return { name: 'camera_open', args: {} };
    case 'volume_control':
      return {
        name: 'volume_control',
        args: {
          action: String(step.args.action || 'status'),
          ...(step.args.percent !== undefined ? { percent: Number(step.args.percent) } : {}),
          ...(step.args.stream ? { stream: String(step.args.stream) } : {}),
        },
      };
    case 'flashlight':
      return { name: 'flashlight_control', args: { enable: Boolean(step.args.enable) } };
    case 'battery_status':
      return { name: 'battery_status', args: {} };
    case 'contact_lookup':
      return { name: 'contact_search', args: { query: String(step.args.query || '') } };
    case 'reminder':
      return { name: 'create_reminder', args: { note: String(step.args.note || '') } };
    case 'web_search':
      return { name: 'search_web', args: { query: String(step.args.query || '') } };
    case 'cancel_current_task':
      return { name: 'cancel_current_task', args: {} };
    case 'click_youtube_video':
      return {
        name: 'click_youtube_video',
        args: {
          ...(step.args.index !== undefined ? { index: Number(step.args.index) } : {}),
          ...(step.args.target ? { target: String(step.args.target) } : {}),
          ...(step.args.query ? { query: String(step.args.query) } : {}),
        },
      };
    case 'click_youtube_search_result':
      return {
        name: 'click_youtube_search_result',
        args: {
          index: Number(step.args.index || 1),
          ...(step.args.query ? { query: String(step.args.query) } : {}),
        },
      };
    case 'click_visible_element':
      return {
        name: 'click_visible_element',
        args: {
          target: String(step.args.target || ''),
          ...(step.args.index !== undefined ? { index: Number(step.args.index) } : {}),
        },
      };
    case 'click_whatsapp_contact':
      return {
        name: 'click_whatsapp_contact',
        args: {
          ...(step.args.contactName ? { contact_name: String(step.args.contactName) } : {}),
          ...(step.args.index !== undefined ? { index: Number(step.args.index) } : {}),
          ...(step.args.searchIfMissing !== undefined
            ? { search_if_missing: Boolean(step.args.searchIfMissing) }
            : {}),
        },
      };
    case 'open_whatsapp_chat':
      return {
        name: 'open_whatsapp_chat',
        args: {
          ...(step.args.contactName ? { contact_name: String(step.args.contactName) } : {}),
          ...(step.args.index !== undefined ? { index: Number(step.args.index) } : {}),
        },
      };
    case 'type_whatsapp_message':
      return {
        name: 'type_whatsapp_message',
        args: {
          ...(step.args.recipient ? { recipient: String(step.args.recipient) } : {}),
          message: String(step.args.message || ''),
        },
      };
    case 'send_whatsapp_message':
      return {
        name: 'send_whatsapp_message',
        args: {
          ...(step.args.recipient ? { recipient: String(step.args.recipient) } : {}),
          message: String(step.args.message || ''),
        },
      };
    case 'verify_whatsapp_send':
      return {
        name: 'verify_whatsapp_send',
        args: {
          ...(step.args.recipient ? { recipient: String(step.args.recipient) } : {}),
          message: String(step.args.message || ''),
        },
      };
    case 'answer_incoming_call':
      return { name: 'answer_incoming_call', args: {} };
    case 'reject_incoming_call':
      return { name: 'reject_incoming_call', args: {} };
    case 'end_active_call':
      return { name: 'end_active_call', args: {} };
    case 'smart_socket_control':
      return {
        name: 'smart_socket_control',
        args: {
          action: String(step.args.action || 'on'),
          ...(step.args.target ? { target: String(step.args.target) } : {}),
          ...(step.args.room ? { room: String(step.args.room) } : {}),
          ...(step.args.all !== undefined ? { all: Boolean(step.args.all) } : {}),
        },
      };
    case 'smart_socket_status':
      return {
        name: 'smart_socket_status',
        args: {
          ...(step.args.target ? { target: String(step.args.target) } : {}),
          ...(step.args.room ? { room: String(step.args.room) } : {}),
          ...(step.args.all !== undefined ? { all: Boolean(step.args.all) } : {}),
        },
      };
    case 'smart_socket_discover':
      return { name: 'smart_socket_discover', args: {} };
    default:
      return null;
  }
}

export default function App() {
  const [assistantState, setAssistantState] = useState<AssistantState>('idle');
  const [isLiveActive, setIsLiveActive] = useState(false);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('disconnected');
  const [sessionResumed, setSessionResumed] = useState<boolean>(false);
  const [backendHealth, setBackendHealth] = useState<BackendHealthSnapshot | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [wakeWordStatus, setWakeWordStatus] = useState<WakeWordStatusSnapshot | null>(() =>
    getNativeWakeWordStatus()
  );
  const [savedWakePhrase, setSavedWakePhrase] = useState<string>(() => {
    const nativePhrase = getNativeWakeWordStatus()?.wakePhrase?.trim();
    return nativePhrase || loadLocalWakePreferences().wakePhrase;
  });
  const [incomingCallStatus, setIncomingCallStatus] = useState<IncomingCallStatusSnapshot | null>(
    () => getNativeIncomingCallStatus()
  );
  const [callControlNotice, setCallControlNotice] = useState<string | null>(null);
  const [lastRecognizedCommand, setLastRecognizedCommand] = useState<string>('');
  const [isDisconnectingLive, setIsDisconnectingLive] = useState(false);
  const liveStartInFlightRef = useRef(false);
  const handleSendMessageRef = useRef<((text: string) => void) | null>(null);

  // Initialize global selectedAffectionName from localStorage, defaulting to "Boss" on first launch
  const [selectedAffectionName, setSelectedAffectionName] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('zoni_selected_affection_name');
      if (saved && saved.trim()) {
        return saved.trim();
      }
    }
    return 'Boss';
  });

  // Initialize active language from localStorage, defaulting to Bengali (bn-BD) on first launch
  const [activeLanguage, setActiveLanguage] = useState<SupportedLanguage>(() => {
    if (typeof window !== 'undefined') {
      const savedLang = localStorage.getItem('zoni_active_language');
      if (savedLang === 'bn-BD' || savedLang === 'hi-IN' || savedLang === 'en-US') {
        return savedLang as SupportedLanguage;
      }
    }
    return 'bn-BD';
  });

  const [voiceAutoPlay, setVoiceAutoPlay] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const savedAuto = localStorage.getItem('zoni_voice_autoplay');
      if (savedAuto !== null) return savedAuto !== 'false';
    }
    return true;
  });

  const [voiceMuted, setVoiceMuted] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const savedMute = localStorage.getItem('zoni_voice_muted');
      if (savedMute !== null) return savedMute === 'true';
    }
    return false;
  });

  const [latestTranscript, setLatestTranscript] = useState<string>(() => {
    let initialName = 'Boss';
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('zoni_selected_affection_name');
      if (saved && saved.trim()) initialName = saved.trim();
    }
    return `নমস্কার ${initialName}! Zoni AI কোর পুরোপুরি সক্রিয় আছে। আমার সাথে মন খুলে কথা বলুন ❤️`;
  });

  const [isChatDrawerOpen, setIsChatDrawerOpen] = useState(false);
  const [isApkModalOpen, setIsApkModalOpen] = useState(false);
  const [isCallingModalOpen, setIsCallingModalOpen] = useState(false);
  const [isPermissionsModalOpen, setIsPermissionsModalOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [isScreenshotModalOpen, setIsScreenshotModalOpen] = useState(false);
  const [screenshotInitialBase64, setScreenshotInitialBase64] = useState<string | undefined>(undefined);
  const [screenshotInitialText, setScreenshotInitialText] = useState<string | undefined>(undefined);
  const [isWeatherModalOpen, setIsWeatherModalOpen] = useState(false);
  const [latestWeatherReport, setLatestWeatherReport] = useState<LiveWeatherReport | null>(null);
  const [strictAnswerMode, setStrictAnswerMode] = useState<boolean>(() => {
    const nativeStrict = getNativeStrictAnswerMode();
    if (nativeStrict !== null) return nativeStrict;
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('zoni_strict_answer_mode');
      if (saved !== null) return saved !== 'false';
    }
    return true;
  });
  const strictAnswerModeRef = useRef<boolean>(strictAnswerMode);
  useEffect(() => {
    strictAnswerModeRef.current = strictAnswerMode;
  }, [strictAnswerMode]);

  const handleToggleStrictAnswerMode = useCallback((enabled: boolean) => {
    setStrictAnswerMode(enabled);
    strictAnswerModeRef.current = enabled;
    try {
      localStorage.setItem('zoni_strict_answer_mode', String(enabled));
    } catch {
      // ignore storage quota errors
    }
    setNativeStrictAnswerMode(enabled);
  }, []);

  // Part C: Half-duplex microphone & real-time turn-taking preferences (half-duplex ON by default)
  const [halfDuplexEnabled, setHalfDuplexEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('zoni_half_duplex_enabled');
      if (saved !== null) return saved !== 'false';
    }
    return true;
  });
  const halfDuplexEnabledRef = useRef<boolean>(halfDuplexEnabled);
  useEffect(() => {
    halfDuplexEnabledRef.current = halfDuplexEnabled;
  }, [halfDuplexEnabled]);

  const [responseSpeed, setResponseSpeed] = useState<ResponseSpeedPreset>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('zoni_response_speed');
      if (saved) return normalizeResponseSpeedPreset(saved);
    }
    return 'balanced';
  });
  const responseSpeedRef = useRef<ResponseSpeedPreset>(responseSpeed);
  useEffect(() => {
    responseSpeedRef.current = responseSpeed;
  }, [responseSpeed]);

  const [echoSettleMs, setEchoSettleMs] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = Number(localStorage.getItem('zoni_echo_settle_ms'));
      if (Number.isFinite(saved) && saved > 0) return clampEchoSettleMs(saved);
    }
    return DEFAULT_ECHO_SETTLE_MS;
  });
  const echoSettleMsRef = useRef<number>(echoSettleMs);
  useEffect(() => {
    echoSettleMsRef.current = echoSettleMs;
  }, [echoSettleMs]);

  const [pendingActionDraft, setPendingActionDraft] = useState<PendingActionDraftState | null>(null);
  const pendingActionDraftRef = useRef<PendingActionDraftState | null>(null);
  useEffect(() => {
    pendingActionDraftRef.current = pendingActionDraft;
  }, [pendingActionDraft]);

  const [deviceDiagnostics, setDeviceDiagnostics] = useState<DeviceActionDiagnosticsState>(() => {
    const bridge = getNativeAndroidBridge();
    const mode = detectAndroidRuntimeMode();
    return {
      bridgeConnected: Boolean(bridge),
      runtimeMode: mode,
      executionPath: 'idle',
      geminiToolCallingAvailable: true,
      declaredToolsCount: ASSISTANT_TOOL_SPECS.length,
      accessibilityEnabled: bridge ? false : null,
      contactsPermissionGranted: bridge ? false : null,
      callPhonePermissionGranted: bridge ? false : null,
      recordAudioPermissionGranted: bridge ? false : null,
      notificationListenerEnabled: bridge ? false : null,
      installedAppDiscoveryStatus: bridge ? 'CHECKING...' : 'WEB PREVIEW (APK REQUIRED)',
      lastActionRequested: 'None',
      lastActionResult: 'None',
      lastFailureReason: 'None',
      updatedAtIso: new Date().toISOString(),
    };
  });
  const [permissionsReport, setPermissionsReport] = useState<ChromePermissionsReport>({
    microphone: 'prompt',
    geolocation: 'prompt',
    notifications: 'prompt',
    isSecureContext: true,
    hasChecked: false,
  });
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);

  const [vitals, setVitals] = useState<SystemVitals>(() => {
    let savedMode: CompanionMode = 'romantic';
    const savedVoicePref = loadSavedVoiceModulationPreference();
    let savedSfx = true;
    let savedName = 'Boss';
    let savedLang: SupportedLanguage = 'bn-BD';
    if (typeof window !== 'undefined') {
      const m = localStorage.getItem('zoni_companion_mode');
      if (m === 'romantic' || m === 'jarvis_gf' || m === 'playful' || m === 'late_night') {
        savedMode = m;
      }
      const sfx = localStorage.getItem('zoni_sound_fx_enabled');
      if (sfx !== null) savedSfx = sfx !== 'false';
      const n = localStorage.getItem('zoni_selected_affection_name');
      if (n && n.trim()) savedName = n.trim();
      const l = localStorage.getItem('zoni_active_language');
      if (l === 'bn-BD' || l === 'hi-IN' || l === 'en-US') savedLang = l;
    }
    return {
      heartRate: 74,
      affectionLevel: 100,
      syncRate: 99.8,
      batteryCore: 99,
      activeMode: savedMode,
      selectedAffectionName: savedName,
      userNickname: savedName,
      selectedVoice: savedVoicePref.voiceId,
      voiceModulationProfile: savedVoicePref.profileId,
      soundFxEnabled: savedSfx,
      totalInteractions: 3,
      loveUnlockedPoints: 120,
      activeLanguage: savedLang,
      voiceAutoPlay: true,
      voiceMuted: false,
      strictAnswerMode: true,
    };
  });

  // Sync vitals with top-level state
  useEffect(() => {
    setVitals((prev) => ({
      ...prev,
      selectedAffectionName,
      userNickname: selectedAffectionName,
      activeLanguage,
      voiceAutoPlay,
      voiceMuted,
      strictAnswerMode,
    }));
  }, [selectedAffectionName, activeLanguage, voiceAutoPlay, voiceMuted, strictAnswerMode]);

  // Lock background page scroll and track Android IME visualViewport height while any modal is open
  const isAnyModalOpen =
    isSettingsModalOpen ||
    isPermissionsModalOpen ||
    isApkModalOpen ||
    isCallingModalOpen ||
    isScreenshotModalOpen ||
    isWeatherModalOpen;

  useEffect(() => {
    if (typeof window === 'undefined' || !isAnyModalOpen) return;

    const root = document.documentElement;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = root.style.overflow;
    document.body.style.overflow = 'hidden';
    root.style.overflow = 'hidden';

    const updateVisualViewportHeight = () => {
      const vh = window.visualViewport?.height || window.innerHeight;
      if (vh > 0) {
        root.style.setProperty('--zoni-visual-vh', `${Math.round(vh)}px`);
      }
    };

    updateVisualViewportHeight();
    window.addEventListener('resize', updateVisualViewportHeight);
    window.visualViewport?.addEventListener('resize', updateVisualViewportHeight);
    window.visualViewport?.addEventListener('scroll', updateVisualViewportHeight);

    return () => {
      document.body.style.overflow = prevBodyOverflow;
      root.style.overflow = prevHtmlOverflow;
      root.style.removeProperty('--zoni-visual-vh');
      window.removeEventListener('resize', updateVisualViewportHeight);
      window.visualViewport?.removeEventListener('resize', updateVisualViewportHeight);
      window.visualViewport?.removeEventListener('scroll', updateVisualViewportHeight);
    };
  }, [isAnyModalOpen]);

  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    let initialName = 'Boss';
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('zoni_selected_affection_name');
      if (saved && saved.trim()) initialName = saved.trim();
      const restored = loadLocalConversationHistory(60, 0);
      if (restored.length > 0) {
        return restored.map((row) => ({
          id: row.id,
          role: row.role,
          text: row.text,
          timestamp: new Date(row.createdAtMs || Date.now()),
          lang:
            row.language === 'en-US' || row.language === 'hi-IN' || row.language === 'bn-BD'
              ? row.language
              : 'bn-BD',
          conversationId: row.conversationId,
          inputType: row.inputType,
          commandName: row.commandName,
          executionStatus: row.executionStatus,
        }));
      }
    }
    return [
      {
        id: 'welcome-1',
        role: 'assistant',
        text: `নমস্কার ${initialName}! Zoni AI সক্রিয় আছে। আপনি বাংলায় বা যেকোনো ভাষায় বলুন, আমি আপনার ভালোবাসার সাথী ও অ্যাসিস্ট্যান্ট হিসেবে সবসময় প্রস্তুত আছি ❤️`,
        timestamp: new Date(),
        lang: 'bn-BD',
      },
    ];
  });

  // Permanent conversation session ID & verified write tracking (ZERO auto-deletion)
  const activeConversationIdRef = useRef<string>(
    `conv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  );
  const archiveMessagesRef = useRef<ChatMessage[]>(messages);
  archiveMessagesRef.current = messages;
  const persistedMessageIdsRef = useRef<Set<string>>(new Set(messages.map((m) => m.id)));

  const persistSingleFinalizedMessage = useCallback(
    (msg: ChatMessage, forcedInputType?: 'voice' | 'text', stableIdOverride?: string) => {
      const cleanText = String(msg.text || '').trim();
      if (!msg.id || msg.id === 'welcome-1' || !cleanText) return;
      const dedupeKey = stableIdOverride || msg.id;
      if (persistedMessageIdsRef.current.has(dedupeKey)) return;
      persistedMessageIdsRef.current.add(dedupeKey);

      void persistVerifiedConversationRecord({
        id: dedupeKey,
        conversationId: msg.conversationId || activeConversationIdRef.current,
        role: msg.role,
        text: cleanText,
        language: msg.lang || activeLanguageRef.current || 'bn-BD',
        createdAtMs:
          msg.timestamp instanceof Date ? msg.timestamp.getTime() : Date.now(),
        inputType: forcedInputType || msg.inputType || (msg.id.startsWith('live-') ? 'voice' : 'text'),
        commandName: msg.commandName || '',
        executionStatus: msg.executionStatus || '',
      }).then((res) => {
        if (!res.success && res.errorCode === 'WRITE_FAILED') {
          persistedMessageIdsRef.current.delete(dedupeKey);
          setLatestTranscript(
            activeLanguageRef.current === 'bn-BD'
              ? `সতর্কতা: লোকাল স্টোরেজে মেসেজ সংরক্ষণ ব্যর্থ হয়েছে (${res.queuedForRecovery ? 'রিকভারি কিউতে রাখা হয়েছে' : res.errorMessage})।`
              : `Storage warning: failed to save message (${res.queuedForRecovery ? 'queued for recovery' : res.errorMessage}).`
          );
        }
      });
    },
    []
  );

  // Flush active Gemini Live voice user & assistant transcripts into permanent archive
  const flushLiveVoiceTurnToArchive = useCallback(
    (userTurnId?: number, assistantTurnId?: number) => {
      const list = archiveMessagesRef.current;
      const convId = activeConversationIdRef.current;
      for (const msg of list) {
        if (!msg.id.startsWith('live-')) continue;
        const matchesUser =
          typeof userTurnId === 'number' && msg.id === `live-user-speech-${userTurnId}`;
        const matchesAssistant =
          typeof assistantTurnId === 'number' && msg.id === `live-assistant-turn-${assistantTurnId}`;
        const flushAll = userTurnId === undefined && assistantTurnId === undefined;
        if (flushAll || matchesUser || matchesAssistant) {
          const permanentVoiceId = `${convId}_${msg.id}`;
          persistSingleFinalizedMessage(msg, 'voice', permanentVoiceId);
        }
      }
    },
    [persistSingleFinalizedMessage]
  );

  // Hydrate permanent IndexedDB archive on web startup so full history survives reloads
  useEffect(() => {
    let active = true;
    void hydrateWebPermanentArchiveCache().then(() => {
      if (!active) return;
      const restored = loadLocalConversationHistory(60, 0);
      if (restored.length > 0 && archiveMessagesRef.current.length <= 1 && archiveMessagesRef.current[0]?.id === 'welcome-1') {
        const mapped: ChatMessage[] = restored.map((row) => ({
          id: row.id,
          role: row.role,
          text: row.text,
          timestamp: new Date(row.createdAtMs || Date.now()),
          lang:
            row.language === 'en-US' || row.language === 'hi-IN' || row.language === 'bn-BD'
              ? row.language
              : 'bn-BD',
          conversationId: row.conversationId,
          inputType: row.inputType,
          commandName: row.commandName,
          executionStatus: row.executionStatus,
        }));
        mapped.forEach((m) => persistedMessageIdsRef.current.add(m.id));
        setMessages(mapped);
      }
    });

    const handlePageHide = () => {
      flushLiveVoiceTurnToArchive();
    };
    window.addEventListener('beforeunload', handlePageHide);
    return () => {
      active = false;
      window.removeEventListener('beforeunload', handlePageHide);
      flushLiveVoiceTurnToArchive();
    };
  }, [flushLiveVoiceTurnToArchive]);

  // Persist finalized non-streaming text conversation messages immediately (verified write)
  useEffect(() => {
    for (const msg of messages) {
      if (!msg.id || msg.id === 'welcome-1' || msg.id.startsWith('live-')) continue;
      persistSingleFinalizedMessage(msg, msg.inputType || 'text');
    }
  }, [messages, persistSingleFinalizedMessage]);

  // Shared WebSocket & Audio refs (using useRef to avoid stale closures inside callbacks)
  const liveAudioPlayerRef = useRef<LiveAudioPlayer | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsConnectPromiseRef = useRef<Promise<void> | null>(null);
  const wsHandshakeResolverRef = useRef<{
    resolve: () => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const liveNonRetryableErrorRef = useRef<string | null>(null);
  const isSessionReadyRef = useRef<boolean>(false);
  const resumptionHandleRef = useRef<string | undefined>(undefined);
  const hadConnectedOnceRef = useRef<boolean>(false);
  const reconnectAttemptRef = useRef<number>(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsHealthyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsClientPingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wsLastActivityAtRef = useRef<number>(0);
  const goAwayRotatingRef = useRef<boolean>(false);
  const turnTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outgoingQueueRef = useRef<Array<Record<string, any>>>([]);
  const isUnmountedRef = useRef<boolean>(false);
  const preferredChatModelRef = useRef<string>(DIRECT_CHAT_MODEL_CANDIDATES[0]);
  const preferredLiveModelRef = useRef<string>(DIRECT_LIVE_MODEL_CANDIDATES[0]);
  const liveModelFallbackIdxRef = useRef<number>(0);
  const useFastVadConfigRef = useRef<boolean>(true);
  const liveTransportModeRef = useRef<'byok_direct' | 'server_managed'>('server_managed');
  const serverManagedAvailableRef = useRef<boolean>(false);
  const pendingChatFallbackRef = useRef<{
    clientMsgId: string;
    text: string;
    historySnapshot: Array<{ role: 'user' | 'assistant'; text: string }>;
    answered: boolean;
    fallbackStarted: boolean;
  } | null>(null);

  const currentTurnIdRef = useRef<number>(1);
  const userSpeechTurnIdRef = useRef<number>(1);
  const receivedAudioInTurnRef = useRef<boolean>(false);

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const fastEosDetectorRef = useRef<FastEndOfSpeechDetector>(new FastEndOfSpeechDetector());
  const nearFieldGateRef = useRef<NearFieldSpeechGate>(
    new NearFieldSpeechGate({
      allowBargeIn: !halfDuplexEnabled,
      silenceEndMs: getSilenceDurationForResponseSpeed(responseSpeed),
      echoTailHoldoverMs: echoSettleMs,
    })
  );
  const speechHighPassRef = useRef<SpeechHighPassFilter>(new SpeechHighPassFilter());
  const voiceLatencyTrackerRef = useRef<VoiceLatencyTracker>(new VoiceLatencyTracker());
  const audioStreamEndGuardRef = useRef<AudioStreamEndGuard>(new AudioStreamEndGuard());
  const speechGateRef = useRef<AssistantSpeechGate | null>(null);
  if (!speechGateRef.current) {
    speechGateRef.current = new AssistantSpeechGate(
      {
        halfDuplexEnabled,
        responseSpeed,
        settleDurationMs: echoSettleMs,
      },
      {
        onMicPausedForSpeech: () => {
          // If the user had pending speech audio sent before Zoni began speaking,
          // send audioStreamEnd once in order so Gemini finalizes the user turn cleanly.
          if (
            audioStreamEndGuardRef.current.tryConsumeAudioStreamEnd() &&
            wsRef.current?.readyState === WebSocket.OPEN
          ) {
            try {
              if (liveTransportModeRef.current === 'byok_direct') {
                wsRef.current.send(JSON.stringify(buildDirectLiveAudioStreamEndMessage()));
              } else {
                wsRef.current.send(JSON.stringify({ type: 'audio_stream_end' }));
              }
            } catch {
              // ignore transport errors while pausing mic
            }
          }
        },
        onStateChange: (_prev, next) => {
          isAssistantSpeakingRef.current = next !== 'IDLE';
          if (next === 'SPEAKING') {
            fastEosDetectorRef.current.reset();
            nearFieldGateRef.current.reset();
          }
        },
        onMicReopened: () => {
          isAssistantSpeakingRef.current = false;
          fastEosDetectorRef.current.reset();
          nearFieldGateRef.current.reset();
          if (!isUnmountedRef.current) {
            setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
          }
        },
      }
    );
  }
  const [speechGateDiagnostics, setSpeechGateDiagnostics] = useState<AssistantSpeechGateDiagnostics>(
    () => speechGateRef.current!.getDiagnostics()
  );
  const [voiceLatencySummary, setVoiceLatencySummary] = useState<VoiceLatencySummary>(() =>
    voiceLatencyTrackerRef.current.getSummary()
  );
  const lastHandledWakeEventRef = useRef<{ detectedAtMs: number; handledAtMs: number }>({
    detectedAtMs: 0,
    handledAtMs: 0,
  });
  const isAssistantSpeakingRef = useRef<boolean>(false);
  const lastFlashlightActionRef = useRef<{ payload: string; time: number } | null>(null);
  const liveToolsReadyRef = useRef<boolean>(false);
  const liveToolExecutedInTurnRef = useRef<boolean>(false);
  const currentSpeechTranscriptRef = useRef<string>('');
  const voiceTranscriptDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localCommandDeduplicatorRef = useRef<LocalCommandDeduplicator>(
    new LocalCommandDeduplicator(2500)
  );
  const streamingTtsQueueRef = useRef<StreamingTtsQueue | null>(null);
  const activeStreamAbortRef = useRef<AbortController | null>(null);
  const recentActionDeduplicatorRef = useRef<RecentActionDeduplicator>(
    new RecentActionDeduplicator(5000)
  );
  // Diagnostic-only WebSocket frame ordering sequence refs (do not alter message processing)
  const wsFrameSeqRef = useRef<number>(0);
  const wsDecodeCompletionOrderRef = useRef<number>(0);
  const wsLastDecodeCompletedSeqRef = useRef<number>(0);
  const wsAudioEnqueueOrderRef = useRef<number>(0);
  const wsLastAudioEnqueueSeqRef = useRef<number>(0);

  // Latest state refs for WebSocket / Audio callbacks
  const messagesRef = useRef<ChatMessage[]>(messages);
  const wsStatusRef = useRef<WsConnectionStatus>(wsStatus);
  const isLiveActiveRef = useRef(isLiveActive);
  const isMicMutedRef = useRef(isMicMuted);
  const voiceMutedRef = useRef(voiceMuted);
  const voiceAutoPlayRef = useRef(voiceAutoPlay);
  const activeLanguageRef = useRef<SupportedLanguage>(activeLanguage);
  const selectedAffectionNameRef = useRef(selectedAffectionName);
  const activeModeRef = useRef<CompanionMode>(vitals.activeMode);
  const selectedVoiceRef = useRef<string>(vitals.selectedVoice);
  const selectedModulationProfileRef = useRef<string>(
    vitals.voiceModulationProfile || resolveVoiceModulationProfile(vitals.selectedVoice).id
  );

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  useEffect(() => {
    wsStatusRef.current = wsStatus;
  }, [wsStatus]);
  useEffect(() => {
    isLiveActiveRef.current = isLiveActive;
  }, [isLiveActive]);
  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);
  useEffect(() => {
    voiceMutedRef.current = voiceMuted;
  }, [voiceMuted]);
  useEffect(() => {
    voiceAutoPlayRef.current = voiceAutoPlay;
  }, [voiceAutoPlay]);
  useEffect(() => {
    activeLanguageRef.current = activeLanguage;
  }, [activeLanguage]);
  useEffect(() => {
    selectedAffectionNameRef.current = selectedAffectionName;
  }, [selectedAffectionName]);
  useEffect(() => {
    activeModeRef.current = vitals.activeMode;
  }, [vitals.activeMode]);
  useEffect(() => {
    selectedVoiceRef.current = vitals.selectedVoice;
  }, [vitals.selectedVoice]);
  useEffect(() => {
    selectedModulationProfileRef.current =
      vitals.voiceModulationProfile || resolveVoiceModulationProfile(vitals.selectedVoice).id;
  }, [vitals.voiceModulationProfile, vitals.selectedVoice]);

  // Lazily initialized interruptible sentence-by-sentence TTS queue (prevents playback/mic overlap)
  const getStreamingTtsQueue = useCallback(() => {
    if (!streamingTtsQueueRef.current) {
      streamingTtsQueueRef.current = new StreamingTtsQueue({
        synthesizeSegment: async (segmentText, signal) => {
          if (signal.aborted || voiceMutedRef.current) return null;
          const apiKey = getGeminiApiKeyForRequest();
          if (!apiKey) return null;
          const activeModulation = resolveVoiceModulationProfile(
            selectedVoiceRef.current,
            selectedModulationProfileRef.current
          );
          const audioB64 = await synthesizeDirectGeminiTts({
            apiKey,
            text: segmentText,
            voice: activeModulation.voiceId,
            modulationStyle: activeModulation.speechStylePrompt,
            lang: activeLanguageRef.current,
          });
          return signal.aborted ? null : audioB64;
        },
        playAudioBase64: async (audioBase64) => {
          if (voiceMutedRef.current) return;
          const activeSourcesBefore = liveAudioPlayerRef.current?.getActiveSourceCount() ?? 0;
          const queuedAheadBeforeMs = liveAudioPlayerRef.current?.getQueuedAheadMs() ?? 0;
          const overlapsLiveAudio =
            activeSourcesBefore > 0 || queuedAheadBeforeMs > 0 || receivedAudioInTurnRef.current;
          if (overlapsLiveAudio) {
            audioDiagnostics.recordTtsOverlap({
              source: 'streaming_tts_playAudioBase64',
              activeSourcesBefore,
              queuedAheadBeforeMs,
              receivedAudioInLiveTurn: receivedAudioInTurnRef.current,
              isLiveActive: isLiveActiveRef.current,
            });
          }
          audioDiagnostics.recordAudioChunkReceived(Date.now());
          liveAudioPlayerRef.current?.playPcmChunk(audioBase64, 24000, 'streaming_tts');
          // Estimate PCM duration (~24kHz 16-bit mono = 48000 bytes/sec) so queued segments serialize cleanly
          const approxBytes = Math.floor((audioBase64.length * 3) / 4);
          const durationMs = Math.max(120, Math.min(12000, Math.round((approxBytes / 48000) * 1000)));
          await new Promise<void>((resolve) => setTimeout(resolve, durationMs));
          const activeSourcesAfterTimer = liveAudioPlayerRef.current?.getActiveSourceCount() ?? 0;
          const queuedAheadAfterTimerMs = liveAudioPlayerRef.current?.getQueuedAheadMs() ?? 0;
          audioDiagnostics.emit(
            'tts_timer_resolved',
            {
              estimatedDurationMs: durationMs,
              approxBytes,
              stillPlayingInAudioPlayer: activeSourcesAfterTimer > 0,
              activeSourceCount: activeSourcesAfterTimer,
              queuedAheadMs: queuedAheadAfterTimerMs,
            },
            { level: activeSourcesAfterTimer > 0 ? 'warn' : 'info' }
          );
        },
        stopAudioPlayback: () => {
          liveAudioPlayerRef.current?.stopAll('tts_queue_interrupt');
        },
        onSpeakingStateChange: (speaking) => {
          const prevSpeaking = isAssistantSpeakingRef.current;
          const activeSourceCount = liveAudioPlayerRef.current?.getActiveSourceCount() ?? 0;
          const queuedAheadMs = liveAudioPlayerRef.current?.getQueuedAheadMs() ?? 0;
          audioDiagnostics.recordSpeakingStateTransition({
            source: 'streaming_tts',
            prevSpeaking,
            nextSpeaking: speaking,
            activeSourceCount,
            queuedAheadMs,
          });
          isAssistantSpeakingRef.current = speaking;
          if (speaking) {
            setAssistantState('speaking');
          } else if (!isUnmountedRef.current) {
            setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
          }
        },
        onFirstAudibleSegment: (_segmentText, elapsedMs) => {
          voiceLatencyTrackerRef.current.recordStageDurationMs('first_audible_tts', elapsedMs);
          voiceLatencyTrackerRef.current.markStageEnd('voice_response');
        },
        speechGate: speechGateRef.current || undefined,
      });
    }
    return streamingTtsQueueRef.current;
  }, []);

  // Short immediate voice confirmation for verified local actions (non-blocking)
  const speakShortLocalConfirmation = useCallback(
    (feedbackText: string) => {
      const clean = (feedbackText || '').trim();
      const activeSources = liveAudioPlayerRef.current?.getActiveSourceCount() ?? 0;
      const blockedBySpeaking =
        isAssistantSpeakingRef.current || Boolean(liveAudioPlayerRef.current?.isPlaying());
      if (!clean || voiceMutedRef.current || !voiceAutoPlayRef.current) return;
      if (blockedBySpeaking) {
        audioDiagnostics.emit('local_confirmation_skipped_active_audio', {
          isLiveActive: isLiveActiveRef.current,
          isAssistantSpeaking: isAssistantSpeakingRef.current,
          activeSourceCount: activeSources,
        });
        return;
      }
      const apiKey = getGeminiApiKeyForRequest();
      if (!apiKey) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      audioDiagnostics.emit(
        'local_confirmation_enqueued',
        {
          isLiveActive: isLiveActiveRef.current,
          receivedAudioInLiveTurn: receivedAudioInTurnRef.current,
          activeSourceCount: activeSources,
        },
        { level: isLiveActiveRef.current ? 'warn' : 'info' }
      );
      const queue = getStreamingTtsQueue();
      queue.beginTurn();
      queue.enqueue(clean);
    },
    [getStreamingTtsQueue]
  );

  // Stop any ongoing spoken audio to prevent overlapping duplicate audio
  const stopAllSpeechPlayback = useCallback((reason: string = 'unspecified') => {
    stopAllBrowserSpeech();
    if (activeStreamAbortRef.current) {
      try {
        activeStreamAbortRef.current.abort();
      } catch {
        // ignore abort errors
      }
      activeStreamAbortRef.current = null;
    }
    streamingTtsQueueRef.current?.interrupt();
    if (liveAudioPlayerRef.current) {
      liveAudioPlayerRef.current.stopAll(reason);
    }
    if (
      reason === 'user_interrupt_button' ||
      reason === 'keyboard_interrupt' ||
      reason === 'ws_interrupted' ||
      reason === 'voice_muted' ||
      reason === 'user_barge_in'
    ) {
      speechGateRef.current?.onPhysicalInterrupt(reason);
      audioStreamEndGuardRef.current.resetTurn();
    }
    const prevSpeaking = isAssistantSpeakingRef.current;
    isAssistantSpeakingRef.current = false;
    if (prevSpeaking) {
      audioDiagnostics.recordSpeakingStateTransition({
        source: `stop_all:${reason}`,
        prevSpeaking,
        nextSpeaking: false,
        activeSourceCount: liveAudioPlayerRef.current?.getActiveSourceCount() ?? 0,
        queuedAheadMs: liveAudioPlayerRef.current?.getQueuedAheadMs() ?? 0,
      });
    }
  }, []);

  // Register AssistantSpeechGate for procedural SFX gating + keep settle/watchdog timers advancing
  useEffect(() => {
    const gate = speechGateRef.current;
    if (!gate) return;
    registerProceduralSfxSpeechGate(gate);
    return () => {
      registerProceduralSfxSpeechGate(null);
    };
  }, []);

  useEffect(() => {
    const gate = speechGateRef.current;
    if (!gate) return;
    gate.updateConfig({
      halfDuplexEnabled,
      responseSpeed,
      settleDurationMs: echoSettleMs,
    });
    nearFieldGateRef.current.setAllowBargeIn(!halfDuplexEnabled);
    nearFieldGateRef.current.setSilenceDurationMs(getSilenceDurationForResponseSpeed(responseSpeed));
    nearFieldGateRef.current.setEchoTailHoldoverMs(echoSettleMs);
    setSpeechGateDiagnostics(gate.getDiagnostics());
  }, [halfDuplexEnabled, responseSpeed, echoSettleMs]);

  useEffect(() => {
    const intervalId = setInterval(() => {
      const gate = speechGateRef.current;
      if (!gate) return;
      gate.evaluateTimers();
      if (isSettingsModalOpen || isLiveActiveRef.current) {
        setSpeechGateDiagnostics(gate.getDiagnostics());
        setVoiceLatencySummary(voiceLatencyTrackerRef.current.getSummary());
      }
    }, 100);
    return () => clearInterval(intervalId);
  }, [isSettingsModalOpen]);

  const handleToggleHalfDuplex = useCallback((enabled: boolean) => {
    setHalfDuplexEnabled(enabled);
    halfDuplexEnabledRef.current = enabled;
    try {
      localStorage.setItem('zoni_half_duplex_enabled', String(enabled));
    } catch {
      // ignore
    }
  }, []);

  const handleSelectResponseSpeed = useCallback((preset: ResponseSpeedPreset) => {
    const normalized = normalizeResponseSpeedPreset(preset);
    setResponseSpeed(normalized);
    responseSpeedRef.current = normalized;
    try {
      localStorage.setItem('zoni_response_speed', normalized);
    } catch {
      // ignore
    }
  }, []);

  const handleChangeEchoSettleMs = useCallback((ms: number) => {
    const clamped = clampEchoSettleMs(ms);
    setEchoSettleMs(clamped);
    echoSettleMsRef.current = clamped;
    try {
      localStorage.setItem('zoni_echo_settle_ms', String(clamped));
    } catch {
      // ignore
    }
  }, []);

  // Clear thinking timeout helper
  const clearTurnTimeout = useCallback(() => {
    if (turnTimeoutRef.current) {
      clearTimeout(turnTimeoutRef.current);
      turnTimeoutRef.current = null;
    }
  }, []);

  const clearWsConnectionTimers = useCallback(() => {
    if (wsHealthyResetTimerRef.current) {
      clearTimeout(wsHealthyResetTimerRef.current);
      wsHealthyResetTimerRef.current = null;
    }
    if (wsClientPingTimerRef.current) {
      clearInterval(wsClientPingTimerRef.current);
      wsClientPingTimerRef.current = null;
    }
  }, []);

  const settlePendingHandshake = useCallback((error?: Error) => {
    const pending = wsHandshakeResolverRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    wsHandshakeResolverRef.current = null;
    wsConnectPromiseRef.current = null;
    if (error) {
      pending.reject(error);
    } else {
      pending.resolve();
    }
  }, []);

  // Verify AI readiness: User's own BYOK Gemini API key (direct Google Gemini) takes priority;
  // otherwise safely probe hosted server `/api/status` without ever crashing on static HTML fallbacks.
  const checkBackendHealth = useCallback(async (): Promise<BackendHealthSnapshot> => {
    cleanupLegacyBackendStorage();
    const lang = activeLanguageRef.current;
    const keyStatus = getGeminiApiKeyStatus();
    const userApiKey = getGeminiApiKeyForRequest();

    if (userApiKey) {
      const verification = await verifyDirectGeminiApiKey(userApiKey, fetch, lang);
      preferredChatModelRef.current = verification.preferredChatModel;
      preferredLiveModelRef.current = verification.preferredLiveModel;
      const idx = (DIRECT_LIVE_MODEL_CANDIDATES as readonly string[]).indexOf(
        verification.preferredLiveModel
      );
      liveModelFallbackIdxRef.current = idx >= 0 ? idx : 0;

      const directSnap: BackendHealthSnapshot = {
        checked: true,
        reachable: verification.ok,
        geminiConfigured: verification.ok,
        preferredChatModel: verification.preferredChatModel,
        preferredLiveModel: verification.preferredLiveModel,
        liveSupported: verification.ok,
        toolsCount: ASSISTANT_TOOL_SPECS.length,
        statusText: verification.statusText,
        configurationError: verification.ok ? undefined : verification.message,
        connectionMode: 'byok_direct',
        isStandaloneClient: false,
        maskedKeyPreview: keyStatus.maskedPreview,
        storageLabel: keyStatus.storageLabel,
      };

      setBackendHealth(directSnap);
      setDeviceDiagnostics((prev) => ({
        ...prev,
        geminiToolCallingAvailable: directSnap.geminiConfigured,
        declaredToolsCount: ASSISTANT_TOOL_SPECS.length,
        updatedAtIso: new Date().toISOString(),
      }));

      if (verification.ok) {
        liveNonRetryableErrorRef.current = null;
        setConnectionError((prev) =>
          prev && /api key|backend|server|gemini|json|unexpected token/i.test(prev) ? null : prev
        );
      } else {
        if (verification.code === 'GEMINI_KEY_INVALID') {
          liveNonRetryableErrorRef.current = verification.message;
        }
        setConnectionError(verification.message);
      }
      return directSnap;
    }

    // No user BYOK key stored — safely probe server `/api/status` (short-circuits on Android APK / static HTML)
    const snap = await fetchServerStatus(
      fetch,
      typeof window !== 'undefined' ? window : undefined,
      lang
    );
    serverManagedAvailableRef.current = Boolean(snap.reachable && snap.geminiConfigured);
    setBackendHealth(snap);
    setDeviceDiagnostics((prev) => ({
      ...prev,
      geminiToolCallingAvailable: snap.geminiConfigured,
      declaredToolsCount: snap.toolsCount ?? ASSISTANT_TOOL_SPECS.length,
      updatedAtIso: new Date().toISOString(),
    }));

    if (snap.reachable && snap.geminiConfigured) {
      liveNonRetryableErrorRef.current = null;
      setConnectionError((prev) =>
        prev && /api key|backend|server|gemini|json|unexpected token/i.test(prev) ? null : prev
      );
    } else if (snap.isStandaloneClient) {
      // Standalone APK / static bundle without a user key yet:
      // keep first paint calm (HUD shows API KEY REQUIRED + Setup Step 1 prompts for user key)
      liveNonRetryableErrorRef.current = null;
      setConnectionError((prev) =>
        prev && /unexpected token|<!doctype|server offline/i.test(prev) ? null : prev
      );
    } else {
      if (snap.configurationError) {
        setConnectionError(snap.configurationError);
      }
      if (snap.reachable && !snap.geminiConfigured) {
        liveNonRetryableErrorRef.current =
          snap.configurationError ||
          getGeminiConfigError(typeof window !== 'undefined' ? window : undefined, lang) ||
          'Enter your own Gemini API Key in Setup or Settings.';
      }
    }
    return snap;
  }, []);

  const refreshDeviceDiagnostics = useCallback(() => {
    try {
      const bridge = getNativeAndroidBridge();
      const mode = detectAndroidRuntimeMode();
      const nativeDiag = getNativeRuntimeDiagnostics();
      const nativePerms = getNativePermissionsSnapshot();
      const apps = bridge ? listInstalledAppsViaNativeBridge() : null;

      setDeviceDiagnostics((prev) => ({
        ...prev,
        bridgeConnected: Boolean(bridge),
        runtimeMode: mode,
        accessibilityEnabled:
          nativeDiag?.accessibilityEnabled ?? nativePerms?.accessibilityEnabled ?? null,
        contactsPermissionGranted:
          nativeDiag?.contactsPermissionGranted ?? nativePerms?.readContacts ?? null,
        callPhonePermissionGranted:
          nativeDiag?.callPhonePermissionGranted ?? nativePerms?.callPhone ?? null,
        recordAudioPermissionGranted:
          nativeDiag?.recordAudioPermissionGranted ?? nativePerms?.recordAudio ?? null,
        notificationListenerEnabled:
          nativeDiag?.notificationListenerEnabled ?? nativePerms?.notificationListenerEnabled ?? null,
        installedAppDiscoveryStatus: formatInstalledAppDiscoveryLabel(
          nativeDiag,
          apps ? apps.length : null,
          Boolean(bridge)
        ),
        lastActionRequested:
          nativeDiag?.lastActionRequested && nativeDiag.lastActionRequested !== 'none'
            ? sanitizeDiagnosticMessage(nativeDiag.lastActionRequested)
            : prev.lastActionRequested,
        lastActionResult:
          nativeDiag?.lastActionResult && nativeDiag.lastActionResult !== 'none'
            ? sanitizeDiagnosticMessage(nativeDiag.lastActionResult)
            : prev.lastActionResult,
        lastFailureReason:
          nativeDiag?.lastFailureReason && nativeDiag.lastFailureReason !== 'none'
            ? sanitizeDiagnosticMessage(nativeDiag.lastFailureReason)
            : prev.lastFailureReason,
        updatedAtIso: new Date().toISOString(),
      }));
    } catch (err) {
      console.error('[ZONI] Failed to refresh device diagnostics:', err);
    }
  }, []);

  const recordActionDiagnostic = useCallback(
    (
      path: DeviceActionDiagnosticsState['executionPath'],
      actionType: string,
      args: Record<string, unknown>,
      report: ToolExecutionReport
    ) => {
      const safeLabel = sanitizeDiagnosticActionLabel(actionType, args);
      const failureCode =
        !report.success
          ? String(
              (report.data as Record<string, unknown> | undefined)?.failureReason ||
                report.status ||
                'action_failed'
            )
          : 'None';
      const resultSummary = `${report.status || (report.success ? 'executed' : 'failed')}${
        report.awaitingConfirmation ? ' (awaiting confirmation)' : report.verified ? ' (verified)' : ''
      }`;

      setDeviceDiagnostics((prev) => ({
        ...prev,
        executionPath: path,
        lastActionRequested: safeLabel,
        lastActionResult: sanitizeDiagnosticMessage(resultSummary),
        lastFailureReason: failureCode === 'None' ? 'None' : sanitizeDiagnosticMessage(failureCode),
        updatedAtIso: new Date().toISOString(),
      }));
    },
    []
  );

  useEffect(() => {
    if (isSettingsModalOpen) {
      refreshDeviceDiagnostics();
    }
  }, [isSettingsModalOpen, refreshDeviceDiagnostics]);

  // Stop only microphone audio capture while keeping the shared Gemini Live WebSocket session open
  const stopVoiceCapture = useCallback((preserveErrorState = false) => {
    setIsDisconnectingLive(true);
    if (scriptProcessorRef.current) {
      try {
        scriptProcessorRef.current.disconnect();
      } catch {
        // ignore
      }
      scriptProcessorRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    if (inputAudioCtxRef.current && inputAudioCtxRef.current.state !== 'closed') {
      try {
        inputAudioCtxRef.current.close();
      } catch {
        // ignore
      }
      inputAudioCtxRef.current = null;
    }
    speechGateRef.current?.onSocketDisconnected();
    audioStreamEndGuardRef.current.resetTurn();
    setIsLiveActive(false);
    isLiveActiveRef.current = false;
    resumeNativeWakeWordAfterVoice();
    if (!preserveErrorState) {
      setAssistantState('idle');
    }
    setIsDisconnectingLive(false);
  }, []);

  // Unified Allowlisted Android Personal Assistant Tool Executor (20 Tools, Strict Verification & Confirmation)
  const executeValidatedAssistantTool = useCallback(
    async (
      rawToolName: string,
      rawArgs: Record<string, unknown>,
      providedActionId?: string
    ): Promise<ToolExecutionReport> => {
      const validation = validateGeminiToolCall(rawToolName, rawArgs, providedActionId);
      if (!validation.valid || !validation.request) {
        return {
          actionId: providedActionId || `blocked_${Date.now()}`,
          actionType: rawToolName,
          success: false,
          verified: false,
          status: 'blocked',
          message: validation.blockedReason || 'Blocked by Zoni AI allowlist security policy.',
        };
      }

      const req = validation.request;
      const bridge = getNativeAndroidBridge();
      const lang = activeLanguageRef.current;

      // 1. Direct Communication Tools (WhatsApp, SMS, Call, Supported App Chats — NO routine confirmation; disambiguate ONLY on multiple matches)
      if (
        req.actionType === 'prepare_whatsapp_message' ||
        req.actionType === 'send_whatsapp_message' ||
        req.actionType === 'prepare_sms' ||
        req.actionType === 'call_contact' ||
        req.actionType === 'prepare_app_chat_message'
      ) {
        const recipient = String(req.arguments.recipient || '').trim();
        const messageText = String(req.arguments.message || '').trim();
        const rawAppName = String(req.arguments.app_name || '').trim();

        if (req.actionType === 'prepare_app_chat_message') {
          const normalizedApp = rawAppName.toLowerCase();
          if (!SUPPORTED_GENERIC_CHAT_APPS.has(normalizedApp)) {
            return {
              actionId: req.actionId,
              actionType: req.actionType,
              success: false,
              verified: true,
              status: 'unsupported_chat_app',
              message:
                lang === 'bn-BD'
                  ? `"${rawAppName || 'এই অ্যাপ'}"-এর জন্য যাচাইকৃত অটোমেটেড চ্যাট অ্যাডাপ্টার নেই। বর্তমানে WhatsApp, SMS, Telegram, Instagram ও Messenger সাপোর্টেড।`
                  : `Automated chat messaging is not supported for "${rawAppName || 'this app'}". Currently supported apps: WhatsApp, SMS, Telegram, Instagram, and Messenger.`,
              data: { failureReason: 'unsupported_chat_app', appName: rawAppName },
            };
          }
        }

        if (bridge?.executeTypedActionJson) {
          const nativeReport = executeTypedActionViaNativeBridge(
            req.actionType,
            req.arguments,
            req.actionId
          );
          if (nativeReport) {
            const rawCandidates = Array.isArray(nativeReport.data?.candidates)
              ? deduplicateContactCandidates(nativeReport.data.candidates)
              : [];
            const needsDisambiguation =
              (nativeReport.status === 'multiple_contacts' ||
                nativeReport.status === 'multiple_numbers') &&
              rawCandidates.length > 1;

            if (needsDisambiguation) {
              setPendingActionDraft({
                pendingActionId: nativeReport.pendingActionId || `disambig_${Date.now()}`,
                actionType:
                  req.actionType === 'send_whatsapp_message'
                    ? 'prepare_whatsapp_message'
                    : req.actionType,
                appName:
                  req.actionType === 'prepare_app_chat_message'
                    ? String(nativeReport.data?.appName || rawAppName || 'Telegram')
                    : undefined,
                recipientName: String(nativeReport.data?.recipient || nativeReport.data?.contactName || recipient),
                phoneNumber: '',
                messageText: String(nativeReport.data?.messageText || nativeReport.data?.message || messageText),
                candidates: rawCandidates,
                isNativePending: true,
                statusNote: nativeReport.message,
              });
            } else {
              setPendingActionDraft(null);
            }
            return nativeReport;
          }
        }

        // Web preview / PWA direct execution (NO routine confirmation cards, NEVER guess unknown phone numbers)
        setPendingActionDraft(null);
        const digitsOnly = recipient.replace(/[^\d+]/g, '');
        const isNumeric = digitsOnly.length >= 7;
        const displayRecipientName = String(req.arguments.recipient_name || recipient).trim() || recipient;
        const safeAppName = typeof rawAppName === 'string' ? rawAppName.trim() : '';
        const displayAppName =
          req.actionType === 'prepare_app_chat_message' && safeAppName
            ? safeAppName.charAt(0).toUpperCase() + safeAppName.slice(1).toLowerCase()
            : undefined;

        if (req.actionType === 'prepare_app_chat_message') {
          return {
            actionId: req.actionId,
            actionType: 'prepare_app_chat_message',
            success: false,
            verified: true,
            status: 'native_android_required',
            message:
              lang === 'bn-BD'
                ? `${displayAppName}-এ সরাসরি মেসেজ পাঠাতে Android APK ও Zoni Accessibility Service প্রয়োজন।`
                : `Direct ${displayAppName} messaging requires the installed Android APK with Zoni Accessibility Service enabled.`,
            data: { appName: displayAppName, contactName: displayRecipientName },
          };
        }

        if (!isNumeric) {
          return {
            actionId: req.actionId,
            actionType: req.actionType,
            success: false,
            verified: true,
            status: 'native_android_required',
            requiredPermissions: ['READ_CONTACTS'],
            message:
              lang === 'bn-BD'
                ? `"${recipient}" কন্টাক্টের ফোন নম্বর খুঁজে সরাসরি কাজ করতে Android APK (READ_CONTACTS পারমিশনসহ) প্রয়োজন, অথবা সরাসরি ফোন নম্বর বলুন।`
                : `Resolving saved contact "${recipient}" without guessing requires the installed Android APK with Contacts permission, or please provide the exact phone number.`,
            data: { recipient, failureReason: 'contacts_unavailable_in_web_preview' },
          };
        }

        if (req.actionType === 'call_contact') {
          executeAssistantActionDirectly({
            type: 'call',
            target: digitsOnly,
            label: `Call ${displayRecipientName}`,
          });
          return {
            actionId: req.actionId,
            actionType: 'call_contact',
            success: true,
            verified: true,
            status: 'dialer_opened',
            message:
              lang === 'bn-BD'
                ? `${displayRecipientName} (${digitsOnly})-এ কল করার জন্য ডায়ালার খোলা হয়েছে।`
                : `Opened dialer for ${displayRecipientName} (${digitsOnly}).`,
            data: { contactName: displayRecipientName, phoneNumber: digitsOnly },
          };
        }

        if (req.actionType === 'prepare_whatsapp_message' || req.actionType === 'send_whatsapp_message') {
          executeAssistantActionDirectly({
            type: 'whatsapp',
            target: digitsOnly,
            payload: messageText,
            label: `WhatsApp ${displayRecipientName}`,
          });
          return {
            actionId: req.actionId,
            actionType: req.actionType,
            target: displayRecipientName,
            success: true,
            verified: true,
            status: 'opened_whatsapp_draft_ready_to_send',
            executionStatus: 'opened_whatsapp_draft_ready_to_send',
            message:
              lang === 'bn-BD'
                ? `${displayRecipientName}-এর জন্য WhatsApp চ্যাট খুলে দেওয়া হয়েছে।`
                : `Opened WhatsApp chat for ${displayRecipientName}.`,
            data: { contactName: displayRecipientName, phoneNumber: digitsOnly, message: messageText },
          };
        }

        // prepare_sms in web preview
        executeAssistantActionDirectly({
          type: 'sms',
          target: digitsOnly,
          payload: messageText,
          label: `SMS ${displayRecipientName}`,
        });
        return {
          actionId: req.actionId,
          actionType: 'prepare_sms',
          success: true,
          verified: true,
          status: 'opened_sms_composer_ready_to_send',
          message:
            lang === 'bn-BD'
              ? `${displayRecipientName} (${digitsOnly})-এর জন্য SMS অ্যাপ খোলা হয়েছে।`
              : `Opened SMS composer for ${displayRecipientName} (${digitsOnly}).`,
          data: { contactName: displayRecipientName, phoneNumber: digitsOnly, message: messageText },
        };
      }

      // 2. Open App (with optional verified Accessibility search workflow e.g., YouTube search)
      if (req.actionType === 'open_app') {
        const appName = String(req.arguments.app_name || '').trim();
        const searchQuery = String(req.arguments.search_query || '').trim();

        if (bridge) {
          const launchRes = launchAppDetailedViaNativeBridge(appName);
          if (!launchRes || (launchRes.status !== 'launched' && !launchRes.success)) {
            return {
              actionId: req.actionId,
              actionType: 'open_app',
              success: false,
              verified: true,
              status: launchRes?.status || 'app_not_found',
              message:
                launchRes?.message ||
                (lang === 'bn-BD'
                  ? `"${appName}" অ্যাপটি আপনার ফোনে ইনস্টল করা নেই বা খোলা যায়নি।`
                  : `"${appName}" is not installed or could not be opened on this device.`),
            };
          }

          if (searchQuery) {
            const pkg = launchRes.packageName || '';
            const workflowReport = executeVerifiedWorkflowViaNativeBridge([
              { action: 'wait', durationMs: 900, expectedPackage: pkg },
              { action: 'tap', target: 'Search', expectedPackage: pkg },
              { action: 'wait', durationMs: 450, expectedPackage: pkg },
              { action: 'enter_text', target: 'Search', text: searchQuery, expectedPackage: pkg },
            ]);
            if (workflowReport) {
              return workflowReport;
            }
          }

          return {
            actionId: req.actionId,
            actionType: 'open_app',
            success: true,
            verified: true,
            status: 'launched',
            message: launchRes.message || `${appName} opened.`,
            data: { appLabel: launchRes.appLabel, packageName: launchRes.packageName },
          };
        }

        // Web preview honest behavior for open_app
        const lowerApp = appName.toLowerCase();
        if (searchQuery && (lowerApp.includes('youtube') || lowerApp.includes('ইউটিউব'))) {
          return {
            actionId: req.actionId,
            actionType: 'open_app',
            success: true,
            verified: true,
            status: 'web_workflow_info',
            message:
              lang === 'bn-BD'
                ? `YouTube-এ "${searchQuery}" খোঁজার ওয়ার্কফ্লো প্রস্তুত। সম্পূর্ণ ইন-অ্যাপ সার্চ অ্যাক্সেসিবিলিটি ওয়ার্কফ্লো ইনস্টল করা Android APK-তে কাজ করে (যেখানে YouTube খুলে Search বাটনে ট্যাপ করে "${searchQuery}" লেখা যাচাই করা হয়)।`
                : `YouTube search workflow for "${searchQuery}" is ready. Full verified in-app search runs inside the installed Android APK with Accessibility Service enabled.`,
          };
        }
        const pkg = resolveAndroidPackageForQuery(appName);
        return {
          actionId: req.actionId,
          actionType: 'open_app',
          success: Boolean(pkg),
          verified: false,
          status: pkg ? 'web_preview_limited' : 'app_not_found',
          message: pkg
            ? lang === 'bn-BD'
              ? `"${appName}" (${pkg}) শনাক্ত করা হয়েছে। সরাসরি অ্যাপ চালু করতে Zoni AI Android APK-তে চালান।`
              : `Resolved "${appName}" (${pkg}). Direct native app launching works inside the installed Android APK.`
            : lang === 'bn-BD'
            ? `"${appName}" অ্যাপটি ওয়েব প্রিভিউতে খুঁজে পাওয়া যায়নি — Android APK-তে ইনস্টলড অ্যাপ স্ক্যান করে চালু করা যায়।`
            : `Could not verify "${appName}" in web preview — installed app detection runs via Android PackageManager in the APK.`,
          data: pkg ? { packageName: pkg, intentUrl: buildAndroidIntentUrl(pkg) } : undefined,
        };
      }

      // 3. List Installed Apps
      if (req.actionType === 'list_installed_apps') {
        const apps = listInstalledAppsViaNativeBridge();
        if (apps) {
          const sample = apps
            .slice(0, 12)
            .map((a) => a.label)
            .join(', ');
          return {
            actionId: req.actionId,
            actionType: 'list_installed_apps',
            success: true,
            verified: true,
            status: 'listed',
            message:
              lang === 'bn-BD'
                ? `আপনার ফোনে ${apps.length}টি অ্যাপ পাওয়া গেছে। কিছু অ্যাপ: ${sample}${apps.length > 12 ? '...' : ''}।`
                : `Found ${apps.length} installed launchable apps on your device, including: ${sample}${apps.length > 12 ? '...' : ''}.`,
            data: { count: apps.length, apps: apps.slice(0, 30) },
          };
        }
        return {
          actionId: req.actionId,
          actionType: 'list_installed_apps',
          success: false,
          verified: true,
          status: 'native_android_required',
          message:
            lang === 'bn-BD'
              ? 'ইনস্টলড অ্যাপ তালিকা Android PackageManager থেকে শুধুমাত্র Android APK-তে পাওয়া যায়।'
              : 'Installed app discovery uses Android PackageManager inside the native Android APK.',
        };
      }

      // 4. Read Visible Screen (Direct BYOK Gemini Vision or Server Fallback)
      if (req.actionType === 'read_visible_screen') {
        const snap = captureNativeScreenSnapshot();
        const visibleText =
          snap.visibleText ||
          (typeof document !== 'undefined' ? document.body?.innerText?.slice(0, 1800) || '' : '');
        const question = String(req.arguments.question || '').trim();
        const userApiKey = getGeminiApiKeyForRequest();

        try {
          let explanation = '';
          if (userApiKey) {
            explanation = await analyzeScreenDirectGemini({
              apiKey: userApiKey,
              imageBase64: snap.imageBase64,
              visibleText,
              question,
              lang,
              affectionName: selectedAffectionNameRef.current,
              preferredModel: preferredChatModelRef.current,
            });
          } else if (serverManagedAvailableRef.current) {
            const res = await fetch(buildServerApiUrl('/api/screen/analyze'), {
              method: 'POST',
              headers: buildBackendAuthHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({
                imageBase64: snap.imageBase64,
                visibleText,
                question,
                lang,
                affectionName: selectedAffectionNameRef.current,
              }),
            });
            const rawText = await res.text();
            const data =
              rawText && !/^\s*<!doctype|^\s*<html/i.test(rawText)
                ? (() => {
                    try {
                      return JSON.parse(rawText);
                    } catch {
                      return {};
                    }
                  })()
                : {};
            if (!res.ok) {
              throw new Error(data?.error || `Screen analysis failed (HTTP ${res.status}).`);
            }
            explanation =
              typeof data?.explanation === 'string' && data.explanation.trim()
                ? data.explanation.trim()
                : 'Screen analyzed.';
          } else {
            return {
              actionId: req.actionId,
              actionType: 'read_visible_screen',
              success: false,
              verified: false,
              status: 'gemini_key_missing',
              message:
                getGeminiConfigError(typeof window !== 'undefined' ? window : undefined, lang) ||
                'Enter your own Gemini API Key in Setup or Settings.',
            };
          }

          return {
            actionId: req.actionId,
            actionType: 'read_visible_screen',
            success: true,
            verified: true,
            status: 'screen_read',
            message: explanation || 'Screen analyzed.',
          };
        } catch (err: any) {
          return {
            actionId: req.actionId,
            actionType: 'read_visible_screen',
            success: false,
            verified: false,
            status: 'failed',
            message:
              sanitizeGeminiSecret(err, userApiKey) || 'Could not analyze the current screen.',
          };
        }
      }

      // 5. All other native Android tools — delegate first to typed native bridge
      if (bridge?.executeTypedActionJson) {
        const nativeRes = executeTypedActionViaNativeBridge(
          req.actionType,
          req.arguments,
          req.actionId
        );
        if (nativeRes) {
          // If WhatsApp contact click found multiple matching visible contacts, surface the disambiguation picker
          const rawCandidates = Array.isArray(nativeRes.data?.candidates)
            ? nativeRes.data.candidates
            : [];
          if (
            (req.actionType === 'click_whatsapp_contact' || req.actionType === 'open_whatsapp_chat') &&
            (nativeRes.status === 'multiple_contacts' || nativeRes.status === 'multiple_numbers') &&
            rawCandidates.length > 1
          ) {
            setPendingActionDraft({
              pendingActionId: nativeRes.pendingActionId || `wa_disambig_${Date.now()}`,
              actionType: 'prepare_whatsapp_message',
              recipientName: String(nativeRes.data?.recipient || nativeRes.target || ''),
              phoneNumber: '',
              messageText: '',
              candidates: rawCandidates,
              isNativePending: true,
              statusNote: nativeRes.message,
            });
          }
          return nativeRes;
        }
      }

      // 6. Specific Web/PWA fallbacks for remaining allowlisted tools
      switch (req.actionType) {
        case 'flashlight_control': {
          const enable = Boolean(req.arguments.enable);
          toggleFlashlight(enable);
          return {
            actionId: req.actionId,
            actionType: 'flashlight_control',
            success: true,
            verified: true,
            status: enable ? 'torch_on' : 'torch_off',
            message:
              lang === 'bn-BD'
                ? enable
                  ? 'টর্চ লাইট জ্বালানো হয়েছে।'
                  : 'টর্চ লাইট বন্ধ করা হয়েছে।'
                : enable
                ? 'Flashlight turned on.'
                : 'Flashlight turned off.',
          };
        }
        case 'smart_socket_control': {
          const action = String(req.arguments.action || 'on').toLowerCase() === 'off' ? 'off' : 'on';
          const target = String(req.arguments.target || '').trim();
          const room = String(req.arguments.room || '').trim();
          const allDevices = Boolean(req.arguments.all ?? req.arguments.all_devices);
          try {
            const resp = await fetch(buildServerApiUrl('/api/iot/control'), {
              method: 'POST',
              headers: buildBackendAuthHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({
                action,
                target,
                room,
                allDevices,
                lang,
                affectionName: selectedAffectionNameRef.current || 'Boss',
              }),
            });
            const data = await resp.json().catch(() => ({}));
            const outcome = data?.result;
            const spoken =
              typeof data?.spokenReply === 'string' && data.spokenReply.trim()
                ? data.spokenReply.trim()
                : typeof outcome?.message === 'string' && outcome.message.trim()
                ? outcome.message.trim()
                : lang === 'bn-BD'
                ? 'স্মার্ট লাইট সকেট কনফিগার করা নেই। Settings-এ গিয়ে স্মার্ট হোম হাব যুক্ত করুন।'
                : 'Smart light socket is not configured. Open Settings to connect a real smart-home hub.';
            return {
              actionId: req.actionId,
              actionType: 'smart_socket_control',
              target: target || room || (allDevices ? 'all' : ''),
              success: Boolean(outcome?.success && outcome?.verified),
              verified: Boolean(outcome?.verified),
              status: String(outcome?.status || (resp.ok ? 'completed' : 'failed')),
              message: spoken,
              data: typeof data === 'object' && data ? data : undefined,
            };
          } catch {
            return {
              actionId: req.actionId,
              actionType: 'smart_socket_control',
              target: target || room,
              success: false,
              verified: false,
              status: 'unreachable',
              message:
                lang === 'bn-BD'
                  ? 'স্মার্ট সকেট সার্ভারে সংযোগ করা যায়নি। নেটওয়ার্ক ও সেটআপ পরীক্ষা করুন।'
                  : 'Could not reach the Smart Socket service. Check your network and Smart Socket setup.',
            };
          }
        }
        case 'smart_socket_status': {
          const target = String(req.arguments.target || '').trim();
          const room = String(req.arguments.room || '').trim();
          const allDevices = Boolean(req.arguments.all ?? req.arguments.all_devices) || (!target && !room);
          try {
            const params = new URLSearchParams();
            if (target) params.set('target', target);
            if (room) params.set('room', room);
            if (allDevices) params.set('allDevices', 'true');
            params.set('lang', lang);
            params.set('affectionName', selectedAffectionNameRef.current || 'Boss');
            const resp = await fetch(buildServerApiUrl(`/api/iot/status?${params.toString()}`), {
              method: 'GET',
              headers: buildBackendAuthHeaders({ Accept: 'application/json' }),
            });
            const data = await resp.json().catch(() => ({}));
            const outcome = data?.result;
            const spoken =
              typeof data?.spokenReply === 'string' && data.spokenReply.trim()
                ? data.spokenReply.trim()
                : typeof outcome?.message === 'string' && outcome.message.trim()
                ? outcome.message.trim()
                : lang === 'bn-BD'
                ? 'স্মার্ট সকেট স্ট্যাটাস পাওয়া যায়নি।'
                : 'Could not retrieve Smart Socket status.';
            return {
              actionId: req.actionId,
              actionType: 'smart_socket_status',
              target: target || room || 'all',
              success: Boolean(outcome?.success),
              verified: Boolean(outcome?.verified),
              status: String(outcome?.status || (resp.ok ? 'status_checked' : 'failed')),
              message: spoken,
              data: typeof data === 'object' && data ? data : undefined,
            };
          } catch {
            return {
              actionId: req.actionId,
              actionType: 'smart_socket_status',
              success: false,
              verified: false,
              status: 'unreachable',
              message:
                lang === 'bn-BD'
                  ? 'স্মার্ট সকেট স্ট্যাটাস চেক করা যায়নি।'
                  : 'Could not check Smart Socket status.',
            };
          }
        }
        case 'smart_socket_discover': {
          try {
            const resp = await fetch(buildServerApiUrl('/api/iot/discover'), {
              method: 'POST',
              headers: buildBackendAuthHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({ lang }),
            });
            const data = await resp.json().catch(() => ({}));
            const outcome = data?.result;
            return {
              actionId: req.actionId,
              actionType: 'smart_socket_discover',
              success: Boolean(outcome?.success),
              verified: Boolean(outcome?.verified),
              status: String(outcome?.status || (resp.ok ? 'discovered' : 'failed')),
              message:
                typeof outcome?.message === 'string' && outcome.message.trim()
                  ? outcome.message.trim()
                  : lang === 'bn-BD'
                  ? 'স্মার্ট সকেট খোঁজা সম্ভব হয়নি। Settings-এ গিয়ে হাব কনফিগার করুন।'
                  : 'Smart Socket discovery requires a configured smart-home hub in Settings.',
              data: typeof data === 'object' && data ? data : undefined,
            };
          } catch {
            return {
              actionId: req.actionId,
              actionType: 'smart_socket_discover',
              success: false,
              verified: false,
              status: 'unreachable',
              message:
                lang === 'bn-BD'
                  ? 'স্মার্ট সকেট ডিসকভারি সার্ভারে সংযোগ করা যায়নি।'
                  : 'Could not reach the Smart Socket discovery service.',
            };
          }
        }
        case 'read_notifications': {
          const list = getRecentNativeNotifications();
          const waOnly = Boolean(req.arguments.whatsapp_only);
          const filtered = waOnly ? list.filter((n) => n.isWhatsApp) : list;
          return {
            actionId: req.actionId,
            actionType: 'read_notifications',
            success: filtered.length > 0,
            verified: true,
            status: filtered.length > 0 ? 'read' : 'permission_missing',
            requiredPermissions: ['NOTIFICATION_LISTENER'],
            message:
              filtered.length === 0
                ? lang === 'bn-BD'
                  ? 'কোনো নতুন নোটিফিকেশন পাওয়া যায়নি বা Android Notification Access চালু করা নেই।'
                  : 'No recent notifications available or Android Notification Access is not enabled.'
                : filtered
                    .slice(0, 4)
                    .map((n) => `${n.appName} (${n.title}): ${n.text}`)
                    .join(' | '),
          };
        }
        case 'click_youtube_video':
        case 'click_youtube_search_result':
        case 'click_visible_element':
        case 'click_whatsapp_contact':
        case 'open_whatsapp_chat':
        case 'type_whatsapp_message':
        case 'verify_whatsapp_send': {
          const targetLabel = String(
            req.arguments.contact_name ||
              req.arguments.target ||
              req.arguments.query ||
              req.arguments.recipient ||
              ''
          );
          return {
            actionId: req.actionId,
            actionType: req.actionType,
            target: targetLabel,
            success: false,
            verified: true,
            status: 'permission_missing',
            executionStatus: 'permission_missing',
            failureReason: 'accessibility_service_disabled',
            requiredPermissions: ['ACCESSIBILITY_SERVICE'],
            message:
              lang === 'bn-BD'
                ? 'YouTube ভিডিও ক্লিক ও WhatsApp কন্টাক্ট/মেসেজ অটোমেশনের জন্য Android APK-তে Zoni Accessibility Service চালু করতে হবে।'
                : 'YouTube video clicking and WhatsApp smart contact/message automation require the installed Android APK with Zoni Accessibility Service enabled.',
          };
        }
        case 'scroll_screen':
        case 'go_home':
        case 'go_back':
        case 'tap_visible_element':
        case 'enter_text_in_visible_field': {
          const cmd =
            req.actionType === 'scroll_screen'
              ? req.arguments.direction === 'up'
                ? 'scroll_up'
                : 'scroll_down'
              : req.actionType === 'go_home'
              ? 'home'
              : req.actionType === 'go_back'
              ? 'back'
              : req.actionType === 'tap_visible_element'
              ? `tap:${req.arguments.element_text}`
              : `enter:${req.arguments.field_hint || ''}:${req.arguments.text}`;
          const detailed = performNativeAccessibilityDetailed(cmd);
          if (detailed) return detailed;
          return {
            actionId: req.actionId,
            actionType: req.actionType,
            success: false,
            verified: true,
            status: 'permission_missing',
            requiredPermissions: ['ACCESSIBILITY_SERVICE'],
            message:
              lang === 'bn-BD'
                ? 'স্ক্রিন কন্ট্রোল ও স্ক্রল করার জন্য Android APK-তে Zoni Accessibility Service চালু করতে হবে।'
                : 'Enable Zoni Accessibility Service in the Android APK to perform screen touch, scroll, or navigation actions.',
          };
        }
        case 'open_system_settings': {
          const target = String(req.arguments.target || 'main');
          if (target === 'default_assistant') {
            requestDefaultDigitalAssistantViaNativeBridge();
          }
          return {
            actionId: req.actionId,
            actionType: 'open_system_settings',
            success: false,
            verified: true,
            status: 'native_android_required',
            message:
              lang === 'bn-BD'
                ? `ফোনের "${target}" সেটিংস সরাসরি খুলতে Android APK-তে Zoni AI ব্যবহার করুন।`
                : `Opening Android "${target}" settings directly works inside the installed Android APK.`,
          };
        }
        case 'request_permission': {
          setIsPermissionsModalOpen(true);
          return {
            actionId: req.actionId,
            actionType: 'request_permission',
            success: true,
            verified: true,
            status: 'opened_setup',
            message:
              lang === 'bn-BD'
                ? 'পারমিশন সেটআপ উইজার্ড খুলে দেওয়া হয়েছে।'
                : 'Opened the Zoni AI Permissions Setup wizard.',
          };
        }
        case 'camera_open': {
          const ok = openNativeCamera();
          return {
            actionId: req.actionId,
            actionType: 'camera_open',
            success: ok,
            verified: true,
            status: ok ? 'camera_opened' : 'native_android_required',
            message: ok
              ? lang === 'bn-BD'
                ? 'ক্যামেরা চালু করা হয়েছে।'
                : 'Opened your Android camera.'
              : 'Camera launch requires the native Android APK.',
          };
        }
        case 'volume_control': {
          const volAction = String(req.arguments.action || 'status') as any;
          const volPercent =
            req.arguments.percent !== undefined && req.arguments.percent !== null && req.arguments.percent !== ''
              ? Number(req.arguments.percent)
              : undefined;
          const volStream = req.arguments.stream ? (String(req.arguments.stream) as any) : undefined;
          const volRes = adjustNativeVolume(volAction, {
            percent: Number.isFinite(volPercent) ? volPercent : undefined,
            stream: volStream,
          });
          return {
            actionId: req.actionId,
            actionType: 'volume_control',
            success: volRes.success,
            verified: Boolean(volRes.verified ?? volRes.success),
            status: volRes.success ? 'volume_updated' : 'native_android_required',
            message: volRes.message,
            data: volRes as unknown as Record<string, unknown>,
          };
        }
        case 'battery_status': {
          executeAssistantActionDirectly({ type: 'battery', label: 'Check Battery' });
          return {
            actionId: req.actionId,
            actionType: 'battery_status',
            success: true,
            verified: true,
            status: 'battery_checked',
            message:
              lang === 'bn-BD'
                ? 'ডিভাইসের ব্যাটারি স্ট্যাটাস চেক করা হয়েছে।'
                : 'Checked device battery status.',
          };
        }
        case 'create_reminder': {
          const note = String(req.arguments.note || '').trim();
          sendSystemNotification('Zoni AI Reminder', note);
          return {
            actionId: req.actionId,
            actionType: 'create_reminder',
            success: true,
            verified: true,
            status: 'reminder_created',
            message:
              lang === 'bn-BD'
                ? `রিমাইন্ডার সেট করা হয়েছে: "${note}"`
                : `Reminder created: "${note}"`,
          };
        }
        case 'search_web': {
          const q = String(req.arguments.query || '').trim();
          return {
            actionId: req.actionId,
            actionType: 'search_web',
            success: Boolean(q),
            verified: true,
            status: q ? 'executed' : 'missing_argument',
            message:
              lang === 'bn-BD'
                ? `"${q}" ওয়েব সার্চের জন্য প্রস্তুত।`
                : `Web search ready for "${q}".`,
            data: { query: q },
          };
        }
        case 'search_youtube': {
          const q = String(req.arguments.query || '').trim();
          return {
            actionId: req.actionId,
            actionType: 'search_youtube',
            success: Boolean(q),
            verified: true,
            status: q ? 'executed' : 'missing_argument',
            message:
              lang === 'bn-BD'
                ? `ইউটিউবে "${q}" খোঁজার অনুরোধ প্রস্তুত। পূর্ণ অটোমেশন Android APK-তে চলে।`
                : `YouTube search prepared for "${q}". Full app launch runs inside the Android APK.`,
            data: { query: q },
          };
        }
        case 'search_installed_app': {
          const appName = String(req.arguments.app_name || '').trim();
          const apps = listInstalledAppsViaNativeBridge();
          if (apps) {
            const matched = apps.filter(
              (a) =>
                a.label.toLowerCase().includes(appName.toLowerCase()) ||
                a.packageName.toLowerCase().includes(appName.toLowerCase())
            );
            return {
              actionId: req.actionId,
              actionType: 'search_installed_app',
              success: matched.length > 0,
              verified: true,
              status: matched.length > 0 ? 'found' : 'app_not_found',
              message:
                matched.length > 0
                  ? lang === 'bn-BD'
                    ? `"${appName}" মিলেছে: ${matched.map((m) => m.label).join(', ')}।`
                    : `Found installed app(s): ${matched.map((m) => m.label).join(', ')}.`
                  : lang === 'bn-BD'
                  ? `আপনার ফোনে "${appName}" অ্যাপটি ইনস্টল করা পাওয়া যায়নি।`
                  : `Could not find "${appName}" installed on this device.`,
              data: { matches: matched },
            };
          }
          return {
            actionId: req.actionId,
            actionType: 'search_installed_app',
            success: false,
            verified: true,
            status: 'native_android_required',
            message:
              lang === 'bn-BD'
                ? 'ইনস্টলড অ্যাপ যাচাইকরণ Android APK-তে PackageManager দিয়ে কাজ করে।'
                : 'Installed app lookup requires the native Android APK.',
          };
        }
        case 'answer_incoming_call':
        case 'reject_incoming_call':
        case 'end_active_call': {
          const callActionResult =
            req.actionType === 'answer_incoming_call'
              ? answerNativeIncomingCall()
              : req.actionType === 'reject_incoming_call'
              ? rejectNativeIncomingCall()
              : endNativeActiveCall();

          const freshCallStatus = getNativeIncomingCallStatus();
          if (freshCallStatus) {
            setIncomingCallStatus(freshCallStatus);
          }

          if (callActionResult.status !== 'native_bridge_unavailable') {
            return {
              actionId: req.actionId,
              actionType: req.actionType,
              success: callActionResult.success,
              verified: callActionResult.verified,
              status: callActionResult.status,
              message: callActionResult.message,
              requiredPermissions: callActionResult.missingPermissions,
              data: {
                callState: callActionResult.resultingCallState,
                requiresDefaultDialer: Boolean(callActionResult.requiresDialerRole),
              },
            };
          }

          return {
            actionId: req.actionId,
            actionType: req.actionType,
            success: false,
            verified: true,
            status: 'native_android_required',
            message:
              lang === 'bn-BD'
                ? 'ইনকামিং বা সক্রিয় ফোন কল নিয়ন্ত্রণ করতে ইনস্টল করা Android APK ও Telecom পারমিশন প্রয়োজন।'
                : lang === 'hi-IN'
                ? 'इनकमिंग या सक्रिय कॉल नियंत्रित करने के लिए इंस्टॉल किया गया Android APK और Telecom अनुमति आवश्यक है।'
                : 'Controlling incoming or active phone calls requires the installed Android APK with Telecom permissions.',
          };
        }
        case 'cancel_current_task': {
          const currentDraft = pendingActionDraftRef.current;
          if (currentDraft) {
            if (currentDraft.isNativePending) {
              cancelPendingActionViaNativeBridge(currentDraft.pendingActionId);
            }
            setPendingActionDraft(null);
          }
          stopAllSpeechPlayback('cancel_current_task');
          setAssistantState('idle');
          return {
            actionId: req.actionId,
            actionType: 'cancel_current_task',
            success: true,
            verified: true,
            status: 'cancelled',
            message:
              lang === 'bn-BD'
                ? 'বর্তমান কাজ ও অপেক্ষমাণ ড্রাফট বাতিল করা হয়েছে।'
                : 'Cancelled the current task and any pending draft.',
          };
        }
        case 'get_weather': {
          const cityArg = String(req.arguments.city || req.arguments.location || '').trim();
          const rawScope = String(req.arguments.scope || 'today').trim().toLowerCase();
          const scopeArg: 'today' | 'tomorrow' | 'seven_days' | 'temperature' | 'umbrella' =
            rawScope === 'week' || rawScope === 'seven_days'
              ? 'seven_days'
              : rawScope === 'rain' || rawScope === 'umbrella'
              ? 'umbrella'
              : rawScope === 'tomorrow'
              ? 'tomorrow'
              : rawScope === 'temperature'
              ? 'temperature'
              : 'today';
          try {
            const params = new URLSearchParams();
            if (cityArg) params.set('city', cityArg);
            params.set('lang', lang);
            const res = await fetch(buildServerApiUrl(`/api/weather?${params.toString()}`), {
              headers: buildBackendAuthHeaders({ Accept: 'application/json' }),
            });
            const data = await res.json().catch(() => null);
            if (res.ok && data?.report) {
              const report = data.report as LiveWeatherReport;
              setLatestWeatherReport(report);
              const spokenSummary = formatWeatherVoiceReply(report, scopeArg, lang);
              return {
                actionId: req.actionId,
                actionType: 'get_weather',
                success: true,
                verified: true,
                status: 'executed',
                message: spokenSummary,
                data: { location: report.locationName, temperatureC: report.current.temperatureC },
              };
            }
          } catch {
            // fall through to honest failure below
          }
          return {
            actionId: req.actionId,
            actionType: 'get_weather',
            success: false,
            verified: true,
            status: 'weather_unavailable',
            message:
              lang === 'bn-BD'
                ? 'এই মুহূর্তে লাইভ আবহাওয়া তথ্য আনা যায়নি। Weather বাটনে ট্যাপ করে আবার চেষ্টা করুন।'
                : 'Live weather data could not be fetched right now. Tap Weather to retry.',
          };
        }
        case 'capture_screenshot':
        case 'analyze_screen': {
          const snap = captureNativeScreenSnapshot();
          if (snap?.imageBase64) setScreenshotInitialBase64(snap.imageBase64);
          if (snap?.visibleText) setScreenshotInitialText(snap.visibleText);
          setIsScreenshotModalOpen(true);
          return {
            actionId: req.actionId,
            actionType: req.actionType,
            success: true,
            verified: true,
            status: 'opened_screenshot_modal',
            message:
              lang === 'bn-BD'
                ? 'স্ক্রিনশট ও ভিশন বিশ্লেষণ প্যানেল খোলা হয়েছে।'
                : 'Opened the Screenshot & Vision Analysis panel.',
          };
        }
        case 'whatsapp_delete_message':
        case 'whatsapp_delete_chat': {
          return {
            actionId: req.actionId,
            actionType: req.actionType,
            success: false,
            verified: true,
            status: 'native_android_required',
            message:
              lang === 'bn-BD'
                ? 'WhatsApp মেসেজ বা চ্যাট ডিলিট করার জন্য Android APK, Accessibility Service এবং আপনার স্পষ্ট নিশ্চিতকরণ প্রয়োজন।'
                : 'Deleting a WhatsApp message or conversation requires the installed Android APK, Accessibility Service, and your explicit confirmation.',
          };
        }
        default:
          return {
            actionId: req.actionId,
            actionType: req.actionType,
            success: false,
            verified: true,
            status: 'native_android_required',
            message:
              lang === 'bn-BD'
                ? `এই ফিচারটি (${req.actionType}) সম্পূর্ণভাবে Android APK-তে কাজ করে।`
                : `This action (${req.actionType}) requires the installed Android APK.`,
          };
      }
    },
    []
  );

  // Direct Execution Handler when user selects an exact contact from a multiple-match disambiguation list
  const handleApprovePendingAction = useCallback(
    async (options: {
      pendingActionId: string;
      recipientName: string;
      phoneNumber: string;
      messageText: string;
      useNotificationReply: boolean;
    }) => {
      const currentDraft = pendingActionDraftRef.current;
      if (!currentDraft) return;
      const lang = activeLanguageRef.current;
      const name = selectedAffectionNameRef.current;

      setPendingActionDraft(null);

      const directArgs: Record<string, unknown> = {
        recipient: options.phoneNumber || options.recipientName,
        recipient_name: options.recipientName,
      };
      if (currentDraft.actionType !== 'call_contact') {
        directArgs.message = options.messageText;
      }
      if (currentDraft.actionType === 'prepare_app_chat_message' && currentDraft.appName) {
        directArgs.app_name = currentDraft.appName;
      }

      const report = await executeValidatedAssistantTool(
        currentDraft.actionType,
        directArgs,
        `disambig_exec_${Date.now()}`
      );

      recordActionDiagnostic(
        'deterministic_native',
        currentDraft.actionType,
        currentDraft.appName ? { app_name: currentDraft.appName } : {},
        report
      );

      const honestReply = formatLocalizedActionOutcome(report, lang, name);
      setMessages((prev) => [
        ...prev,
        {
          id: `disambig-res-${Date.now()}`,
          role: 'assistant',
          text: honestReply,
          timestamp: new Date(),
          lang,
        },
      ]);
      setLatestTranscript(honestReply);
      setAssistantState('idle');
    },
    [executeValidatedAssistantTool, recordActionDiagnostic]
  );

  // Explicit User Cancellation Handler for Pending Drafts
  const handleCancelPendingAction = useCallback((pendingActionId: string) => {
    const currentDraft = pendingActionDraftRef.current;
    if (currentDraft?.isNativePending) {
      cancelPendingActionViaNativeBridge(pendingActionId);
    }
    setPendingActionDraft(null);
    const lang = activeLanguageRef.current;
    const name = selectedAffectionNameRef.current;
    const cancelReply = formatLocalizedActionOutcome(
      {
        actionId: pendingActionId,
        actionType: currentDraft?.actionType || 'pending_action',
        success: true,
        verified: true,
        status: 'cancelled',
        message: 'Cancelled by user.',
      },
      lang,
      name
    );
    setMessages((prev) => [
      ...prev,
      {
        id: `cancel-res-${Date.now()}`,
        role: 'assistant',
        text: cancelReply,
        timestamp: new Date(),
        lang,
      },
    ]);
    setLatestTranscript(cancelReply);
    setAssistantState('idle');
  }, []);

  // Reliable Gemini REST Chat: Direct BYOK Google Gemini (when user key is saved) OR Managed Server Fallback (/api/chat)
  const sendViaHttpChatFallback = useCallback(
    async (
      cleanText: string,
      clientMsgId: string,
      historySnapshot: Array<{ role: 'user' | 'assistant'; text: string }>
    ) => {
      clearTurnTimeout();
      const pending = pendingChatFallbackRef.current;
      if (pending && pending.clientMsgId === clientMsgId) {
        if (pending.answered || pending.fallbackStarted) return;
        pending.fallbackStarted = true;
      }

      const userApiKey = getGeminiApiKeyForRequest();

      try {
        let serverToolCalls: ValidatedActionRequest[] = [];
        let finalReply = '';

        if (userApiKey) {
          const compactMemory = getCompactLocalMemoryContext(cleanText);
          const streamMsgId = `${clientMsgId}-http-reply`;
          const canStreamTts =
            !voiceMutedRef.current && (isLiveActiveRef.current || voiceAutoPlayRef.current);
          const ttsQueue = canStreamTts ? getStreamingTtsQueue() : null;
          const turnStartMs =
            typeof performance !== 'undefined' && typeof performance.now === 'function'
              ? performance.now()
              : Date.now();
          if (ttsQueue) {
            ttsQueue.beginTurn(turnStartMs);
          }

          if (activeStreamAbortRef.current) {
            try {
              activeStreamAbortRef.current.abort();
            } catch {
              // ignore
            }
          }
          const streamAbort = new AbortController();
          activeStreamAbortRef.current = streamAbort;
          voiceLatencyTrackerRef.current.beginTurn();
          voiceLatencyTrackerRef.current.markStageStart('voice_response');

          const directRes = await streamDirectGeminiChat({
            apiKey: userApiKey,
            message: cleanText,
            history: historySnapshot,
            mode: activeModeRef.current,
            selectedAffectionName: selectedAffectionNameRef.current,
            lang: activeLanguageRef.current,
            preferredModel: preferredChatModelRef.current,
            memoryContext: compactMemory || undefined,
            strictAnswerMode: strictAnswerModeRef.current,
            signal: streamAbort.signal,
            onFirstToken: (latencyMs) => {
              voiceLatencyTrackerRef.current.recordStageDurationMs('gemini_first_token', latencyMs);
            },
            onTextDelta: (_delta, fullText) => {
              if (isUnmountedRef.current) return;
              const cleanPartial = fullText.replace(/\[ACTION:[^\]]+\]/gi, '').trim();
              if (!cleanPartial) return;
              setLatestTranscript(cleanPartial);
              setMessages((prev) => {
                const idx = prev.findIndex((m) => m.id === streamMsgId);
                if (idx >= 0) {
                  const copy = prev.slice();
                  copy[idx] = { ...copy[idx], text: cleanPartial };
                  return copy;
                }
                return [
                  ...prev,
                  {
                    id: streamMsgId,
                    role: 'assistant',
                    text: cleanPartial,
                    timestamp: new Date(),
                    lang: activeLanguageRef.current,
                  },
                ];
              });
            },
            onSentenceSegment: (segment) => {
              if (ttsQueue && !streamAbort.signal.aborted) {
                ttsQueue.enqueue(segment);
              }
            },
          });
          if (activeStreamAbortRef.current === streamAbort) {
            activeStreamAbortRef.current = null;
          }
          serverToolCalls = directRes.toolCalls;
          finalReply = directRes.reply.trim();
          if (serverToolCalls.length > 0 && ttsQueue) {
            ttsQueue.interrupt();
          }
        } else if (serverManagedAvailableRef.current) {
          const res = await fetch(buildServerApiUrl('/api/chat'), {
            method: 'POST',
            headers: buildBackendAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              message: cleanText,
              history: historySnapshot,
              mode: activeModeRef.current,
              selectedAffectionName: selectedAffectionNameRef.current,
              nickname: selectedAffectionNameRef.current,
              lang: activeLanguageRef.current,
              strictAnswerMode: strictAnswerModeRef.current,
            }),
          });
          const rawText = await res.text();
          if (/^\s*<!doctype|^\s*<html/i.test(rawText)) {
            serverManagedAvailableRef.current = false;
            const err: any = new Error(
              getGeminiConfigError(
                typeof window !== 'undefined' ? window : undefined,
                activeLanguageRef.current
              ) || 'Enter your own Gemini API Key in Setup or Settings.'
            );
            err.code = 'GEMINI_KEY_MISSING';
            throw err;
          }
          const data = (() => {
            try {
              return rawText ? JSON.parse(rawText) : {};
            } catch {
              return {};
            }
          })();
          if (!res.ok) {
            const err = new Error(data?.error || `Server chat returned HTTP ${res.status}.`);
            (err as any).code = data?.code;
            throw err;
          }
          serverToolCalls = Array.isArray(data.toolCalls) ? data.toolCalls : [];
          finalReply = typeof data.reply === 'string' ? data.reply.trim() : '';
        } else {
          const err: any = new Error(
            getGeminiConfigError(
              typeof window !== 'undefined' ? window : undefined,
              activeLanguageRef.current
            ) || 'Enter your own Gemini API Key in Setup or Settings.'
          );
          err.code = 'GEMINI_KEY_MISSING';
          throw err;
        }

        if (serverToolCalls.length > 0) {
          const toolResults: ToolExecutionReport[] = [];
          for (const call of serverToolCalls) {
            recentActionDeduplicatorRef.current.markExecuted(call.actionType, call.arguments);
            const result = await executeValidatedAssistantTool(
              call.actionType,
              call.arguments,
              call.actionId
            );
            recordActionDiagnostic('http_chat', call.actionType, call.arguments, result);
            toolResults.push(result);
          }

          const needsContactDisambiguation = toolResults.some(
            (r) => r.status === 'multiple_contacts' || r.status === 'multiple_numbers'
          );
          if (needsContactDisambiguation) {
            finalReply = toolResults
              .map((r) =>
                formatLocalizedActionOutcome(
                  r,
                  activeLanguageRef.current,
                  selectedAffectionNameRef.current
                )
              )
              .join(' ');
          } else {
            // Feed verified execution results back to Gemini for an accurate localized reply
            try {
              if (userApiKey) {
                const fbReply = await sendDirectGeminiToolFeedback({
                  apiKey: userApiKey,
                  originalMessage: cleanText,
                  toolResults,
                  mode: activeModeRef.current,
                  selectedAffectionName: selectedAffectionNameRef.current,
                  lang: activeLanguageRef.current,
                  preferredModel: preferredChatModelRef.current,
                  strictAnswerMode: strictAnswerModeRef.current,
                });
                if (fbReply && fbReply.trim()) {
                  finalReply = fbReply.trim();
                } else {
                  throw new Error('Tool feedback unavailable');
                }
              } else {
                const fbRes = await fetch(buildServerApiUrl('/api/chat/tool-result'), {
                  method: 'POST',
                  headers: buildBackendAuthHeaders({ 'Content-Type': 'application/json' }),
                  body: JSON.stringify({
                    originalMessage: cleanText,
                    toolResults,
                    mode: activeModeRef.current,
                    selectedAffectionName: selectedAffectionNameRef.current,
                    nickname: selectedAffectionNameRef.current,
                    lang: activeLanguageRef.current,
                    strictAnswerMode: strictAnswerModeRef.current,
                  }),
                });
                const fbData = await fbRes.json().catch(() => ({}));
                if (fbRes.ok && typeof fbData?.reply === 'string' && fbData.reply.trim()) {
                  finalReply = fbData.reply.trim();
                } else {
                  throw new Error(fbData?.error || 'Tool feedback unavailable');
                }
              }
            } catch {
              finalReply = toolResults
                .map((r) =>
                  formatLocalizedActionOutcome(
                    r,
                    activeLanguageRef.current,
                    selectedAffectionNameRef.current
                  )
                )
                .join(' ');
            }
          }
        } else {
          if (!finalReply) {
            throw new Error('Empty response returned by Gemini AI.');
          }
          const { cleanText: replyClean, action } = extractActionTagFromText(finalReply);
          if (action) {
            executeAssistantActionDirectly(action);
          }
          finalReply = replyClean || finalReply;
        }

        if (pendingChatFallbackRef.current?.clientMsgId === clientMsgId) {
          pendingChatFallbackRef.current.answered = true;
        }

        setMessages((prev) => {
          const existingIdx = prev.findIndex((m) => m.id === `${clientMsgId}-http-reply`);
          if (existingIdx >= 0) {
            const copy = prev.slice();
            copy[existingIdx] = { ...copy[existingIdx], text: finalReply };
            return copy;
          }
          return [
            ...prev,
            {
              id: `${clientMsgId}-http-reply`,
              role: 'assistant',
              text: finalReply,
              timestamp: new Date(),
              lang: activeLanguageRef.current,
            },
          ];
        });
        setLatestTranscript(finalReply);
        setVitals((prev) => ({
          ...prev,
          totalInteractions: prev.totalInteractions + 1,
          affectionLevel: Math.min(100, prev.affectionLevel + 1),
        }));
        if (!liveNonRetryableErrorRef.current) {
          setConnectionError(null);
        }
        voiceLatencyTrackerRef.current.finishTurn(false);
        if (!streamingTtsQueueRef.current?.isActive()) {
          setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
        }
      } catch (err: any) {
        const errMessage =
          sanitizeGeminiSecret(err, userApiKey) ||
          getGeminiConfigError(
            typeof window !== 'undefined' ? window : undefined,
            activeLanguageRef.current
          ) ||
          'Enter your own Gemini API Key in Setup or Settings.';
        if (err?.code === 'GEMINI_KEY_INVALID') {
          liveNonRetryableErrorRef.current = errMessage;
        }
        if (err?.code === 'GEMINI_KEY_MISSING') {
          setIsPermissionsModalOpen(true);
        }
        setConnectionError(errMessage);
        setLatestTranscript(errMessage);
        setAssistantState('error');
        setMessages((prev) => {
          if (prev.some((m) => m.id === `${clientMsgId}-error`)) return prev;
          return [
            ...prev,
            {
              id: `${clientMsgId}-error`,
              role: 'assistant',
              text: `Error: ${errMessage}`,
              timestamp: new Date(),
              lang: activeLanguageRef.current,
            },
          ];
        });
      }
    },
    [clearTurnTimeout, executeValidatedAssistantTool, getStreamingTtsQueue, recordActionDiagnostic]
  );

  // Translate a generic ZONI Live command object into the wire format of the active transport
  const serializeLivePayloadForTransport = useCallback(
    (payload: Record<string, any>, transportMode: 'byok_direct' | 'server_managed'): string | null => {
      if (!payload || typeof payload !== 'object') return null;
      if (transportMode === 'server_managed') {
        return JSON.stringify(payload);
      }

      // Direct Google Gemini Live BidiGenerateContent protocol
      if (payload.type === 'client_text' && typeof payload.text === 'string' && payload.text.trim()) {
        return JSON.stringify(buildDirectLiveClientTextMessage(payload.text, true));
      }
      if (typeof payload.audio === 'string' && payload.audio) {
        return JSON.stringify(buildDirectLiveAudioMessage(payload.audio));
      }
      if (payload.type === 'audio_stream_end') {
        return JSON.stringify(buildDirectLiveAudioStreamEndMessage());
      }
      // `update_config`, `ping`, and `interrupt` are ZONI-server-only control frames;
      // never send unknown root keys to Google's strict BidiGenerateContent endpoint.
      return null;
    },
    []
  );

  // Connect or reuse the single shared Gemini Live WebSocket session:
  // - BYOK Direct Mode (user's own Gemini API Key -> direct Google BidiGenerateContent WSS)
  // - Managed Server Fallback Mode (hosted web preview -> `/live`)
  const connectSharedLiveWs = useCallback(
    (forceReconnect = false): Promise<void> => {
      if (isUnmountedRef.current) {
        return Promise.reject(new Error('Component unmounted'));
      }

      const userApiKey = getGeminiApiKeyForRequest();
      const targetTransport: 'byok_direct' | 'server_managed' | null = userApiKey
        ? 'byok_direct'
        : serverManagedAvailableRef.current
        ? 'server_managed'
        : null;

      if (!targetTransport) {
        setWsStatus('disconnected');
        return Promise.reject(
          new Error(
            getGeminiConfigError(
              typeof window !== 'undefined' ? window : undefined,
              activeLanguageRef.current
            ) || 'Enter your own Gemini API Key in Setup or Settings.'
          )
        );
      }

      if (forceReconnect) {
        liveNonRetryableErrorRef.current = null;
        reconnectAttemptRef.current = 0;
      }

      if (
        !forceReconnect &&
        wsRef.current &&
        wsRef.current.readyState === WebSocket.OPEN &&
        isSessionReadyRef.current &&
        liveTransportModeRef.current === targetTransport
      ) {
        return Promise.resolve();
      }

      if (
        !forceReconnect &&
        wsConnectPromiseRef.current &&
        liveTransportModeRef.current === targetTransport
      ) {
        return wsConnectPromiseRef.current;
      }

      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      clearWsConnectionTimers();

      settlePendingHandshake(new Error('Replaced by newer Live WebSocket connection attempt.'));

      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.onerror = null;
          wsRef.current.close(1000, 'Replaced by newer connection');
        } catch {
          // ignore
        }
        wsRef.current = null;
      }

      liveTransportModeRef.current = targetTransport;
      isSessionReadyRef.current = false;
      setWsStatus(reconnectAttemptRef.current > 0 || goAwayRotatingRef.current ? 'reconnecting' : 'connecting');

      const wsUrl =
        targetTransport === 'byok_direct'
          ? buildDirectLiveWebSocketUrl(userApiKey)
          : buildServerLiveWsUrl({
              mode: activeModeRef.current,
              selectedAffectionName: selectedAffectionNameRef.current,
              voice: selectedVoiceRef.current,
              lang: activeLanguageRef.current,
              handle: resumptionHandleRef.current,
              strictAnswer: strictAnswerModeRef.current,
              silenceMs: getSilenceDurationForResponseSpeed(responseSpeedRef.current),
            });

      const directModelUsed =
        DIRECT_LIVE_MODEL_CANDIDATES[liveModelFallbackIdxRef.current] ||
        preferredLiveModelRef.current ||
        DIRECT_LIVE_MODEL_CANDIDATES[0];

      const connectPromise = new Promise<void>((resolve, reject) => {
        const handshakeTimer = setTimeout(() => {
          if (wsHandshakeResolverRef.current) {
            const timeoutErr = new Error(
              targetTransport === 'byok_direct'
                ? 'Timed out waiting for Google Gemini Live handshake.'
                : 'Timed out waiting for Zoni AI server Gemini Live handshake.'
            );
            setWsStatus('error');
            setConnectionError(timeoutErr.message);
            settlePendingHandshake(timeoutErr);
          }
        }, 12000);

        wsHandshakeResolverRef.current = {
          resolve,
          reject,
          timer: handshakeTimer,
        };

        // Shared event handlers used by both BYOK Direct Google Live and Managed Server Live
        const handleSessionReady = (
          ws: WebSocket,
          wasResumed: boolean,
          toolsSupported: boolean,
          toolsCount: number
        ) => {
          isSessionReadyRef.current = true;
          liveToolsReadyRef.current = toolsSupported;
          goAwayRotatingRef.current = false;
          liveNonRetryableErrorRef.current = null;
          setWsStatus('connected');
          setConnectionError(null);
          setSessionResumed(wasResumed);
          setDeviceDiagnostics((prev) => ({
            ...prev,
            geminiToolCallingAvailable: toolsSupported,
            declaredToolsCount: toolsCount,
            updatedAtIso: new Date().toISOString(),
          }));
          settlePendingHandshake();

          if (wsHealthyResetTimerRef.current) {
            clearTimeout(wsHealthyResetTimerRef.current);
          }
          wsHealthyResetTimerRef.current = setTimeout(() => {
            if (wsRef.current === ws && isSessionReadyRef.current) {
              reconnectAttemptRef.current = 0;
            }
          }, HEALTHY_SESSION_RESET_MS);

          if (
            hadConnectedOnceRef.current &&
            !wasResumed &&
            outgoingQueueRef.current.length === 0
          ) {
            const freshNotice =
              activeLanguageRef.current === 'bn-BD'
                ? `নতুন Gemini Live সেশন সংযুক্ত হয়েছে ${selectedAffectionNameRef.current}!`
                : `Connected to a new Gemini Live session, ${selectedAffectionNameRef.current}!`;
            setLatestTranscript(freshNotice);
          }
          hadConnectedOnceRef.current = true;

          // Flush queued Live payloads cleanly in the wire format of this transport
          const flushedPayloads = new Set<string>();
          while (outgoingQueueRef.current.length > 0 && ws.readyState === WebSocket.OPEN) {
            const queuedObj = outgoingQueueRef.current.shift();
            if (!queuedObj) continue;
            const wirePayload = serializeLivePayloadForTransport(queuedObj, targetTransport);
            if (!wirePayload || flushedPayloads.has(wirePayload)) continue;
            flushedPayloads.add(wirePayload);
            ws.send(wirePayload);
          }
        };

        const handleUserTranscriptEvent = (text: string, isFinal: boolean, turnId?: number) => {
          const speechTurnId =
            typeof turnId === 'number' ? turnId : userSpeechTurnIdRef.current;
          const incomingChunk = String(text || '').trim();
          if (incomingChunk) {
            const prevUtterance = currentSpeechTranscriptRef.current;
            currentSpeechTranscriptRef.current =
              !prevUtterance || incomingChunk.startsWith(prevUtterance)
                ? incomingChunk
                : `${prevUtterance} ${incomingChunk}`.trim();
          }

          setMessages((prev) =>
            upsertUserSpeechTurnMessage(prev, String(text), speechTurnId, activeLanguageRef.current)
          );

          if (voiceTranscriptDebounceRef.current) {
            clearTimeout(voiceTranscriptDebounceRef.current);
          }
          const utteranceSnapshot = currentSpeechTranscriptRef.current;
          if (utteranceSnapshot.trim()) {
            setLastRecognizedCommand(utteranceSnapshot.trim().slice(0, 120));
          }

          if (isLiveActiveRef.current && isStopCommandModePhrase(utteranceSnapshot)) {
            currentSpeechTranscriptRef.current = '';
            setLatestTranscript(
              activeLanguageRef.current === 'bn-BD'
                ? 'কমান্ড মোড বন্ধ হয়েছে — ওয়েক ওয়ার্ড লিসেনিং চালু আছে।'
                : 'Command mode stopped — returning to wake word listening.'
            );
            stopVoiceCapture(false);
            return;
          }

          // Stage 1: Inspect streaming partial safely WITHOUT executing incomplete commands
          voiceLatencyTrackerRef.current.markStageStart('intent_classification');
          const previewRoute = routeVoiceCommandLocalFirst(utteranceSnapshot, {
            isFinal: false,
          });
          voiceLatencyTrackerRef.current.markStageEnd('intent_classification');

          if (
            previewRoute.decision === 'REQUIRES_EXPLICIT_AUTHORIZATION' ||
            previewRoute.decision === 'BLOCKED_UNSAFE'
          ) {
            if (previewRoute.blockedReason) {
              setLatestTranscript(previewRoute.blockedReason);
            }
            return;
          }

          // Never dispatch incomplete partials ("open", "whatsapp-এ", "call to", etc.)
          if (!isFinal && previewRoute.decision === 'WAIT_FOR_MORE_SPEECH') {
            return;
          }

          voiceTranscriptDebounceRef.current = setTimeout(() => {
            if (isUnmountedRef.current || liveToolExecutedInTurnRef.current) return;
            const cleanSpoken = utteranceSnapshot.trim();
            if (!cleanSpoken) return;

            voiceLatencyTrackerRef.current.markStageStart('command_classification');
            const finalRoute = routeVoiceCommandLocalFirst(cleanSpoken, {
              isFinal: true,
              deduplicator: localCommandDeduplicatorRef.current,
            });
            voiceLatencyTrackerRef.current.markStageEnd('command_classification');

            if (
              finalRoute.decision === 'REQUIRES_EXPLICIT_AUTHORIZATION' ||
              finalRoute.decision === 'BLOCKED_UNSAFE'
            ) {
              if (finalRoute.blockedReason) {
                setLatestTranscript(finalRoute.blockedReason);
              }
              return;
            }
            if (finalRoute.decision !== 'LOCAL_DIRECT' || !finalRoute.plan?.steps.length) {
              return;
            }

            const plan = finalRoute.plan;
            if (
              plan.steps.length === 1 &&
              (plan.steps[0].tool === 'approve_pending_action' ||
                plan.steps[0].tool === 'review_pending_draft')
            ) {
              return;
            }

            const primaryStage = finalRoute.primaryLatencyStage || 'local_action_dispatch';
            void (async () => {
              voiceLatencyTrackerRef.current.markStageStart('local_action_dispatch');
              voiceLatencyTrackerRef.current.markStageStart(primaryStage);
              voiceLatencyTrackerRef.current.markStageStart('action_execution');
              // If a local action takes longer than ~1.5s, speak a short immediate acknowledgment
              // through the same half-duplex speech gate so the user is never left in silence.
              let slowAckSpoken = false;
              const slowAckTimer = setTimeout(() => {
                if (isUnmountedRef.current || slowAckSpoken) return;
                slowAckSpoken = true;
                const workingAck =
                  activeLanguageRef.current === 'bn-BD'
                    ? 'একটু অপেক্ষা করুন, কাজটা করছি।'
                    : activeLanguageRef.current === 'hi-IN'
                    ? 'एक सेकंड, अभी कर रही हूँ।'
                    : 'On it, just a moment.';
                speakShortLocalConfirmation(workingAck);
              }, 1500);
              const outcomes: string[] = [];
              let shortVoiceAck = '';
              try {
                for (const step of plan.steps) {
                  const mapped = mapTaskStepToAssistantTool(step, cleanSpoken);
                  if (!mapped) continue;
                  if (
                    !recentActionDeduplicatorRef.current.shouldExecute(mapped.name, mapped.args)
                  ) {
                    continue;
                  }
                  const report = await executeValidatedAssistantTool(mapped.name, mapped.args);
                  recordActionDiagnostic('deterministic_native', mapped.name, mapped.args, report);
                  outcomes.push(
                    formatLocalizedActionOutcome(
                      report,
                      activeLanguageRef.current,
                      selectedAffectionNameRef.current
                    )
                  );
                  if (!shortVoiceAck) {
                    const targetLabel = String(
                      mapped.args.app_name ||
                        mapped.args.contact_name ||
                        mapped.args.recipient ||
                        mapped.args.target ||
                        mapped.args.element_text ||
                        ''
                    );
                    shortVoiceAck = formatImmediateLocalFeedback(
                      mapped.name,
                      targetLabel,
                      Boolean(report.success),
                      activeLanguageRef.current
                    );
                  }
                }
              } finally {
                clearTimeout(slowAckTimer);
              }
              voiceLatencyTrackerRef.current.markStageEnd('action_execution');
              voiceLatencyTrackerRef.current.markStageEnd(primaryStage);
              voiceLatencyTrackerRef.current.markStageEnd('local_action_dispatch');
              if (outcomes.length > 0) {
                voiceLatencyTrackerRef.current.finishTurn(true);
                setVoiceLatencySummary(voiceLatencyTrackerRef.current.getSummary());
                const combined = outcomes.join(' ');
                setLatestTranscript(combined);
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `voice-act-${Date.now()}`,
                    role: 'assistant',
                    text: combined,
                    timestamp: new Date(),
                    lang: activeLanguageRef.current,
                  },
                ]);
                if (shortVoiceAck) {
                  speakShortLocalConfirmation(shortVoiceAck);
                }
              }
            })();
          }, isFinal ? 15 : 140);

          if (!parseSmartSocketVoiceCommand(String(text)) && isFlashlightOnCommand(String(text))) {
            if (
              recentActionDeduplicatorRef.current.shouldExecute('flashlight_control', {
                enable: true,
              })
            ) {
              toggleFlashlight(true);
              setLatestTranscript(
                activeLanguageRef.current === 'bn-BD'
                  ? 'টর্চ লাইট জ্বালানো হয়েছে।'
                  : 'Flashlight turned on.'
              );
            }
          } else if (!parseSmartSocketVoiceCommand(String(text)) && isFlashlightOffCommand(String(text))) {
            if (
              recentActionDeduplicatorRef.current.shouldExecute('flashlight_control', {
                enable: false,
              })
            ) {
              toggleFlashlight(false);
              setLatestTranscript(
                activeLanguageRef.current === 'bn-BD'
                  ? 'টর্চ লাইট বন্ধ করা হয়েছে।'
                  : 'Flashlight turned off.'
              );
            }
          }
        };

        const handleAudioChunkEvent = (audioB64: string, receivedTs?: number) => {
          clearTurnTimeout();
          audioDiagnostics.recordAudioChunkReceived(receivedTs ?? Date.now());
          const isFirstChunkInTurn = !receivedAudioInTurnRef.current;
          if (isFirstChunkInTurn) {
            voiceLatencyTrackerRef.current.markStageEnd('network_to_first_byte');
            voiceLatencyTrackerRef.current.markStageStart('playback_start');
          }
          receivedAudioInTurnRef.current = true;
          const prevSpeaking = isAssistantSpeakingRef.current;
          isAssistantSpeakingRef.current = true;
          if (!prevSpeaking) {
            audioDiagnostics.recordSpeakingStateTransition({
              source: 'live_ws_audio_chunk',
              prevSpeaking,
              nextSpeaking: true,
              activeSourceCount: liveAudioPlayerRef.current?.getActiveSourceCount() ?? 0,
              queuedAheadMs: liveAudioPlayerRef.current?.getQueuedAheadMs() ?? 0,
            });
          }
          if (streamingTtsQueueRef.current?.isActive()) {
            audioDiagnostics.recordTtsOverlap({
              source: 'live_ws_chunk_during_streaming_tts',
              activeSourceCount: liveAudioPlayerRef.current?.getActiveSourceCount() ?? 0,
              queuedAheadMs: liveAudioPlayerRef.current?.getQueuedAheadMs() ?? 0,
            });
          }
          fastEosDetectorRef.current.reset();
          nearFieldGateRef.current.reset();
          if (pendingChatFallbackRef.current) {
            pendingChatFallbackRef.current.answered = true;
          }
          let chunkDurationMs = estimatePcm16Base64DurationMs(audioB64, 24000);
          if (
            !voiceMutedRef.current &&
            (isLiveActiveRef.current || voiceAutoPlayRef.current)
          ) {
            setAssistantState('speaking');
            const scheduledDur = liveAudioPlayerRef.current?.playPcmChunk(audioB64, 24000, 'live_ws');
            if (typeof scheduledDur === 'number' && scheduledDur > 0) {
              chunkDurationMs = scheduledDur;
            }
          }
          if (isFirstChunkInTurn) {
            voiceLatencyTrackerRef.current.markStageEnd('playback_start');
            voiceLatencyTrackerRef.current.markStageEnd('eos_to_first_audio');
            voiceLatencyTrackerRef.current.markStageEnd('first_audible_tts');
            voiceLatencyTrackerRef.current.markStageEnd('voice_response');
          }
          // Drive half-duplex gate with real scheduled audio duration (IDLE -> SPEAKING)
          speechGateRef.current?.onAssistantAudioChunk(chunkDurationMs, 'gemini_live');
        };

        const handleAssistantTextEvent = (rawTextChunk: string, turnId?: number) => {
          clearTurnTimeout();
          if (isLiveActiveRef.current && String(rawTextChunk || '').trim().length > 0) {
            speechGateRef.current?.onAssistantOutputStarted('gemini_live', 0);
          }
          if (pendingChatFallbackRef.current) {
            pendingChatFallbackRef.current.answered = true;
          }
          const resolvedTurnId =
            typeof turnId === 'number' ? turnId : currentTurnIdRef.current;

          const { cleanText, action } = extractActionTagFromText(String(rawTextChunk));
          if (action) {
            executeAssistantActionDirectly(action);
          }

          const liveLangSwitch = detectLanguageSwitchCommand(
            cleanText || String(rawTextChunk),
            selectedAffectionNameRef.current
          );
          if (liveLangSwitch && liveLangSwitch.lang !== activeLanguageRef.current) {
            setActiveLanguage(liveLangSwitch.lang);
            localStorage.setItem('zoni_active_language', liveLangSwitch.lang);
          }

          setMessages((prev) => {
            const { messages: updated, latestFullText } = upsertAssistantTurnMessage(
              prev,
              String(rawTextChunk),
              resolvedTurnId,
              activeLanguageRef.current
            );
            if (latestFullText) {
              setLatestTranscript(latestFullText);
            }
            return updated;
          });
        };

        const handleInterruptedEvent = () => {
          clearTurnTimeout();
          // Flush any partial/finalized live voice transcripts before advancing turn counter
          flushLiveVoiceTurnToArchive(userSpeechTurnIdRef.current, currentTurnIdRef.current);
          stopAllSpeechPlayback('ws_interrupted');
          speechGateRef.current?.onPhysicalInterrupt('ws_interrupted');
          audioStreamEndGuardRef.current.resetTurn();
          isAssistantSpeakingRef.current = false;
          fastEosDetectorRef.current.reset();
          nearFieldGateRef.current.reset();
          receivedAudioInTurnRef.current = false;
          currentTurnIdRef.current += 1;
          setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
        };

        const handleTurnCompleteEvent = () => {
          clearTurnTimeout();
          // Permanently persist finalized Gemini Live voice user & assistant messages
          flushLiveVoiceTurnToArchive(userSpeechTurnIdRef.current, currentTurnIdRef.current);
          const turnCompleteTs = Date.now();
          const prevSpeaking = isAssistantSpeakingRef.current;
          const activeSourceCount = liveAudioPlayerRef.current?.getActiveSourceCount() ?? 0;
          const queuedAheadMs = liveAudioPlayerRef.current?.getQueuedAheadMs() ?? 0;
          audioDiagnostics.recordTurnComplete({
            turnId: currentTurnIdRef.current,
            prevSpeaking,
            activeSourceCount,
            queuedAheadMs,
            ts: turnCompleteTs,
          });
          audioDiagnostics.recordSpeakingStateTransition({
            source: 'turn_complete',
            prevSpeaking,
            nextSpeaking: activeSourceCount > 0 || queuedAheadMs > 0,
            activeSourceCount,
            queuedAheadMs,
            ts: turnCompleteTs,
          });
          // Do NOT treat server turnComplete as "finished speaking" — transition SPEAKING -> DRAINING
          // and wait for real Web Audio last scheduled buffer onended before entering SETTLING -> IDLE.
          speechGateRef.current?.onServerTurnComplete();
          if (liveAudioPlayerRef.current) {
            liveAudioPlayerRef.current.notifyTurnCompleteWhenDrained(() => {
              speechGateRef.current?.onPlaybackDrained();
            });
          } else {
            speechGateRef.current?.onPlaybackDrained();
          }
          isAssistantSpeakingRef.current = (speechGateRef.current?.getState() ?? 'IDLE') !== 'IDLE';
          fastEosDetectorRef.current.reset();
          nearFieldGateRef.current.reset();
          audioStreamEndGuardRef.current.resetTurn();
          voiceLatencyTrackerRef.current.finishTurn(false);
          setVoiceLatencySummary(voiceLatencyTrackerRef.current.getSummary());
          audioDiagnostics.logSessionSummary('turn_complete');
          currentTurnIdRef.current += 1;
          userSpeechTurnIdRef.current += 1;
          receivedAudioInTurnRef.current = false;
          liveToolExecutedInTurnRef.current = false;
          currentSpeechTranscriptRef.current = '';
          pendingChatFallbackRef.current = null;

          setVitals((prev) => ({
            ...prev,
            totalInteractions: prev.totalInteractions + 1,
            affectionLevel: Math.min(100, prev.affectionLevel + 1),
          }));

          if ((speechGateRef.current?.getState() ?? 'IDLE') === 'IDLE') {
            setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
          }
        };

        const triggerGoAwayRotation = () => {
          if (!goAwayRotatingRef.current) {
            goAwayRotatingRef.current = true;
            setWsStatus('reconnecting');
            if (reconnectTimerRef.current) {
              clearTimeout(reconnectTimerRef.current);
            }
            reconnectTimerRef.current = setTimeout(() => {
              if (!isUnmountedRef.current) {
                connectSharedLiveWs(true).catch(() => {
                  goAwayRotatingRef.current = false;
                });
              }
            }, 300);
          }
        };

        try {
          const ws = new WebSocket(wsUrl);
          wsRef.current = ws;
          wsFrameSeqRef.current = 0;
          wsDecodeCompletionOrderRef.current = 0;
          wsLastDecodeCompletedSeqRef.current = 0;
          wsAudioEnqueueOrderRef.current = 0;
          wsLastAudioEnqueueSeqRef.current = 0;

          ws.onopen = () => {
            if (isUnmountedRef.current || wsRef.current !== ws) return;
            wsLastActivityAtRef.current = Date.now();

            if (targetTransport === 'byok_direct') {
              const activeModulation = resolveVoiceModulationProfile(
                selectedVoiceRef.current,
                selectedModulationProfileRef.current
              );
              const baseInstruction = buildZoniSystemInstruction(
                activeModeRef.current,
                selectedAffectionNameRef.current,
                undefined,
                activeLanguageRef.current,
                undefined,
                strictAnswerModeRef.current
              );
              const systemInstruction = `${baseInstruction}\n\n[Active Gemini Voice Modulation Profile: ${activeModulation.name} — ${activeModulation.speechStylePrompt}]`;
              const setupPayload = buildDirectLiveSetupMessage({
                model: directModelUsed,
                voice: activeModulation.voiceId,
                systemInstruction,
                resumptionHandle: resumptionHandleRef.current,
                includeTools: true,
                includeFastVad: useFastVadConfigRef.current,
                silenceDurationMs: getSilenceDurationForResponseSpeed(responseSpeedRef.current),
                prefixPaddingMs: DEFAULT_PREFIX_PADDING_MS,
              });
              try {
                ws.send(JSON.stringify(setupPayload));
              } catch (sendErr) {
                const msg =
                  sanitizeGeminiSecret(sendErr, userApiKey) ||
                  'Failed sending Gemini Live setup payload.';
                setWsStatus('error');
                setConnectionError(msg);
                settlePendingHandshake(new Error(msg));
              }
            } else {
              // Periodic application-level keepalive ping so Cloud Run / reverse proxies stay warm
              wsClientPingTimerRef.current = setInterval(() => {
                if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
                  try {
                    ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
                  } catch {
                    // ignore
                  }
                }
              }, CLIENT_WS_PING_INTERVAL_MS);
            }
          };

          ws.onmessage = async (event) => {
            if (isUnmountedRef.current || wsRef.current !== ws) return;
            const frameArrivalTs = Date.now();
            const frameSeq = ++wsFrameSeqRef.current;
            const payloadType =
              typeof event.data === 'string'
                ? 'string'
                : typeof Blob !== 'undefined' && event.data instanceof Blob
                ? 'blob'
                : event.data instanceof ArrayBuffer
                ? 'arraybuffer'
                : 'other';
            const decodeStartTs = Date.now();
            const decodeStartPerf =
              typeof performance !== 'undefined' ? performance.now() : decodeStartTs;
            wsLastActivityAtRef.current = frameArrivalTs;

            try {
              if (targetTransport === 'byok_direct') {
                const decoded = await decodeDirectLiveFrame(event.data);
                const decodeCompleteTs = Date.now();
                const decodeDurationMs =
                  typeof performance !== 'undefined'
                    ? Math.round((performance.now() - decodeStartPerf) * 100) / 100
                    : decodeCompleteTs - decodeStartTs;
                const completionOrder = ++wsDecodeCompletionOrderRef.current;
                const outOfOrderDecode = frameSeq < wsLastDecodeCompletedSeqRef.current;
                if (outOfOrderDecode) {
                  audioDiagnostics.recordFrameOrderAnomaly(
                    'ws_frame_order_anomaly',
                    {
                      transport: 'byok_direct',
                      payloadType,
                      frameSeq,
                      prevMaxCompletedSeq: wsLastDecodeCompletedSeqRef.current,
                      completionOrder,
                      arrivalTs: frameArrivalTs,
                      decodeStartTs,
                      decodeCompleteTs,
                      decodeDurationMs,
                    },
                    frameSeq
                  );
                }
                if (frameSeq > wsLastDecodeCompletedSeqRef.current) {
                  wsLastDecodeCompletedSeqRef.current = frameSeq;
                }
                if (!decoded) return;
                const parsedEvents = parseDirectLiveServerMessage(decoded);

                for (const ev of parsedEvents) {
                  if (ev.type === 'setup_complete') {
                    handleSessionReady(
                      ws,
                      Boolean(resumptionHandleRef.current),
                      true,
                      ASSISTANT_TOOL_SPECS.length
                    );
                  } else if (ev.type === 'session_resumption') {
                    if (ev.resumable === false) {
                      resumptionHandleRef.current = undefined;
                    } else if (ev.newHandle) {
                      resumptionHandleRef.current = ev.newHandle;
                    }
                  } else if (ev.type === 'go_away') {
                    triggerGoAwayRotation();
                  } else if (ev.type === 'tool_call' && Array.isArray(ev.functionCalls)) {
                    clearTurnTimeout();
                    liveToolExecutedInTurnRef.current = true;
                    if (pendingChatFallbackRef.current) {
                      pendingChatFallbackRef.current.answered = true;
                    }

                    void (async () => {
                      const functionResponses: Array<{
                        id: string;
                        name: string;
                        response: Record<string, any>;
                      }> = [];

                      for (const fc of ev.functionCalls!) {
                        const toolCallId = String(fc.id || `direct_tc_${Date.now()}`);
                        const rawName = String(fc.name || '');
                        const rawArgs =
                          fc.args && typeof fc.args === 'object' ? fc.args : {};
                        const validation = validateGeminiToolCall(rawName, rawArgs, toolCallId);

                        if (!validation.valid || !validation.request) {
                          functionResponses.push({
                            id: toolCallId,
                            name: rawName || 'unknown',
                            response: {
                              success: false,
                              verified: false,
                              status: 'blocked',
                              message:
                                validation.blockedReason ||
                                'Action blocked by ZONI allowlist policy.',
                            },
                          });
                          continue;
                        }

                        const validatedReq = validation.request;
                        recentActionDeduplicatorRef.current.markExecuted(
                          validatedReq.actionType,
                          validatedReq.arguments
                        );
                        try {
                          const report = await executeValidatedAssistantTool(
                            validatedReq.actionType,
                            validatedReq.arguments,
                            toolCallId
                          );
                          recordActionDiagnostic(
                            'live_ws',
                            validatedReq.actionType,
                            validatedReq.arguments,
                            report
                          );
                          functionResponses.push({
                            id: toolCallId,
                            name: validatedReq.actionType,
                            response: {
                              success: report.success,
                              verified: report.verified,
                              awaitingConfirmation: Boolean(report.awaitingConfirmation),
                              status: report.status,
                              message: report.message,
                              requiredPermissions: report.requiredPermissions,
                              data: report.data,
                            },
                          });
                          if (report.awaitingConfirmation || !report.success) {
                            setLatestTranscript(
                              formatLocalizedActionOutcome(
                                report,
                                activeLanguageRef.current,
                                selectedAffectionNameRef.current
                              )
                            );
                          }
                        } catch (toolErr) {
                          const failMsg =
                            sanitizeGeminiSecret(toolErr, userApiKey) ||
                            'Native action execution threw an unexpected error.';
                          functionResponses.push({
                            id: toolCallId,
                            name: validatedReq.actionType,
                            response: {
                              success: false,
                              verified: false,
                              status: 'failed',
                              message: failMsg,
                            },
                          });
                        }
                      }

                      if (ws.readyState === WebSocket.OPEN && functionResponses.length > 0) {
                        ws.send(
                          JSON.stringify(buildDirectLiveToolResponseMessage(functionResponses))
                        );
                      }
                    })();
                  } else if (ev.type === 'user_transcript' && ev.text) {
                    handleUserTranscriptEvent(ev.text, Boolean(ev.isFinal));
                  } else if (ev.type === 'audio' && ev.audio) {
                    const audioEnqueueOrder = ++wsAudioEnqueueOrderRef.current;
                    const outOfOrderAudio = frameSeq < wsLastAudioEnqueueSeqRef.current;
                    if (outOfOrderAudio) {
                      audioDiagnostics.recordFrameOrderAnomaly(
                        'ws_audio_order_anomaly',
                        {
                          transport: 'byok_direct',
                          payloadType,
                          frameSeq,
                          prevMaxAudioFrameSeq: wsLastAudioEnqueueSeqRef.current,
                          audioEnqueueOrder,
                          completionOrder,
                          arrivalTs: frameArrivalTs,
                          decodeStartTs,
                          decodeCompleteTs,
                          decodeDurationMs,
                        },
                        frameSeq
                      );
                    } else {
                      audioDiagnostics.emit(
                        'ws_audio_frame_order',
                        {
                          transport: 'byok_direct',
                          payloadType,
                          frameSeq,
                          completionOrder,
                          audioEnqueueOrder,
                          arrivalTs: frameArrivalTs,
                          decodeStartTs,
                          decodeCompleteTs,
                          decodeDurationMs,
                        },
                        { seq: frameSeq, ts: decodeCompleteTs }
                      );
                    }
                    if (frameSeq > wsLastAudioEnqueueSeqRef.current) {
                      wsLastAudioEnqueueSeqRef.current = frameSeq;
                    }
                    handleAudioChunkEvent(ev.audio, frameArrivalTs);
                  } else if ((ev.type === 'output_transcript' || ev.type === 'text') && ev.text) {
                    handleAssistantTextEvent(ev.text);
                  } else if (ev.type === 'interrupted') {
                    handleInterruptedEvent();
                  } else if (ev.type === 'turn_complete') {
                    handleTurnCompleteEvent();
                  }
                }
                return;
              }

              // Managed Server `/live` WebSocket protocol
              const rawText =
                typeof event.data === 'string'
                  ? event.data
                  : event.data instanceof Blob
                  ? await event.data.text()
                  : '';
              const managedDecodeCompleteTs = Date.now();
              const managedDecodeDurationMs =
                typeof performance !== 'undefined'
                  ? Math.round((performance.now() - decodeStartPerf) * 100) / 100
                  : managedDecodeCompleteTs - decodeStartTs;
              const managedCompletionOrder = ++wsDecodeCompletionOrderRef.current;
              if (frameSeq < wsLastDecodeCompletedSeqRef.current) {
                audioDiagnostics.recordFrameOrderAnomaly(
                  'ws_frame_order_anomaly',
                  {
                    transport: 'server_managed',
                    payloadType,
                    frameSeq,
                    prevMaxCompletedSeq: wsLastDecodeCompletedSeqRef.current,
                    completionOrder: managedCompletionOrder,
                    arrivalTs: frameArrivalTs,
                    decodeStartTs,
                    decodeCompleteTs: managedDecodeCompleteTs,
                    decodeDurationMs: managedDecodeDurationMs,
                  },
                  frameSeq
                );
              }
              if (frameSeq > wsLastDecodeCompletedSeqRef.current) {
                wsLastDecodeCompletedSeqRef.current = frameSeq;
              }
              if (!rawText) return;

              const ev = JSON.parse(rawText);
              if (!ev || typeof ev !== 'object') return;

              if (ev.type === 'pong') return;

              if (ev.type === 'connected') {
                handleSessionReady(
                  ws,
                  Boolean(ev.resumed),
                  Boolean(ev.liveToolCallingSupported ?? true),
                  typeof ev.declaredToolsCount === 'number'
                    ? ev.declaredToolsCount
                    : ASSISTANT_TOOL_SPECS.length
                );
                return;
              }

              if (ev.type === 'live_init_failed') {
                const initErrMsg =
                  sanitizeErrorText(ev.message) || 'Could not initialize Gemini Live session.';
                if (ev.retryable === false) {
                  liveNonRetryableErrorRef.current = initErrMsg;
                }
                setWsStatus('error');
                setConnectionError(initErrMsg);
                settlePendingHandshake(new Error(initErrMsg));
                return;
              }

              if (ev.type === 'error') {
                const errMsg = sanitizeErrorText(ev.message) || 'Gemini Live session error.';
                if (ev.retryable === false) {
                  liveNonRetryableErrorRef.current = errMsg;
                }
                setConnectionError(errMsg);
                return;
              }

              if (ev.type === 'session_closed') {
                if (ev.retryable === false) {
                  liveNonRetryableErrorRef.current =
                    sanitizeErrorText(ev.reason) || 'Gemini Live session closed.';
                }
                return;
              }

              if (ev.type === 'session_resumption') {
                if (ev.resumable === false) {
                  resumptionHandleRef.current = undefined;
                } else if (ev.newHandle) {
                  resumptionHandleRef.current = String(ev.newHandle);
                }
                return;
              }

              if (ev.type === 'go_away') {
                triggerGoAwayRotation();
                return;
              }

              if (ev.type === 'flashlight' && typeof ev.enable === 'boolean') {
                if (
                  recentActionDeduplicatorRef.current.shouldExecute('flashlight_control', {
                    enable: ev.enable,
                  })
                ) {
                  toggleFlashlight(ev.enable);
                }
                return;
              }

              if (ev.type === 'native_tool_call' && typeof ev.toolCallId === 'string') {
                clearTurnTimeout();
                liveToolExecutedInTurnRef.current = true;
                if (pendingChatFallbackRef.current) {
                  pendingChatFallbackRef.current.answered = true;
                }

                const toolCallId = String(ev.toolCallId);
                const rawName = String(ev.actionType || '');
                const rawArgs =
                  ev.arguments && typeof ev.arguments === 'object'
                    ? (ev.arguments as Record<string, unknown>)
                    : {};

                const validation = validateGeminiToolCall(rawName, rawArgs, toolCallId);
                if (!validation.valid || !validation.request) {
                  if (ws.readyState === WebSocket.OPEN) {
                    ws.send(
                      JSON.stringify({
                        type: 'native_tool_result',
                        toolCallId,
                        actionType: rawName || 'unknown',
                        result: {
                          success: false,
                          verified: false,
                          status: 'blocked',
                          message:
                            validation.blockedReason ||
                            'Action blocked by ZONI allowlist policy.',
                        },
                      })
                    );
                  }
                  return;
                }

                const validatedReq = validation.request;
                recentActionDeduplicatorRef.current.markExecuted(
                  validatedReq.actionType,
                  validatedReq.arguments
                );

                void executeValidatedAssistantTool(
                  validatedReq.actionType,
                  validatedReq.arguments,
                  toolCallId
                )
                  .then((report) => {
                    recordActionDiagnostic(
                      'live_ws',
                      validatedReq.actionType,
                      validatedReq.arguments,
                      report
                    );
                    if (ws.readyState === WebSocket.OPEN) {
                      ws.send(
                        JSON.stringify({
                          type: 'native_tool_result',
                          toolCallId,
                          actionType: validatedReq.actionType,
                          result: {
                            success: report.success,
                            verified: report.verified,
                            awaitingConfirmation: Boolean(report.awaitingConfirmation),
                            status: report.status,
                            message: report.message,
                            failureReason: !report.success
                              ? String(
                                  (report.data as Record<string, unknown> | undefined)
                                    ?.failureReason || report.status
                                )
                              : undefined,
                            requiredPermissions: report.requiredPermissions,
                            data: report.data,
                          },
                        })
                      );
                    }
                    if (report.awaitingConfirmation || !report.success) {
                      const localized = formatLocalizedActionOutcome(
                        report,
                        activeLanguageRef.current,
                        selectedAffectionNameRef.current
                      );
                      setLatestTranscript(localized);
                    }
                  })
                  .catch((err) => {
                    const failMsg =
                      sanitizeErrorText(err) ||
                      'Native action execution threw an unexpected error.';
                    const failReport: ToolExecutionReport = {
                      actionId: toolCallId,
                      actionType: validatedReq.actionType,
                      success: false,
                      verified: false,
                      status: 'failed',
                      message: failMsg,
                      data: { failureReason: 'client_execution_exception' },
                    };
                    recordActionDiagnostic(
                      'live_ws',
                      validatedReq.actionType,
                      validatedReq.arguments,
                      failReport
                    );
                    if (ws.readyState === WebSocket.OPEN) {
                      ws.send(
                        JSON.stringify({
                          type: 'native_tool_result',
                          toolCallId,
                          actionType: validatedReq.actionType,
                          result: {
                            success: false,
                            verified: false,
                            status: 'failed',
                            failureReason: 'client_execution_exception',
                            message: failMsg,
                          },
                        })
                      );
                    }
                  });
                return;
              }

              if (ev.type === 'user_transcript' && ev.text) {
                handleUserTranscriptEvent(String(ev.text), Boolean(ev.isFinal), ev.turnId);
                return;
              }

              if (ev.type === 'audio' && typeof ev.audio === 'string' && ev.audio) {
                const audioEnqueueOrder = ++wsAudioEnqueueOrderRef.current;
                if (frameSeq < wsLastAudioEnqueueSeqRef.current) {
                  audioDiagnostics.recordFrameOrderAnomaly(
                    'ws_audio_order_anomaly',
                    {
                      transport: 'server_managed',
                      payloadType,
                      frameSeq,
                      prevMaxAudioFrameSeq: wsLastAudioEnqueueSeqRef.current,
                      audioEnqueueOrder,
                      completionOrder: managedCompletionOrder,
                      arrivalTs: frameArrivalTs,
                      decodeStartTs,
                      decodeCompleteTs: managedDecodeCompleteTs,
                      decodeDurationMs: managedDecodeDurationMs,
                    },
                    frameSeq
                  );
                } else {
                  audioDiagnostics.emit(
                    'ws_audio_frame_order',
                    {
                      transport: 'server_managed',
                      payloadType,
                      frameSeq,
                      completionOrder: managedCompletionOrder,
                      audioEnqueueOrder,
                      arrivalTs: frameArrivalTs,
                      decodeStartTs,
                      decodeCompleteTs: managedDecodeCompleteTs,
                      decodeDurationMs: managedDecodeDurationMs,
                    },
                    { seq: frameSeq, ts: managedDecodeCompleteTs }
                  );
                }
                if (frameSeq > wsLastAudioEnqueueSeqRef.current) {
                  wsLastAudioEnqueueSeqRef.current = frameSeq;
                }
                handleAudioChunkEvent(ev.audio, frameArrivalTs);
                return;
              }

              if ((ev.type === 'output_transcript' || ev.type === 'text') && ev.text) {
                handleAssistantTextEvent(String(ev.text), ev.turnId);
                return;
              }

              if (ev.type === 'interrupted') {
                handleInterruptedEvent();
                return;
              }

              if (ev.type === 'turnComplete' || ev.type === 'turn_complete') {
                handleTurnCompleteEvent();
              }
            } catch (e) {
              console.warn(
                'Gemini Live WebSocket message notice:',
                sanitizeGeminiSecret(e, userApiKey)
              );
            }
          };

          ws.onerror = () => {
            if (isUnmountedRef.current || wsRef.current !== ws) return;
            setWsStatus('error');
          };

          ws.onclose = (closeEvent) => {
            if (isUnmountedRef.current || wsRef.current !== ws) return;
            const wasReady = isSessionReadyRef.current;
            isSessionReadyRef.current = false;
            wsRef.current = null;
            clearWsConnectionTimers();
            // Never leave the speech gate stuck closed when the socket disconnects
            speechGateRef.current?.onSocketDisconnected();
            audioStreamEndGuardRef.current.resetTurn();

            const cleanReason = sanitizeGeminiSecret(closeEvent?.reason || '', userApiKey);
            const closeInfo = classifyLiveWsCloseCode(closeEvent?.code, cleanReason);

            // Direct BYOK automatic fallback if a specific preview model or fast-VAD schema is rejected before setupComplete
            if (
              targetTransport === 'byok_direct' &&
              !wasReady &&
              (closeEvent?.code === 1007 || closeEvent?.code === 1008)
            ) {
              if (useFastVadConfigRef.current && /realtimeinput|automaticactivity|vad|invalid/i.test(cleanReason)) {
                useFastVadConfigRef.current = false;
                settlePendingHandshake(new Error('Retrying Gemini Live with standard VAD config...'));
                setTimeout(() => {
                  if (!isUnmountedRef.current) {
                    connectSharedLiveWs(true).catch(() => {});
                  }
                }, 150);
                return;
              }
              if (
                liveModelFallbackIdxRef.current + 1 < DIRECT_LIVE_MODEL_CANDIDATES.length &&
                !/api key|unauthorized|permission/i.test(cleanReason)
              ) {
                liveModelFallbackIdxRef.current += 1;
                preferredLiveModelRef.current =
                  DIRECT_LIVE_MODEL_CANDIDATES[liveModelFallbackIdxRef.current];
                settlePendingHandshake(new Error('Retrying next Gemini Live model...'));
                setTimeout(() => {
                  if (!isUnmountedRef.current) {
                    connectSharedLiveWs(true).catch(() => {});
                  }
                }, 200);
                return;
              }
            }

            if (closeInfo.shouldClearHandle) {
              resumptionHandleRef.current = undefined;
            }
            if (!closeInfo.retryable && closeInfo.category === 'auth_or_config') {
              liveNonRetryableErrorRef.current =
                cleanReason ||
                (targetTransport === 'byok_direct'
                  ? 'Your Gemini API key was rejected by Google Gemini Live. Please verify it in Settings.'
                  : 'Server Gemini Live configuration error.');
            }

            const disconnectReason =
              liveNonRetryableErrorRef.current ||
              (closeInfo.category === 'service_restart'
                ? 'Gemini Live session rotated; reconnecting cleanly...'
                : 'Gemini Live WebSocket disconnected. Chat messages will automatically use REST chat.');

            settlePendingHandshake(new Error(disconnectReason));

            const isGracefulRotation =
              goAwayRotatingRef.current || closeInfo.category === 'service_restart';

            if (isLiveActiveRef.current && !isGracefulRotation) {
              stopVoiceCapture(true);
              setAssistantState('error');
              setConnectionError(disconnectReason);
              setLatestTranscript(
                activeLanguageRef.current === 'bn-BD'
                  ? `লাইভ ভয়েস সংযোগ বিচ্ছিন্ন হয়েছে: ${disconnectReason}`
                  : `Live voice disconnected: ${disconnectReason}`
              );
            } else if (isLiveActiveRef.current && isGracefulRotation) {
              setAssistantState('connecting');
            }

            // If a typed chat turn was awaiting this Live WS, immediately fall back to REST chat
            const pendingChat = pendingChatFallbackRef.current;
            if (pendingChat && !pendingChat.answered && !pendingChat.fallbackStarted) {
              void sendViaHttpChatFallback(
                pendingChat.text,
                pendingChat.clientMsgId,
                pendingChat.historySnapshot
              );
            }

            if (
              !liveNonRetryableErrorRef.current &&
              closeInfo.retryable &&
              shouldAutoReconnectLiveWs(undefined, true, reconnectAttemptRef.current)
            ) {
              setWsStatus('reconnecting');
              const delay = isGracefulRotation
                ? 400
                : getReconnectDelayMs(reconnectAttemptRef.current, 1500, 15000, 0.2);
              if (!isGracefulRotation) {
                reconnectAttemptRef.current += 1;
              }
              if (reconnectTimerRef.current) {
                clearTimeout(reconnectTimerRef.current);
              }
              reconnectTimerRef.current = setTimeout(() => {
                if (!isUnmountedRef.current) {
                  connectSharedLiveWs(false).catch(() => {
                    goAwayRotatingRef.current = false;
                  });
                }
              }, delay);
            } else {
              goAwayRotatingRef.current = false;
              setWsStatus(closeInfo.category === 'normal' ? 'disconnected' : 'error');
              if (liveNonRetryableErrorRef.current) {
                setConnectionError(liveNonRetryableErrorRef.current);
              }
            }
          };
        } catch (err: any) {
          const msg = sanitizeGeminiSecret(err, userApiKey) || 'WebSocket creation failed.';
          console.warn('Gemini Live WebSocket creation failed:', msg);
          setWsStatus('error');
          setConnectionError(msg);
          settlePendingHandshake(new Error(msg));
        }
      });

      wsConnectPromiseRef.current = connectPromise;
      return connectPromise;
    },
    [
      clearTurnTimeout,
      clearWsConnectionTimers,
      executeValidatedAssistantTool,
      recordActionDiagnostic,
      sendViaHttpChatFallback,
      serializeLivePayloadForTransport,
      settlePendingHandshake,
      speakShortLocalConfirmation,
      stopAllSpeechPlayback,
      stopVoiceCapture,
    ]
  );

  // Send ZONI Live payload over whichever Live WebSocket transport is active (BYOK Direct or Managed Server)
  const sendOverSharedWs = useCallback(
    (payload: Record<string, any>): boolean => {
      if (!payload || typeof payload !== 'object') return false;

      if (
        wsRef.current &&
        wsRef.current.readyState === WebSocket.OPEN &&
        isSessionReadyRef.current
      ) {
        const serialized = serializeLivePayloadForTransport(payload, liveTransportModeRef.current);
        if (serialized === null) {
          // Control frame not required on Google's direct Live WS (e.g., update_config/interrupt)
          return true;
        }
        try {
          wsRef.current.send(serialized);
          return true;
        } catch (err) {
          console.warn(
            'Failed to send over active Gemini Live WebSocket:',
            sanitizeGeminiSecret(err, getGeminiApiKeyForRequest())
          );
        }
      }

      if (liveNonRetryableErrorRef.current) {
        return false;
      }

      if (outgoingQueueRef.current.length < 30) {
        outgoingQueueRef.current.push(payload);
      }
      connectSharedLiveWs().catch(() => {
        // Error surfaced in wsStatus/connectionError
      });
      return false;
    },
    [connectSharedLiveWs, serializeLivePayloadForTransport]
  );

  // Initialize Audio Player, Health Check, Shared Live WebSocket, BYOK Key Listener & Online/Offline listeners
  useEffect(() => {
    isUnmountedRef.current = false;
    liveAudioPlayerRef.current = new LiveAudioPlayer();
    void checkBackendHealth().then((snap) => {
      if (!isUnmountedRef.current && snap.geminiConfigured) {
        connectSharedLiveWs().catch(() => {
          // Surfacing via connectionError & wsStatus
        });
      }
    });

    const handleBeforeInstall = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    const handleOnline = () => {
      reconnectAttemptRef.current = 0;
      liveNonRetryableErrorRef.current = null;
      void checkBackendHealth().then((snap) => {
        if (!isUnmountedRef.current && snap.geminiConfigured) {
          connectSharedLiveWs(true).catch(() => {
            // Surfacing via connectionError
          });
        }
      });
    };

    const handleOffline = () => {
      setWsStatus('disconnected');
      if (isLiveActiveRef.current) {
        stopVoiceCapture(true);
      }
      const offlineMsg =
        activeLanguageRef.current === 'bn-BD'
          ? `ইন্টারনেট সংযোগ বিচ্ছিন্ন হয়েছে ${selectedAffectionNameRef.current}। সংযোগ ফিরে এলে স্বয়ংক্রিয়ভাবে যুক্ত হবে।`
          : `Network disconnected, ${selectedAffectionNameRef.current}. Will reconnect automatically when back online.`;
      setConnectionError(offlineMsg);
      setLatestTranscript(offlineMsg);
    };

    const handleGeminiKeyUpdated = () => {
      reconnectAttemptRef.current = 0;
      liveNonRetryableErrorRef.current = null;
      resumptionHandleRef.current = undefined;
      useFastVadConfigRef.current = true;
      liveModelFallbackIdxRef.current = 0;

      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.onerror = null;
          wsRef.current.close(1000, 'Gemini API key updated');
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
      isSessionReadyRef.current = false;
      clearWsConnectionTimers();
      settlePendingHandshake(new Error('Gemini API key configuration updated.'));

      void checkBackendHealth().then((snap) => {
        if (isUnmountedRef.current) return;
        if (snap.geminiConfigured) {
          connectSharedLiveWs(true).catch(() => {
            // Surfacing via connectionError
          });
        } else {
          if (isLiveActiveRef.current) {
            stopVoiceCapture(false);
          }
          setWsStatus('disconnected');
        }
      });
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('zoni:gemini-key-updated', handleGeminiKeyUpdated);

    return () => {
      isUnmountedRef.current = true;
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('zoni:gemini-key-updated', handleGeminiKeyUpdated);
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
      }
      clearWsConnectionTimers();
      settlePendingHandshake(new Error('App unmounted'));
      clearTurnTimeout();
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch {
          // ignore
        }
      }
    };
  }, [
    checkBackendHealth,
    clearTurnTimeout,
    clearWsConnectionTimers,
    connectSharedLiveWs,
    settlePendingHandshake,
    stopVoiceCapture,
  ]);

  // Startup Permissions Verification & Realtime Listener
  useEffect(() => {
    let isMounted = true;
    checkAllPermissions().then((rep) => {
      if (!isMounted) return;
      setPermissionsReport(rep);
      const hasSeen = localStorage.getItem('zoni_perm_setup_seen');
      const isAutostart =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('autostart') === '1';
      if (!hasSeen && !isAutostart && rep.microphone !== 'granted') {
        setIsPermissionsModalOpen(true);
        localStorage.setItem('zoni_perm_setup_seen', 'true');
      }
    });

    const unsubscribe = listenToPermissionChanges((partial) => {
      if (!isMounted) return;
      setPermissionsReport((prev) => ({
        ...prev,
        ...partial,
      }));
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  // Feature auto-initialization callbacks upon granting permission
  const handleMicInitialized = useCallback(
    (stream: MediaStream) => {
      stream.getTracks().forEach((track) => track.stop());
      getAudioContext();
      const notice =
        activeLanguage === 'bn-BD'
          ? `মাইক্রোফোন সক্রিয় করা হয়েছে ${selectedAffectionName}! ভয়েস মোড ব্যবহারের জন্য সম্পূর্ণ প্রস্তুত ❤️`
          : `Microphone authorized! Live voice armed for you, ${selectedAffectionName} ❤️`;
      setLatestTranscript(notice);
    },
    [activeLanguage, selectedAffectionName]
  );

  const handleLocationInitialized = useCallback(
    (coords: { latitude: number; longitude: number }) => {
      setPermissionsReport((prev) => ({
        ...prev,
        userLocation: {
          latitude: coords.latitude,
          longitude: coords.longitude,
          resolvedName: 'Asia/Kolkata Regional Zone',
        },
      }));
      const notice =
        activeLanguage === 'bn-BD'
          ? `লোকেশন অনুমোদিত! Asia/Kolkata আবহাওয়া ও সময় সমন্বয় সম্পন্ন হয়েছে ❤️`
          : `Location authorized! Localized context initialized for ${selectedAffectionName} ❤️`;
      setLatestTranscript(notice);
    },
    [activeLanguage, selectedAffectionName]
  );

  const handleNotificationInitialized = useCallback(() => {
    sendSystemNotification(
      'Zoni AI Online',
      `Welcome ${selectedAffectionName}! All assistant & affection protocols are initialized ❤️`
    );
  }, [selectedAffectionName]);

  // Handle PWA installation trigger
  const handleInstallPwa = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredPrompt(null);
      }
    } else {
      setLatestTranscript(
        'ব্রাউজারের মেনু (Chrome/Safari) থেকে "Install app" বা "Add to Home screen" নির্বাচন করুন।'
      );
    }
  };

  // Heartbeat subtle pulse interval
  useEffect(() => {
    const interval = setInterval(() => {
      setVitals((prev) => ({
        ...prev,
        heartRate: 72 + Math.floor(Math.sin(Date.now() / 1500) * 4),
      }));
    }, 2000);
    return () => clearInterval(interval);
  }, []);

  // Start Live Voice microphone capture ONLY after the Gemini Live WebSocket handshake actually succeeds
  const startVoiceCapture = useCallback(async () => {
    if (liveStartInFlightRef.current || isLiveActiveRef.current) {
      return;
    }
    liveStartInFlightRef.current = true;
    stopVoiceCapture();
    pauseNativeWakeWordForVoice();

    try {
      // Ensure either a user BYOK Gemini API key or a managed server is ready before activating Live Voice
      if (!getGeminiApiKeyForRequest() && !serverManagedAvailableRef.current) {
        const snap = await checkBackendHealth();
        if (!snap.geminiConfigured) {
          const keyErr =
            getGeminiConfigError(
              typeof window !== 'undefined' ? window : undefined,
              activeLanguageRef.current
            ) || 'Enter your own Gemini API Key in Setup or Settings.';
          setAssistantState('idle');
          setConnectionError(keyErr);
          setLatestTranscript(keyErr);
          setIsPermissionsModalOpen(true);
          resumeNativeWakeWordAfterVoice();
          return;
        }
      }

      setAssistantState('connecting');
      setConnectionError(null);
      setLatestTranscript(
        activeLanguageRef.current === 'bn-BD'
          ? `Gemini Live-এর সাথে সংযোগ করা হচ্ছে ${selectedAffectionNameRef.current}...`
          : `Connecting to Gemini Live, ${selectedAffectionNameRef.current}...`
      );
      getAudioContext();
      liveAudioPlayerRef.current?.warmUpOutput();

      // 1. Await real Gemini Live handshake BEFORE activating mic or showing LISTENING
      try {
        await connectSharedLiveWs(wsStatusRef.current === 'error');
      } catch (wsErr: any) {
        const wsMsg =
          sanitizeGeminiSecret(wsErr, getGeminiApiKeyForRequest()) ||
          'Could not establish Zoni AI Gemini Live session. Please retry shortly.';
        setAssistantState('error');
        setConnectionError(wsMsg);
        setLatestTranscript(wsMsg);
        resumeNativeWakeWordAfterVoice();
        return;
      }

      // 2. Request microphone hardware stream (AEC + NS enabled, AGC disabled so distant voices aren't boosted during pauses)
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            sampleRate: 16000,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: false,
          },
        });

        // Re-verify WebSocket remained connected while user responded to mic prompt
        if (
          !wsRef.current ||
          wsRef.current.readyState !== WebSocket.OPEN ||
          !isSessionReadyRef.current
        ) {
          stream.getTracks().forEach((track) => track.stop());
          const droppedMsg =
            'Gemini Live connection closed before microphone capture started. Please retry.';
          setAssistantState('error');
          setConnectionError(droppedMsg);
          setLatestTranscript(droppedMsg);
          resumeNativeWakeWordAfterVoice();
          return;
        }

        mediaStreamRef.current = stream;

        const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
        let inputCtx: AudioContext;
        try {
          inputCtx = new AudioCtxClass({ sampleRate: 16000, latencyHint: 'interactive' });
        } catch {
          inputCtx = new AudioCtxClass({ sampleRate: 16000 });
        }
        if (inputCtx.state === 'suspended') {
          await inputCtx.resume().catch(() => {});
        }
        inputAudioCtxRef.current = inputCtx;
        const actualSampleRate = inputCtx.sampleRate || 16000;
        // 20–35ms low-latency audio frames (512 samples @ 16kHz = 32ms; 1024 @ 48kHz = 21.3ms)
        const processorBufferSize = actualSampleRate <= 24000 ? 512 : 1024;
        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(processorBufferSize, 1, 1);
        const silentSink = inputCtx.createGain();
        silentSink.gain.value = 0;
        scriptProcessorRef.current = processor;
        fastEosDetectorRef.current.reset();
        nearFieldGateRef.current.reset();
        nearFieldGateRef.current.setAllowBargeIn(!halfDuplexEnabledRef.current);
        nearFieldGateRef.current.setSilenceDurationMs(
          getSilenceDurationForResponseSpeed(responseSpeedRef.current)
        );
        nearFieldGateRef.current.setEchoTailHoldoverMs(echoSettleMsRef.current);
        speechHighPassRef.current.reset();
        audioStreamEndGuardRef.current.resetTurn();
        speechGateRef.current?.resetFrameCounters();
        isAssistantSpeakingRef.current = (speechGateRef.current?.getState() ?? 'IDLE') !== 'IDLE';

        processor.onaudioprocess = (e) => {
          if (isMicMutedRef.current) {
            fastEosDetectorRef.current.reset();
            nearFieldGateRef.current.reset();
            return;
          }
          if (
            !wsRef.current ||
            wsRef.current.readyState !== WebSocket.OPEN ||
            !isSessionReadyRef.current
          ) {
            // Stop capture immediately instead of silently discarding audio
            stopVoiceCapture(true);
            setAssistantState('error');
            setConnectionError(
              'Live WebSocket connection lost — microphone stopped.'
            );
            return;
          }

          // Half-duplex hard gate: while Zoni is SPEAKING, DRAINING, or SETTLING,
          // keep recorder running and drop EVERY frame (zero bytes sent, no VAD, no barge-in).
          const gate = speechGateRef.current;
          if (gate && !gate.evaluateMicFrame()) {
            fastEosDetectorRef.current.reset();
            nearFieldGateRef.current.reset();
            return;
          }

          const rawChannelData = e.inputBuffer.getChannelData(0);
          // Resample to exact 16,000 Hz PCM + apply 85Hz high-pass filter to remove hum/rumble
          const resampled16k = resampleFloat32Pcm(rawChannelData, actualSampleRate, 16000);
          const pcm16k = speechHighPassRef.current.process(resampled16k);
          const frameDurationMs = (pcm16k.length / 16000) * 1000;
          const postReopenGuardActive = gate ? gate.isInPostReopenEchoGuard() : false;
          const assistantTalking = halfDuplexEnabledRef.current
            ? postReopenGuardActive
            : isAssistantSpeakingRef.current || Boolean(liveAudioPlayerRef.current?.isPlaying());

          // Second line of defense: near-field gate + 300ms post-reopen echo guard.
          // Voice barge-in is disabled whenever half-duplex mode is ON.
          const gateDecision = nearFieldGateRef.current.processFrame(
            pcm16k,
            frameDurationMs,
            assistantTalking
          );

          if (
            gateDecision.shouldInterruptAssistant &&
            (!gate || gate.canAcceptVoiceBargeIn())
          ) {
            stopAllSpeechPlayback('user_barge_in');
            receivedAudioInTurnRef.current = false;
            setAssistantState('listening');
            if (wsRef.current?.readyState === WebSocket.OPEN && liveTransportModeRef.current === 'server_managed') {
              try {
                wsRef.current.send(JSON.stringify({ type: 'interrupt' }));
              } catch {
                // ignore
              }
            }
          }

          try {
            const weakNet =
              typeof navigator !== 'undefined' &&
              Boolean((navigator as any).connection?.effectiveType) &&
              ['slow-2g', '2g', '3g'].includes(String((navigator as any).connection.effectiveType));

            const sendPcmFrame = (frame: Float32Array) => {
              if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
              if (shouldDropLiveAudioForBackpressure(wsRef.current.bufferedAmount || 0, weakNet)) {
                return;
              }
              const b64 = pcm16ToBase64(frame);
              if (liveTransportModeRef.current === 'byok_direct') {
                wsRef.current.send(JSON.stringify(buildDirectLiveAudioMessage(b64)));
              } else {
                wsRef.current.send(JSON.stringify({ audio: b64 }));
              }
              audioStreamEndGuardRef.current.onSpeechFrameSent();
            };

            if (gateDecision.preRollFramesToFlush.length > 0) {
              for (const preFrame of gateDecision.preRollFramesToFlush) {
                sendPcmFrame(preFrame);
              }
            }
            if (gateDecision.shouldTransmitCurrentFrame) {
              sendPcmFrame(pcm16k);
            }

            if (
              gateDecision.shouldSignalAudioStreamEnd &&
              wsRef.current?.readyState === WebSocket.OPEN &&
              audioStreamEndGuardRef.current.tryConsumeAudioStreamEnd()
            ) {
              voiceLatencyTrackerRef.current.beginTurn();
              voiceLatencyTrackerRef.current.recordStageDurationMs(
                'speech_endpoint_detection',
                gateDecision.endpointDetectionLatencyMs
              );
              voiceLatencyTrackerRef.current.markStageStart('eos_to_first_audio');
              voiceLatencyTrackerRef.current.markStageStart('network_to_first_byte');
              voiceLatencyTrackerRef.current.markStageStart('gemini_first_token');
              voiceLatencyTrackerRef.current.markStageStart('first_audible_tts');
              voiceLatencyTrackerRef.current.markStageStart('voice_response');
              // Immediately flush Gemini Live's audio buffer so Zoni replies right away
              if (liveTransportModeRef.current === 'byok_direct') {
                wsRef.current.send(JSON.stringify(buildDirectLiveAudioStreamEndMessage()));
              } else {
                wsRef.current.send(JSON.stringify({ type: 'audio_stream_end' }));
              }
            }
          } catch {
            stopVoiceCapture(true);
            setAssistantState('error');
            setConnectionError('Failed sending microphone audio to Gemini Live.');
          }
        };

        source.connect(processor);
        processor.connect(silentSink);
        silentSink.connect(inputCtx.destination);

        setIsLiveActive(true);
        isLiveActiveRef.current = true;
        setAssistantState('listening');
        const connectMsg =
          activeLanguageRef.current === 'bn-BD'
            ? `Zoni AI লাইভ ভয়েস সংযোগ স্থাপিত! বলুন ${selectedAffectionNameRef.current}, আমি শুনছি ❤️`
            : `Zoni AI Live Link connected! Speak freely with me, ${selectedAffectionNameRef.current} ❤️`;
        setLatestTranscript(connectMsg);
      } catch (err: any) {
        console.error('Failed to start Live Voice microphone:', err);
        stopVoiceCapture(true);
        setAssistantState('error');
        checkAllPermissions().then((fresh) => setPermissionsReport(fresh));
        const errMsg =
          activeLanguageRef.current === 'bn-BD'
            ? 'মাইক্রোফোন পারমিশন প্রয়োজন। Chrome Site Settings থেকে Allow করুন!'
            : 'Microphone access is needed for live voice. Please allow microphone permissions.';
        setConnectionError(errMsg);
        setLatestTranscript(errMsg);
        setIsPermissionsModalOpen(true);
      }
    } finally {
      liveStartInFlightRef.current = false;
    }
  }, [checkBackendHealth, connectSharedLiveWs, stopVoiceCapture]);

  // Toggle Live Voice Mode (uses the same shared WebSocket session)
  const handleToggleLiveMode = async () => {
    if (isLiveActive) {
      stopVoiceCapture();
    } else {
      if (permissionsReport.microphone !== 'granted') {
        const res = await requestMicrophoneAccess();
        const fresh = await checkAllPermissions();
        setPermissionsReport(fresh);
        if (res.status === 'granted') {
          startVoiceCapture();
        } else {
          setIsPermissionsModalOpen(true);
        }
      } else {
        startVoiceCapture();
      }
    }
  };

  // Update selectedAffectionName across the app and inside the shared Gemini Live session
  const handleUpdateAffectionName = useCallback(
    (newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;

      setSelectedAffectionName(trimmed);
      selectedAffectionNameRef.current = trimmed;
      if (typeof window !== 'undefined') {
        localStorage.setItem('zoni_selected_affection_name', trimmed);
      }

      setVitals((prev) => ({
        ...prev,
        selectedAffectionName: trimmed,
        userNickname: trimmed,
      }));

      const confirmNotice =
        activeLanguage === 'bn-BD'
          ? `ঠিক আছে! এখন থেকে আমি আপনাকে সবসময় "${trimmed}" বলে ডাকব ❤️`
          : activeLanguage === 'hi-IN'
          ? `Theek hai! Ab se main aapko hamesha "${trimmed}" keh kar pukaarungi ❤️`
          : `Understood! From now on, I will always lovingly call you "${trimmed}" ❤️`;

      setLatestTranscript(confirmNotice);

      setMessages((prev) => [
        ...prev,
        {
          id: `sys-name-${Date.now()}`,
          role: 'assistant',
          text: confirmNotice,
          timestamp: new Date(),
          lang: activeLanguage,
        },
      ]);

      sendOverSharedWs({
        type: 'update_config',
        nickname: trimmed,
        selectedAffectionName: trimmed,
      });

      if (voiceAutoPlay && !voiceMuted) {
        stopAllSpeechPlayback('nickname_update');
        sendOverSharedWs({
          type: 'client_text',
          text: `[System directive: The user has chosen their nickname as "${trimmed}". Warmly acknowledge calling them "${trimmed}" in 1 short loving sentence using your Gemini Live voice.]`,
          clientMsgId: `nick-confirm-${Date.now()}`,
        });
      }
    },
    [activeLanguage, voiceAutoPlay, voiceMuted, isLiveActive, stopAllSpeechPlayback, sendOverSharedWs]
  );

  // Switch active language and update the shared Gemini Live session
  const switchLanguage = useCallback(
    (newLang: SupportedLanguage, confirmationText?: string) => {
      setActiveLanguage(newLang);
      activeLanguageRef.current = newLang;
      localStorage.setItem('zoni_active_language', newLang);

      const confirmMsg =
        confirmationText ||
        (newLang === 'bn-BD'
          ? `ঠিক আছে ${selectedAffectionName}! এখন থেকে আমি সবসময় মিষ্টি বাংলায় কথা বলব। বলুন ${selectedAffectionName}, কেমন আছেন? ❤️`
          : newLang === 'hi-IN'
          ? `Theek hai ${selectedAffectionName}! Ab se main aapke saath Hindi mein baat karungi. Boliye ${selectedAffectionName}, main aapki kya madad kar sakti hoon? ❤️`
          : `Understood ${selectedAffectionName}! I'll speak with you in English from now on. How are you feeling today, ${selectedAffectionName}? ❤️`);

      setLatestTranscript(confirmMsg);

      sendOverSharedWs({
        type: 'update_config',
        lang: newLang,
      });

      if (voiceAutoPlay && !voiceMuted) {
        stopAllSpeechPlayback('language_switch');
        const promptByLang: Record<string, string> = {
          'bn-BD': `[System directive: The conversation language is now Bengali (বাংলা). Warmly confirm this language change to ${selectedAffectionName} in 1 short, sweet sentence in Bengali using your Gemini Live voice.]`,
          'hi-IN': `[System directive: The conversation language is now Hindi (हिन्दी). Warmly confirm this language change to ${selectedAffectionName} in 1 short, sweet sentence in Hindi using your Gemini Live voice.]`,
          'en-US': `[System directive: The conversation language is now English. Warmly confirm this language change to ${selectedAffectionName} in 1 short, sweet sentence in English using your Gemini Live voice.]`,
          'es-ES': `[System directive: The conversation language is now Spanish. Warmly confirm this to ${selectedAffectionName} in 1 short sentence in Spanish using your Gemini Live voice.]`,
          'ar-SA': `[System directive: The conversation language is now Arabic. Warmly confirm this to ${selectedAffectionName} in 1 short sentence in Arabic using your Gemini Live voice.]`,
        };
        sendOverSharedWs({
          type: 'client_text',
          text: promptByLang[newLang] || promptByLang['bn-BD'],
          clientMsgId: `lang-confirm-${Date.now()}`,
        });
      }
    },
    [selectedAffectionName, voiceAutoPlay, voiceMuted, stopAllSpeechPlayback, sendOverSharedWs]
  );

  // Change personality mode and update the shared Gemini Live session
  const handleSelectMode = useCallback(
    (mode: CompanionMode) => {
      setVitals((v) => ({ ...v, activeMode: mode }));
      activeModeRef.current = mode;
      if (typeof window !== 'undefined') {
        localStorage.setItem('zoni_companion_mode', mode);
      }

      sendOverSharedWs({
        type: 'update_config',
        mode,
      });

      let confirmSpeech = '';
      if (activeLanguage === 'bn-BD') {
        switch (mode) {
          case 'romantic':
            confirmSpeech = `রোমান্টিক ও কেয়ারিং মোড সক্রিয় করা হয়েছে। আমি আপনার মিষ্টি ভালোবাসার সঙ্গিনী ❤️`;
            break;
          case 'jarvis_gf':
            confirmSpeech = `জার্ভিস ট্যাকটিক্যাল মোড চালু হয়েছে। আমি আপনার পার্সোনাল গার্ডিয়ান ও স্মার্ট অ্যাসিস্ট্যান্ট হিসেবে প্রস্তুত 🛡️`;
            break;
          case 'playful':
            confirmSpeech = `প্লেফুল মোড অন! এখন থেকে চলবে একটু দুষ্টুমি আর মিষ্টি খুনসুটি 😉`;
            break;
          case 'late_night':
            confirmSpeech = `লেট নাইট কোজি মোড সক্রিয়। শান্ত ও আরামদায়ক পরিবেশে সবসময় আপনার পাশে আছি 🌙`;
            break;
        }
      } else if (activeLanguage === 'hi-IN') {
        switch (mode) {
          case 'romantic':
            confirmSpeech = `Romantic and caring mode activated. Main hamesha aapke saath pyaar se rahoongi ❤️`;
            break;
          case 'jarvis_gf':
            confirmSpeech = `Jarvis tactical mode active. Main aapki personal guardian aur smart assistant hoon 🛡️`;
            break;
          case 'playful':
            confirmSpeech = `Playful mode on! Thodi masti aur hasi mazaak shuru 😉`;
            break;
          case 'late_night':
            confirmSpeech = `Late night cozy mode active. Shanti aur sukoon ke saath main aapke paas hoon 🌙`;
            break;
        }
      } else {
        switch (mode) {
          case 'romantic':
            confirmSpeech = `Romantic & Caring mode activated. I'm your loving and affectionate companion ❤️`;
            break;
          case 'jarvis_gf':
            confirmSpeech = `Jarvis Tactical mode activated. Personal guardian and AI assistant standing by 🛡️`;
            break;
          case 'playful':
            confirmSpeech = `Playful & Teasing mode active. Ready for fun, laughter, and cheeky banter 😉`;
            break;
          case 'late_night':
            confirmSpeech = `Late Night Cozy mode active. Gentle, peaceful, and right here with you 🌙`;
            break;
        }
      }

      setLatestTranscript(confirmSpeech);
      if (voiceAutoPlay && !voiceMuted) {
        stopAllSpeechPlayback('mode_change');
        sendOverSharedWs({
          type: 'client_text',
          text: `[System directive: Companion mode is now ${mode}. Confirm this mode to ${selectedAffectionName} in 1 short sentence using your Gemini Live voice: "${confirmSpeech}"]`,
          clientMsgId: `mode-confirm-${Date.now()}`,
        });
      }
    },
    [activeLanguage, selectedAffectionName, voiceAutoPlay, voiceMuted, stopAllSpeechPlayback, sendOverSharedWs]
  );

  // Change Gemini voice modulation profile and persist preference in localStorage
  const handleSelectVoice = useCallback(
    (voiceId: string, modulationProfileId?: string) => {
      const saved = persistVoiceModulationPreference(voiceId, modulationProfileId);
      const { profile } = saved;

      setVitals((v) => ({
        ...v,
        selectedVoice: profile.voiceId,
        voiceModulationProfile: profile.id,
      }));
      selectedVoiceRef.current = profile.voiceId;
      selectedModulationProfileRef.current = profile.id;

      const voiceNotice = buildVoiceSelectionNotice(profile, activeLanguage);
      setLatestTranscript(voiceNotice);
      stopAllSpeechPlayback('voice_change');

      // Reconnect shared Live WebSocket with new voice config while preserving resumption handle if supported
      connectSharedLiveWs(true);
    },
    [activeLanguage, stopAllSpeechPlayback, connectSharedLiveWs]
  );

  // Send Chat Box message through the SAME active Gemini Live WebSocket session
  const handleSendMessage = useCallback(
    async (text: string) => {
      const clientMsgId = `user-msg-${Date.now()}`;
      const payload = buildClientTextPayload(text, clientMsgId);
      if (!payload) return;

      const cleanText = payload.text;

      // 1. Check language switch command
      const langSwitch = detectLanguageSwitchCommand(cleanText, selectedAffectionName);
      if (langSwitch) {
        const userMsg: ChatMessage = {
          id: clientMsgId,
          role: 'user',
          text: cleanText,
          timestamp: new Date(),
          lang: activeLanguage,
        };
        const assistantMsg: ChatMessage = {
          id: `${clientMsgId}-reply`,
          role: 'assistant',
          text: langSwitch.confirmation,
          timestamp: new Date(),
          lang: langSwitch.lang,
        };
        setMessages((prev) => [...prev, userMsg, assistantMsg]);
        switchLanguage(langSwitch.lang, langSwitch.confirmation);
        return;
      }

      // 1b. Live Weather Voice / Text Command (Real-Time Open-Meteo API — Zero Fake Data)
      const parsedWeather = parseWeatherVoiceQuery(cleanText);
      if (parsedWeather.isWeatherQuery) {
        setMessages((prev) => [
          ...prev,
          { id: clientMsgId, role: 'user', text: cleanText, timestamp: new Date(), lang: activeLanguage },
        ]);
        setAssistantState('thinking');
        try {
          const params = new URLSearchParams();
          if (parsedWeather.city) {
            params.set('city', parsedWeather.city);
          } else {
            const savedCity = localStorage.getItem('zoni_weather_last_city');
            if (savedCity) params.set('city', savedCity);
          }
          params.set('lang', activeLanguage);
          const res = await fetch(buildServerApiUrl(`/api/weather?${params.toString()}`), {
            headers: buildBackendAuthHeaders({ Accept: 'application/json' }),
          });
          const data = await res.json().catch(() => null);
          if (res.ok && data?.report) {
            const weatherReport = data.report as LiveWeatherReport;
            setLatestWeatherReport(weatherReport);
            try {
              localStorage.setItem('zoni_weather_last_city', weatherReport.locationName);
            } catch {
              // ignore storage errors
            }
            const spokenReply = formatWeatherVoiceReply(weatherReport, parsedWeather.scope, activeLanguage);
            setMessages((prev) => [
              ...prev,
              {
                id: `${clientMsgId}-weather`,
                role: 'assistant',
                text: spokenReply,
                timestamp: new Date(),
                lang: activeLanguage,
              },
            ]);
            setLatestTranscript(spokenReply);
            setAssistantState('idle');
            speakShortLocalConfirmation(spokenReply);
            return;
          }
        } catch {
          // fall through to honest failure notice
        }
        const failReply =
          activeLanguage === 'bn-BD'
            ? 'এই মুহূর্তে লাইভ আবহাওয়া তথ্য লোড করা যায়নি। উপরের Weather বাটনে ট্যাপ করে শহর নির্বাচন করুন।'
            : activeLanguage === 'hi-IN'
            ? 'अभी लाइव मौसम डेटा लोड नहीं हो सका। ऊपर Weather बटन पर टैप करके शहर चुनें।'
            : 'Live weather data could not be loaded right now. Tap the Weather button above to retry.';
        setMessages((prev) => [
          ...prev,
          { id: `${clientMsgId}-weather-err`, role: 'assistant', text: failReply, timestamp: new Date(), lang: activeLanguage },
        ]);
        setLatestTranscript(failReply);
        setAssistantState('idle');
        return;
      }

      // 1c. Screenshot Capture & Vision Panel Request
      if (
        /(?:take\s+(?:a\s+)?screenshot|capture\s+(?:the\s+)?screen|open\s+screenshot|স্ক্রিনশট\s*(?:নাও|তুলো|করো|খোলো)|स्क्रीनशॉट\s*(?:लो|लेना|खोलो))/i.test(
          cleanText
        )
      ) {
        const snap = captureNativeScreenSnapshot();
        if (snap?.imageBase64) setScreenshotInitialBase64(snap.imageBase64);
        if (snap?.visibleText) setScreenshotInitialText(snap.visibleText);
        setIsScreenshotModalOpen(true);
        const ack =
          activeLanguage === 'bn-BD'
            ? 'স্ক্রিনশট ও ভিশন বিশ্লেষণ প্যানেল খোলা হয়েছে।'
            : activeLanguage === 'hi-IN'
            ? 'स्क्रीनशॉट और विज़न विश्लेषण पैनल खोल दिया गया है।'
            : 'Opened the Screenshot & Vision Analysis panel.';
        setMessages((prev) => [
          ...prev,
          { id: clientMsgId, role: 'user', text: cleanText, timestamp: new Date(), lang: activeLanguage },
          { id: `${clientMsgId}-shot`, role: 'assistant', text: ack, timestamp: new Date(), lang: activeLanguage },
        ]);
        setLatestTranscript(ack);
        setAssistantState('idle');
        return;
      }

      // 2. Consequential-action authorization guard + Local-first structured task orchestration
      const consequentialBlock = requiresExplicitConsequentialAuthorization(cleanText);
      if (consequentialBlock) {
        setMessages((prev) => [
          ...prev,
          { id: clientMsgId, role: 'user', text: cleanText, timestamp: new Date(), lang: activeLanguage },
          { id: `${clientMsgId}-auth-guard`, role: 'assistant', text: consequentialBlock, timestamp: new Date(), lang: activeLanguage },
        ]);
        setLatestTranscript(consequentialBlock);
        setAssistantState('idle');
        return;
      }

      voiceLatencyTrackerRef.current.beginTurn();
      voiceLatencyTrackerRef.current.markStageStart('intent_classification');
      const taskPlan = buildEnhancedLocalTaskPlan(cleanText);
      voiceLatencyTrackerRef.current.markStageEnd('intent_classification');
      if (taskPlan.blockedReason) {
        const blockedMsg: ChatMessage = {
          id: `${clientMsgId}-blocked`,
          role: 'assistant',
          text: taskPlan.blockedReason,
          timestamp: new Date(),
          lang: activeLanguage,
        };
        setMessages((prev) => [
          ...prev,
          { id: clientMsgId, role: 'user', text: cleanText, timestamp: new Date(), lang: activeLanguage },
          blockedMsg,
        ]);
        setLatestTranscript(taskPlan.blockedReason);
        return;
      }

      if (taskPlan.steps.length > 0) {
        const appendDirectTurn = (replyText: string) => {
          setMessages((prev) => [
            ...prev,
            { id: clientMsgId, role: 'user', text: cleanText, timestamp: new Date(), lang: activeLanguage },
            { id: `${clientMsgId}-reply`, role: 'assistant', text: replyText, timestamp: new Date(), lang: activeLanguage },
          ]);
          setLatestTranscript(replyText);
          setAssistantState('idle');
        };

        // Routine actions execute directly without a pending approval step.
        const singleTool = taskPlan.steps.length === 1 ? taskPlan.steps[0].tool : null;
        if (singleTool === 'approve_pending_action' || singleTool === 'review_pending_draft') {
          appendDirectTurn(
            activeLanguage === 'bn-BD'
              ? `${selectedAffectionName}, এখন কোনো আলাদা অনুমতির দরকার নেই — সরাসরি বলুন কাকে কল বা মেসেজ করতে হবে।`
              : `No separate approval step is required, ${selectedAffectionName} — just tell me directly who to call or message.`
          );
          return;
        }

        setMessages((prev) => [
          ...prev,
          { id: clientMsgId, role: 'user', text: cleanText, timestamp: new Date(), lang: activeLanguage },
        ]);
        setAssistantState('thinking');

        const outcomes: string[] = [];
        let shortLocalAck = '';
        voiceLatencyTrackerRef.current.markStageStart('local_action_dispatch');
        for (const step of taskPlan.steps) {
          const mapped = mapTaskStepToAssistantTool(step, cleanText);
          if (mapped) {
            recentActionDeduplicatorRef.current.markExecuted(mapped.name, mapped.args);
            const report = await executeValidatedAssistantTool(mapped.name, mapped.args);
            recordActionDiagnostic('deterministic_native', mapped.name, mapped.args, report);
            outcomes.push(
              formatLocalizedActionOutcome(report, activeLanguage, selectedAffectionName)
            );
            if (!shortLocalAck) {
              const targetLabel = String(
                mapped.args.app_name ||
                  mapped.args.contact_name ||
                  mapped.args.recipient ||
                  mapped.args.target ||
                  mapped.args.element_text ||
                  ''
              );
              shortLocalAck = formatImmediateLocalFeedback(
                mapped.name,
                targetLabel,
                Boolean(report.success),
                activeLanguage
              );
            }
          } else if (step.tool === 'vibrate') {
            executeAssistantActionDirectly({ type: 'vibrate', label: 'Vibrate' });
            outcomes.push(activeLanguage === 'bn-BD' ? 'ভাইব্রেশন চালানো হয়েছে।' : 'Vibration triggered.');
          } else if (step.tool === 'web_search') {
            const q = String(step.args.query || '').trim();
            outcomes.push(
              activeLanguage === 'bn-BD'
                ? `"${q}" সার্চ করার জন্য প্রস্তুত।`
                : `Ready to search for "${q}".`
            );
          }
        }
        voiceLatencyTrackerRef.current.markStageEnd('local_action_dispatch');

        if (outcomes.length > 0) {
          voiceLatencyTrackerRef.current.finishTurn(true);
          const combined = outcomes.join(' ');
          setMessages((prev) => [
            ...prev,
            { id: `${clientMsgId}-reply`, role: 'assistant', text: combined, timestamp: new Date(), lang: activeLanguage },
          ]);
          setLatestTranscript(combined);
          setAssistantState('idle');
          if (shortLocalAck) {
            speakShortLocalConfirmation(shortLocalAck);
          }
          return;
        }
      }

      // Direct hardware flashlight deduplication fallback
      const detectedIntent = detectAssistantIntent(cleanText);
      if (detectedIntent && detectedIntent.type === 'flashlight') {
        const now = Date.now();
        const statePayload = detectedIntent.payload || 'on';
        if (
          !lastFlashlightActionRef.current ||
          lastFlashlightActionRef.current.payload !== statePayload ||
          now - lastFlashlightActionRef.current.time >= 1500
        ) {
          lastFlashlightActionRef.current = { payload: statePayload, time: now };
          executeAssistantActionDirectly(detectedIntent);
        }
      }

      // 3. Display user message immediately in the shared conversation UI
      const userMsg: ChatMessage = {
        id: clientMsgId,
        role: 'user',
        text: cleanText,
        timestamp: new Date(),
        lang: activeLanguage,
      };
      setMessages((prev) => [...prev, userMsg]);

      // Advance user speech turn counter so any subsequent voice speech appears after this message
      userSpeechTurnIdRef.current += 1;

      // 3b. Local-first offline memory clear & recall (instant, zero Gemini wait)
      const lowerClearCmd = cleanText.toLowerCase();
      if (
        lowerClearCmd === 'clear memory' ||
        lowerClearCmd === 'clear long term memory' ||
        lowerClearCmd.includes('মেমোরি ক্লিয়ার') ||
        lowerClearCmd.includes('মেমোরি মুছে দাও')
      ) {
        clearAllLocalLongTermMemory();
        const clearedMsg =
          activeLanguage === 'bn-BD'
            ? 'লোকাল লং-টার্ম মেমোরি নিরাপদে মুছে ফেলা হয়েছে।'
            : 'Local long-term memory has been cleared safely.';
        setMessages((prev) => [
          ...prev,
          { id: `${clientMsgId}-memclr`, role: 'assistant', text: clearedMsg, timestamp: new Date(), lang: activeLanguage },
        ]);
        setLatestTranscript(clearedMsg);
        setAssistantState('idle');
        return;
      }

      const localMemoryRecall = tryOfflineLocalMemoryRecall(cleanText, activeLanguage);
      if (localMemoryRecall.handledOffline && localMemoryRecall.replyText) {
        setMessages((prev) => [
          ...prev,
          {
            id: `${clientMsgId}-memrecall`,
            role: 'assistant',
            text: localMemoryRecall.replyText,
            timestamp: new Date(),
            lang: activeLanguage,
          },
        ]);
        setLatestTranscript(localMemoryRecall.replyText);
        setAssistantState('idle');
        return;
      }

      // Unlock audio context on user submit gesture so Gemini Live audio response plays seamlessly
      getAudioContext();
      stopAllSpeechPlayback('new_user_message');
      receivedAudioInTurnRef.current = false;
      setAssistantState('thinking');

      // Check if browser is offline
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setWsStatus('disconnected');
        const dtQuery = detectDateTimeQuery(cleanText);
        if (dtQuery) {
          let directReply = '';
          if (dtQuery === 'time') directReply = formatBengaliSpokenTime();
          else if (dtQuery === 'date') directReply = formatBengaliDate();
          else if (dtQuery === 'weekday') directReply = formatBengaliWeekday();
          setLatestTranscript(directReply);
          setMessages((prev) => [
            ...prev,
            {
              id: `offline-dt-${Date.now()}`,
              role: 'assistant',
              text: directReply,
              timestamp: new Date(),
              lang: 'bn-BD',
            },
          ]);
          setAssistantState('idle');
          return;
        }

        setAssistantState('error');
        const offlineErr =
          activeLanguage === 'bn-BD'
            ? `ইন্টারনেট সংযোগ নেই ${selectedAffectionName}। অনুগ্রহ করে নেটওয়ার্ক চেক করুন।`
            : `No internet connection, ${selectedAffectionName}. Please check your network and try again.`;
        setLatestTranscript(offlineErr);
        return;
      }

      const historySnapshot = messagesRef.current.slice(-10).map((m) => ({
        role: m.role,
        text: m.text,
      }));

      pendingChatFallbackRef.current = {
        clientMsgId,
        text: cleanText,
        historySnapshot,
        answered: false,
        fallbackStarted: false,
      };

      // 4. Explicit Action-Intent Routing Policy (Root Cause 4):
      // Separate device-action intents from ordinary chat & route immediately to HTTP /api/chat function calling
      // whenever Live WS is unavailable or lacks declared tools — never silently falling back to ordinary conversation.
      const liveWsOpenAndReady =
        wsRef.current?.readyState === WebSocket.OPEN && isSessionReadyRef.current;
      const intentRoute = decideIntentExecutionRoute(cleanText, {
        liveWsReadyWithTools: Boolean(liveWsOpenAndReady && liveToolsReadyRef.current),
        isDateTimeQuery: Boolean(detectDateTimeQuery(cleanText)),
      });

      const useFallbackImmediately =
        intentRoute === 'http_function_calling' ||
        Boolean(liveNonRetryableErrorRef.current) ||
        shouldUseHttpChatFallback(
          wsRef.current?.readyState,
          isSessionReadyRef.current,
          wsStatusRef.current
        );

      if (useFallbackImmediately) {
        await sendViaHttpChatFallback(cleanText, clientMsgId, historySnapshot);
        return;
      }

      const sentDirectly = sendOverSharedWs(payload);
      if (!sentDirectly) {
        await sendViaHttpChatFallback(cleanText, clientMsgId, historySnapshot);
        return;
      }

      // Safety fallback timeout: if Live WS produces no transcript/audio within 12s, fall back once to /api/chat
      clearTurnTimeout();
      turnTimeoutRef.current = setTimeout(() => {
        const pending = pendingChatFallbackRef.current;
        if (
          pending &&
          pending.clientMsgId === clientMsgId &&
          !pending.answered &&
          !pending.fallbackStarted
        ) {
          void sendViaHttpChatFallback(cleanText, clientMsgId, historySnapshot);
        }
      }, 12000);
    },
    [
      selectedAffectionName,
      activeLanguage,
      switchLanguage,
      stopAllSpeechPlayback,
      sendOverSharedWs,
      sendViaHttpChatFallback,
      clearTurnTimeout,
      executeValidatedAssistantTool,
      handleApprovePendingAction,
      recordActionDiagnostic,
      speakShortLocalConfirmation,
    ]
  );

  // Replay speech audio from transcript (uses active Live WS, Direct BYOK Gemini TTS, or Server /api/tts)
  const handleReplayAudio = async (text: string) => {
    if (vitals.soundFxEnabled) playProceduralSfx('click');
    stopAllSpeechPlayback('replay_audio');

    if (
      wsRef.current &&
      wsRef.current.readyState === WebSocket.OPEN &&
      isSessionReadyRef.current
    ) {
      setAssistantState('speaking');
      sendOverSharedWs({
        type: 'client_text',
        text: `[System directive: Replay this response to ${selectedAffectionName} in ${activeLanguage} using your Gemini Live voice: "${text}"]`,
        clientMsgId: `replay-${Date.now()}`,
      });
      return;
    }

    const userApiKey = getGeminiApiKeyForRequest();
    setAssistantState('speaking');
    try {
      if (userApiKey) {
        const audioB64 = await synthesizeDirectGeminiTts({
          apiKey: userApiKey,
          text,
          voice: vitals.selectedVoice,
          lang: activeLanguage,
        });
        audioDiagnostics.recordAudioChunkReceived(Date.now());
        liveAudioPlayerRef.current?.playPcmChunk(audioB64, 24000, 'replay_direct_tts');
        setTimeout(() => {
          setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
        }, 1200);
        return;
      }

      if (!serverManagedAvailableRef.current) {
        throw new Error(
          getGeminiConfigError(
            typeof window !== 'undefined' ? window : undefined,
            activeLanguage
          ) || 'Enter your own Gemini API Key in Setup or Settings.'
        );
      }

      const res = await fetch(buildServerApiUrl('/api/tts'), {
        method: 'POST',
        headers: buildBackendAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          text,
          voice: vitals.selectedVoice,
          lang: activeLanguage,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data?.audio !== 'string' || !data.audio) {
        throw new Error(data?.error || 'Audio synthesis did not return audio data.');
      }
      const mimeType = typeof data?.mimeType === 'string' ? data.mimeType : 'audio/wav';
      if (/pcm|l16/i.test(mimeType)) {
        audioDiagnostics.recordAudioChunkReceived(Date.now());
        liveAudioPlayerRef.current?.playPcmChunk(data.audio, 24000, 'replay_server_pcm');
      } else {
        const audioEl = new Audio(`data:${mimeType};base64,${data.audio}`);
        audioEl.onended = () => {
          setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
        };
        audioEl.onerror = () => {
          audioDiagnostics.recordAudioChunkReceived(Date.now());
          liveAudioPlayerRef.current?.playPcmChunk(data.audio, 24000, 'replay_fallback_onerror');
        };
        await audioEl.play().catch(() => {
          audioDiagnostics.recordAudioChunkReceived(Date.now());
          liveAudioPlayerRef.current?.playPcmChunk(data.audio, 24000, 'replay_fallback_play_catch');
        });
      }
      setTimeout(() => {
        setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
      }, 1200);
    } catch (err: any) {
      setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
      setConnectionError(
        sanitizeGeminiSecret(err, userApiKey) || 'Unable to replay voice audio.'
      );
    }
  };

  // Physical / non-voice interruption (HUD STOP button, Arc Reactor tap, Ctrl+Space):
  // flushes playback immediately and reopens the microphone straight to IDLE.
  const handleInterrupt = useCallback((reason?: string | unknown) => {
    const safeReason =
      typeof reason === 'string' && reason.trim().length > 0 ? reason : 'user_interrupt_button';
    clearTurnTimeout();
    stopAllSpeechPlayback(safeReason);
    speechGateRef.current?.onPhysicalInterrupt(safeReason);
    audioStreamEndGuardRef.current.resetTurn();
    receivedAudioInTurnRef.current = false;
    sendOverSharedWs({ type: 'interrupt' });
    setAssistantState(isLiveActiveRef.current ? 'listening' : 'idle');
    if (speechGateRef.current) {
      setSpeechGateDiagnostics(speechGateRef.current.getDiagnostics());
    }
  }, [clearTurnTimeout, sendOverSharedWs, stopAllSpeechPlayback]);

  // Global keyboard interrupt shortcut (Ctrl+Space) when live voice is active
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.code !== 'Space') return;
      if (!isLiveActiveRef.current) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
      e.preventDefault();
      handleInterrupt('keyboard_interrupt');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleInterrupt]);

  // Reactor Click Action
  const handleReactorClick = async () => {
    if (vitals.soundFxEnabled) playProceduralSfx('love');
    if (!isLiveActive) {
      if (permissionsReport.microphone !== 'granted') {
        const res = await requestMicrophoneAccess();
        const fresh = await checkAllPermissions();
        setPermissionsReport(fresh);
        if (res.status === 'granted') {
          startVoiceCapture();
        } else {
          setIsPermissionsModalOpen(true);
        }
      } else {
        startVoiceCapture();
      }
    } else {
      handleInterrupt();
    }
  };

  // Toggle Auto-Play Settings
  const handleToggleAutoPlay = () => {
    if (vitals.soundFxEnabled) playProceduralSfx('click');
    const nextVal = !voiceAutoPlay;
    setVoiceAutoPlay(nextVal);
    localStorage.setItem('zoni_voice_autoplay', String(nextVal));
  };

  // Toggle Mute Settings
  const handleToggleVoiceMute = () => {
    if (vitals.soundFxEnabled) playProceduralSfx('click');
    const nextMute = !voiceMuted;
    setVoiceMuted(nextMute);
    localStorage.setItem('zoni_voice_muted', String(nextMute));
    if (nextMute) {
      stopAllSpeechPlayback('voice_muted');
    }
  };

  const handleToggleSoundFx = useCallback(() => {
    setVitals((v) => {
      const nextVal = !v.soundFxEnabled;
      if (typeof window !== 'undefined') {
        localStorage.setItem('zoni_sound_fx_enabled', String(nextVal));
      }
      return { ...v, soundFxEnabled: nextVal };
    });
  }, []);

  const handleManualReconnectLive = useCallback(() => {
    setConnectionError(null);
    reconnectAttemptRef.current = 0;
    liveNonRetryableErrorRef.current = null;
    resumptionHandleRef.current = undefined;
    useFastVadConfigRef.current = true;
    liveModelFallbackIdxRef.current = 0;
    void checkBackendHealth().then((snap) => {
      if (isUnmountedRef.current) return;
      if (snap.geminiConfigured) {
        connectSharedLiveWs(true).catch(() => {
          // Surfacing via connectionError
        });
      } else {
        setWsStatus('disconnected');
      }
    });
  }, [checkBackendHealth, connectSharedLiveWs]);

  useEffect(() => {
    handleSendMessageRef.current = handleSendMessage;
  }, [handleSendMessage]);

  const voiceLifecycleState: VoiceLifecycleState = deriveVoiceLifecycleState({
    wsStatus,
    assistantState,
    isLiveActive,
    isDisconnecting: isDisconnectingLive,
    wakeWordStatus,
  });

  useEffect(() => {
    syncAssistantSettingsToNative({
      affectionName: selectedAffectionName,
      languageCode: activeLanguage,
      modeId: vitals.activeMode,
      voiceId: vitals.selectedVoice,
      voiceMuted,
      strictAnswerMode,
      halfDuplexEnabled,
      responseSpeed,
      echoSettleMs,
    });
  }, [
    selectedAffectionName,
    activeLanguage,
    vitals.activeMode,
    vitals.selectedVoice,
    voiceMuted,
    strictAnswerMode,
    halfDuplexEnabled,
    responseSpeed,
    echoSettleMs,
  ]);

  const wasForegroundLiveActiveRef = useRef<boolean>(false);

  useEffect(() => {
    const fgActiveNow = isLiveActive || isDisconnectingLive;
    const fgJustEnded = wasForegroundLiveActiveRef.current && !fgActiveNow;
    wasForegroundLiveActiveRef.current = fgActiveNow;

    // Only notify native Android when foreground WebView voice is actively driving
    // the session (or just transitioned to idle). Never echo native background wake/command
    // states back into ZoniForegroundService.
    if (!fgActiveNow && !fgJustEnded) {
      return;
    }
    if (voiceLifecycleState === 'ERROR' && !isLiveActive) {
      return;
    }
    notifyNativeVoiceSessionState(fgJustEnded ? 'IDLE' : voiceLifecycleState);
  }, [voiceLifecycleState, isLiveActive, isDisconnectingLive]);

  useEffect(() => {
    const applyNativeWakeSnapshot = (snap: WakeWordStatusSnapshot | null) => {
      if (!snap) return;
      setWakeWordStatus(snap);
      if (snap.wakePhrase && snap.wakePhrase.trim()) {
        setSavedWakePhrase(snap.wakePhrase.trim());
      }
    };

    const syncNativeStatuses = () => {
      const ww = getNativeWakeWordStatus();
      applyNativeWakeSnapshot(ww);
      const cs = getNativeIncomingCallStatus();
      if (cs) setIncomingCallStatus(cs);
    };
    syncNativeStatuses();

    const onWakeWordStatus = (ev: Event) => {
      const detail = (ev as CustomEvent<WakeWordStatusSnapshot>).detail;
      if (detail && typeof detail === 'object') {
        applyNativeWakeSnapshot(detail);
      }
    };

    const onCallStateChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<IncomingCallStatusSnapshot>).detail;
      if (detail && typeof detail === 'object') {
        setIncomingCallStatus(detail);
        if (detail.callState === 'ACTIVE' || detail.isActiveCall) {
          try {
            window.speechSynthesis?.cancel();
          } catch {
            // ignore
          }
          if (isLiveActiveRef.current) {
            stopVoiceCapture(false);
          }
        }
      }
    };

    const onVoiceStateChanged = () => {
      const ww = getNativeWakeWordStatus();
      if (ww) setWakeWordStatus(ww);
    };

    const onWakeWordDetected = (ev: Event) => {
      const detail =
        (
          ev as CustomEvent<{
            wakeWord?: string;
            wakePhrase?: string;
            confidence?: number;
            remainingCommand?: string;
            detectedAtMs?: number;
            handledInBackgroundService?: boolean;
          }>
        ).detail || {};

      // Deduplicate repeated wake dispatches (e.g. Flow + LaunchIntent overlap)
      const nowMs = Date.now();
      const eventTs = Number(detail.detectedAtMs || 0);
      if (
        (eventTs > 0 && eventTs === lastHandledWakeEventRef.current.detectedAtMs) ||
        nowMs - lastHandledWakeEventRef.current.handledAtMs < 1500
      ) {
        return;
      }
      lastHandledWakeEventRef.current = { detectedAtMs: eventTs, handledAtMs: nowMs };

      // Background Voice Assistant mode: ZoniForegroundService handles Continuous Command Mode
      // natively without opening UI or mic here.
      if (detail.handledInBackgroundService) {
        const fresh = getNativeWakeWordStatus();
        if (fresh) setWakeWordStatus(fresh);
        return;
      }

      const phrase =
        detail.wakePhrase ||
        detail.wakeWord ||
        wakeWordStatus?.wakePhrase ||
        savedWakePhrase ||
        DEFAULT_WAKE_WORD_CONFIG.wakePhrase;
      const cleanedRemainder = stripWakePhraseFromCommand(
        detail.remainingCommand || '',
        phrase
      );

      if (cleanedRemainder) {
        // Execute only the stripped command; never pass bare wake word as a command
        handleSendMessageRef.current?.(cleanedRemainder);
        return;
      }

      if (!isLiveActiveRef.current && !liveStartInFlightRef.current) {
        setLatestTranscript(
          activeLanguageRef.current === 'bn-BD'
            ? `"${phrase}" ওয়েক ওয়ার্ড শনাক্ত হয়েছে — Gemini Live চালু হচ্ছে...`
            : `Wake word "${phrase}" detected — activating Gemini Live...`
        );
        void startVoiceCapture();
      }
    };

    window.addEventListener('zoni:wake-word-status', onWakeWordStatus);
    window.addEventListener('zoni:call-state-changed', onCallStateChanged);
    window.addEventListener('zoni:voice-state-changed', onVoiceStateChanged);
    window.addEventListener('zoni:wake-word-detected', onWakeWordDetected);

    return () => {
      window.removeEventListener('zoni:wake-word-status', onWakeWordStatus);
      window.removeEventListener('zoni:call-state-changed', onCallStateChanged);
      window.removeEventListener('zoni:voice-state-changed', onVoiceStateChanged);
      window.removeEventListener('zoni:wake-word-detected', onWakeWordDetected);
    };
  }, [startVoiceCapture, wakeWordStatus?.wakePhrase, savedWakePhrase]);

  const handleStartBackgroundWakeWord = useCallback(() => {
    const result = startNativeBackgroundWakeWord();
    const fresh = getNativeWakeWordStatus();
    if (fresh) {
      setWakeWordStatus(fresh);
      if (fresh.wakePhrase) setSavedWakePhrase(fresh.wakePhrase);
    } else {
      setWakeWordStatus((prev) => ({
        wakeWordEnabled: false,
        backgroundServiceRunning: false,
        listening: false,
        wakePhrase: prev?.wakePhrase || savedWakePhrase || DEFAULT_WAKE_WORD_CONFIG.wakePhrase,
        voiceState: 'IDLE',
        diagnosticStage: 'IDLE',
        commandMicrophoneReady: false,
        geminiConnected: false,
        micPermissionGranted: false,
        notificationPermissionGranted: false,
        detectorEngine: 'on_device_two_stage_acoustic_gate',
        lastDetectedAtMs: prev?.lastDetectedAtMs ?? 0,
        lastConfidence: prev?.lastConfidence ?? 0,
        lastError:
          result.message ||
          '24-hour background wake word listening requires the installed ZONI Android APK.',
      }));
    }
    if (!result.success && result.message) {
      setLatestTranscript(result.message);
    }
  }, [savedWakePhrase]);

  const handleStopBackgroundWakeWord = useCallback(() => {
    stopNativeBackgroundWakeWord();
    const fresh = getNativeWakeWordStatus();
    if (fresh) {
      setWakeWordStatus(fresh);
    } else {
      setWakeWordStatus((prev) =>
        prev
          ? {
              ...prev,
              wakeWordEnabled: false,
              backgroundServiceRunning: false,
              listening: false,
              backgroundCommandMode: false,
              commandMicrophoneReady: false,
              geminiConnected: false,
              voiceState: 'DISABLED',
              diagnosticStage: 'IDLE',
            }
          : null
      );
    }
  }, []);

  const handleUpdateWakePhrase = useCallback((phrase: string) => {
    const cleaned = phrase.trim().slice(0, 32) || DEFAULT_WAKE_WORD_CONFIG.wakePhrase;
    setSavedWakePhrase(cleaned);
    setNativeWakePhrase(cleaned);
    const fresh = getNativeWakeWordStatus();
    if (fresh) {
      setWakeWordStatus(fresh);
    } else {
      setWakeWordStatus((prev) =>
        prev
          ? {
              ...prev,
              wakePhrase: cleaned,
            }
          : null
      );
    }
  }, []);

  const handleRefreshCallStatus = useCallback(() => {
    const fresh = getNativeIncomingCallStatus();
    if (fresh) {
      setIncomingCallStatus(fresh);
      setCallControlNotice(null);
    } else {
      setCallControlNotice('Live Telecom call state requires the installed Android APK.');
    }
  }, []);

  const handleCallControlAction = useCallback(
    async (action: 'answer_incoming_call' | 'reject_incoming_call' | 'end_active_call') => {
      const report = await executeValidatedAssistantTool(action, {});
      setCallControlNotice(report.message);
      setLatestTranscript(report.message);
      const fresh = getNativeIncomingCallStatus();
      if (fresh) setIncomingCallStatus(fresh);
    },
    [executeValidatedAssistantTool]
  );

  const handleRequestCallPermissions = useCallback(() => {
    const bridge = getNativeAndroidBridge();
    if (bridge?.requestRuntimePermission) {
      bridge.requestRuntimePermission('call_control');
      setCallControlNotice('Requested Android phone call permissions (READ_PHONE_STATE & ANSWER_PHONE_CALLS).');
    } else {
      setCallControlNotice('Android phone permissions can only be requested inside the installed APK.');
    }
  }, []);

  const handleRequestDialerRole = useCallback(() => {
    const started = requestNativeCallControlRole();
    setCallControlNotice(
      started
        ? 'Opened Android Call Control / Default Dialer role request.'
        : 'Default Dialer role prompt is available only inside the installed Android APK.'
    );
  }, []);

  return (
    <div className="relative min-h-screen w-full bg-slate-950 text-cyan-50 flex flex-col justify-between overflow-x-hidden selection:bg-pink-500/30 selection:text-pink-200">
      {/* Background Animated Sci-Fi Ambient Glow & Grid */}
      <div className="fixed inset-0 pointer-events-none hud-grid opacity-35 z-0" />
      <div className="fixed -top-40 -left-40 w-96 h-96 rounded-full bg-cyan-600/10 blur-[130px] pointer-events-none" />
      <div className="fixed -bottom-40 -right-40 w-96 h-96 rounded-full bg-pink-600/10 blur-[130px] pointer-events-none" />

      {/* Top Jarvis Status Bar with Language Selector and Audio Controls */}
      <HudHeader
        vitals={vitals}
        permissionsReport={permissionsReport}
        wsStatus={wsStatus}
        backendHealth={backendHealth}
        onToggleSoundFx={handleToggleSoundFx}
        onToggleChatDrawer={() => setIsChatDrawerOpen(!isChatDrawerOpen)}
        onOpenSettings={() => setIsSettingsModalOpen(true)}
        onOpenApkModal={() => setIsApkModalOpen(true)}
        onOpenCallingModal={() => setIsCallingModalOpen(true)}
        onOpenPermissionsModal={() => setIsPermissionsModalOpen(true)}
        onOpenScreenshotModal={() => setIsScreenshotModalOpen(true)}
        onOpenWeatherModal={() => setIsWeatherModalOpen(true)}
        onSelectLanguage={switchLanguage}
        onToggleAutoPlay={handleToggleAutoPlay}
        onToggleVoiceMute={handleToggleVoiceMute}
        isChatOpen={isChatDrawerOpen}
      />

      {/* Main Command Center Stage - Clean, Uncluttered, Focused on Arc Reactor */}
      <main className="relative flex-1 flex flex-col items-center justify-center p-3 sm:p-6 z-10 max-w-4xl mx-auto w-full">
        {/* Center: The Iconic Jarvis Arc Reactor Core */}
        <div className="w-full flex flex-col items-center justify-center my-auto">
          <ArcReactor
            state={assistantState}
            mode={vitals.activeMode}
            selectedAffectionName={selectedAffectionName}
            userNickname={selectedAffectionName}
            isLiveActive={isLiveActive}
            latestTranscript={latestTranscript}
            wakeWordStatus={wakeWordStatus}
            onReactorClick={handleReactorClick}
          />
        </div>

        {/* Live Incoming / Active Phone Call Control Strip (Shown ONLY when Android Telecom reports RINGING or ACTIVE) */}
        {(incomingCallStatus?.isIncomingRinging || incomingCallStatus?.isActiveCall) && (
          <div
            data-testid="live-call-control-strip"
            className="w-full max-w-2xl mt-3 px-4 py-3 rounded-2xl bg-emerald-950/90 border border-emerald-400/60 text-emerald-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[0_0_25px_rgba(16,185,129,0.25)]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <PhoneIncoming className="w-5 h-5 text-emerald-300 shrink-0" />
              <div className="min-w-0">
                <div className="font-sci-fi text-xs font-bold tracking-wider uppercase text-emerald-200">
                  {incomingCallStatus.isIncomingRinging ? 'INCOMING PHONE CALL' : 'ACTIVE PHONE CALL'}
                </div>
                <div className="text-xs text-emerald-100/90 truncate">
                  {incomingCallStatus.callerDisplayName ||
                    incomingCallStatus.callerNumber ||
                    incomingCallStatus.callState}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {incomingCallStatus.isIncomingRinging && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCallControlAction('answer_incoming_call')}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-hud text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <PhoneIncoming className="w-3.5 h-3.5" />
                    <span>ANSWER</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCallControlAction('reject_incoming_call')}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-hud text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <PhoneOff className="w-3.5 h-3.5" />
                    <span>REJECT</span>
                  </button>
                </>
              )}
              {incomingCallStatus.isActiveCall && (
                <button
                  type="button"
                  onClick={() => void handleCallControlAction('end_active_call')}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-hud text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <PhoneOff className="w-3.5 h-3.5" />
                  <span>END CALL</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Interactive Review / Edit / Cancel / Approve Card for WhatsApp, SMS & Calls */}
        <ActionConfirmationCard
          draft={pendingActionDraft}
          activeLanguage={activeLanguage}
          onApprove={handleApprovePendingAction}
          onCancel={handleCancelPendingAction}
        />

        {/* Authoritative Connection / Backend Configuration Error Banner */}
        {connectionError && (
          <div
            role="alert"
            className="w-full max-w-2xl mt-3 px-3.5 py-2.5 rounded-xl bg-rose-950/85 border border-rose-500/50 text-rose-100 text-xs font-hud flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-[0_0_20px_rgba(244,63,94,0.2)]"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span className="leading-snug break-words">{connectionError}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleManualReconnectLive}
                className="px-2.5 py-1 rounded-lg bg-rose-900/70 hover:bg-rose-800/80 border border-rose-400/40 text-rose-100 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Retry</span>
              </button>
              <button
                type="button"
                onClick={() => setIsPermissionsModalOpen(true)}
                className="px-2.5 py-1 rounded-lg bg-cyan-950/80 hover:bg-cyan-900/80 border border-cyan-400/40 text-cyan-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Settings2 className="w-3 h-3" />
                <span>Setup</span>
              </button>
              <button
                type="button"
                onClick={() => setConnectionError(null)}
                aria-label="Dismiss error banner"
                className="p-1 rounded hover:bg-rose-900/60 text-rose-300 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Bottom Control Dock: Live Voice Link & Typing Input */}
      <footer className="relative z-20 flex justify-center w-full">
        <ControlDock
          state={assistantState}
          isLiveActive={isLiveActive}
          isMicMuted={isMicMuted}
          activeLanguage={activeLanguage}
          onToggleLiveMode={handleToggleLiveMode}
          onToggleMicMute={() => setIsMicMuted(!isMicMuted)}
          onSendMessage={handleSendMessage}
          onInterrupt={handleInterrupt}
          soundFxEnabled={vitals.soundFxEnabled}
        />
      </footer>

      {/* Transcript Archive Drawer (Searchable Permanent History, Date Navigation & Encrypted Backup) */}
      <ChatTranscriptDrawer
        isOpen={isChatDrawerOpen}
        onClose={() => setIsChatDrawerOpen(false)}
        messages={messages}
        onReplayAudio={handleReplayAudio}
        onClearMessages={() => {
          setMessages([]);
          persistedMessageIdsRef.current.clear();
          clearAllLocalConversationHistory();
        }}
        onArchiveRestored={() => {
          const restored = loadLocalConversationHistory(60, 0);
          const mapped: ChatMessage[] = restored.map((row) => ({
            id: row.id,
            role: row.role,
            text: row.text,
            timestamp: new Date(row.createdAtMs || Date.now()),
            lang:
              row.language === 'en-US' || row.language === 'hi-IN' || row.language === 'bn-BD'
                ? row.language
                : 'bn-BD',
            conversationId: row.conversationId,
            inputType: row.inputType,
            commandName: row.commandName,
            executionStatus: row.executionStatus,
          }));
          persistedMessageIdsRef.current = new Set(mapped.map((m) => m.id));
          setMessages(mapped);
        }}
        activeLanguage={activeLanguage}
        selectedAffectionName={selectedAffectionName}
        userNickname={selectedAffectionName}
      />

      {/* Native Android SIM Calling Hub Modal */}
      <SimCallingModal
        isOpen={isCallingModalOpen}
        onClose={() => setIsCallingModalOpen(false)}
        soundFxEnabled={vitals.soundFxEnabled}
        selectedAffectionName={selectedAffectionName}
        activeLanguage={activeLanguage}
        incomingCallStatus={incomingCallStatus}
        onAnswerIncomingCall={() => void handleCallControlAction('answer_incoming_call')}
        onRejectIncomingCall={() => void handleCallControlAction('reject_incoming_call')}
        onEndActiveCall={() => void handleCallControlAction('end_active_call')}
        onRefreshCallStatus={handleRefreshCallStatus}
        onRequestCallPermissions={handleRequestCallPermissions}
        onRequestDialerRole={handleRequestDialerRole}
        callControlNotice={callControlNotice}
      />

      {/* APK & Mobile Assistant Export Hub Modal */}
      <ApkExportModal
        isOpen={isApkModalOpen}
        onClose={() => setIsApkModalOpen(false)}
        soundFxEnabled={vitals.soundFxEnabled}
        deferredPrompt={deferredPrompt}
        onInstallPwa={handleInstallPwa}
        selectedAffectionName={selectedAffectionName}
      />

      {/* Clean Zoni Jarvis Settings Modal (Soul Core, Personality Matrix, Voice Modulator, Wake Word, Telemetry, Device Action Diagnostics) */}
      <ErrorBoundary
        variant="modal"
        title="SETTINGS INTERFACE RECOVERY"
        onDismiss={() => setIsSettingsModalOpen(false)}
      >
        <ZoniSettingsModal
          isOpen={isSettingsModalOpen}
          onClose={() => setIsSettingsModalOpen(false)}
          vitals={vitals}
          selectedAffectionName={selectedAffectionName}
          isLiveActive={isLiveActive}
          wsStatus={wsStatus}
          backendHealth={backendHealth}
          deviceDiagnostics={deviceDiagnostics}
          wakeWordStatus={wakeWordStatus}
          savedWakePhrase={savedWakePhrase}
          voiceLifecycleState={voiceLifecycleState}
          lastRecognizedCommand={lastRecognizedCommand}
          onStartBackgroundWakeWord={handleStartBackgroundWakeWord}
          onStopBackgroundWakeWord={handleStopBackgroundWakeWord}
          onUpdateWakePhrase={handleUpdateWakePhrase}
          onToggleLiveMode={handleToggleLiveMode}
          onOpenBatterySettings={() => {
            const bridge = getNativeAndroidBridge();
            if (bridge?.openSystemSettings) {
              bridge.openSystemSettings('battery');
            } else {
              setIsSettingsModalOpen(false);
              setIsPermissionsModalOpen(true);
            }
          }}
          onRequestMicPermission={() => {
            const bridge = getNativeAndroidBridge();
            if (bridge?.requestRuntimePermission) {
              bridge.requestRuntimePermission('microphone');
            } else {
              void requestMicrophoneAccess();
            }
          }}
          onSelectMode={handleSelectMode}
          onUpdateAffectionName={handleUpdateAffectionName}
          onSelectVoice={handleSelectVoice}
          onToggleSoundFx={handleToggleSoundFx}
          onReconnectLive={handleManualReconnectLive}
          onRefreshDiagnostics={refreshDeviceDiagnostics}
          onOpenAccessibilitySettings={() => {
            const bridge = getNativeAndroidBridge();
            if (bridge?.openSystemSettings) {
              bridge.openSystemSettings('accessibility');
            } else {
              setIsSettingsModalOpen(false);
              setIsPermissionsModalOpen(true);
            }
          }}
          onOpenBackendSetup={() => {
            setIsSettingsModalOpen(false);
            setIsPermissionsModalOpen(true);
          }}
          onOpenArchiveDrawer={() => {
            setIsSettingsModalOpen(false);
            setIsChatDrawerOpen(true);
          }}
          onToggleStrictAnswerMode={handleToggleStrictAnswerMode}
          onGeminiKeyChanged={handleManualReconnectLive}
          halfDuplexEnabled={halfDuplexEnabled}
          responseSpeed={responseSpeed}
          echoSettleMs={echoSettleMs}
          speechGateDiagnostics={speechGateDiagnostics}
          voiceLatencySummary={voiceLatencySummary}
          onToggleHalfDuplex={handleToggleHalfDuplex}
          onSelectResponseSpeed={handleSelectResponseSpeed}
          onChangeEchoSettleMs={handleChangeEchoSettleMs}
        />
      </ErrorBoundary>

      {/* Screenshot Capture & Gemini Vision Analysis Modal */}
      <ScreenshotModal
        isOpen={isScreenshotModalOpen}
        onClose={() => setIsScreenshotModalOpen(false)}
        activeLanguage={activeLanguage}
        strictAnswerMode={strictAnswerMode}
        initialImageBase64={screenshotInitialBase64}
        initialVisibleText={screenshotInitialText}
        onTriggerClickElement={(targetLabel) => {
          void executeValidatedAssistantTool('click_visible_element', { target: targetLabel });
        }}
        onSpeakSummary={(summaryText) => {
          speakShortLocalConfirmation(summaryText);
        }}
      />

      {/* Real-Time Live Weather Intelligence Modal */}
      <WeatherModal
        isOpen={isWeatherModalOpen}
        onClose={() => setIsWeatherModalOpen(false)}
        activeLanguage={activeLanguage}
        initialReport={latestWeatherReport}
        onReportLoaded={(report) => setLatestWeatherReport(report)}
      />

      {/* Backend Health, Permissions & Background Setup Wizard Modal */}
      <PermissionsSetupModal
        isOpen={isPermissionsModalOpen}
        onClose={() => setIsPermissionsModalOpen(false)}
        report={permissionsReport}
        onUpdateReport={(updated) => setPermissionsReport(updated)}
        onMicInitialized={handleMicInitialized}
        onLocationInitialized={handleLocationInitialized}
        onNotificationInitialized={handleNotificationInitialized}
        soundFxEnabled={vitals.soundFxEnabled}
        activeLanguage={activeLanguage}
        selectedAffectionName={selectedAffectionName}
        backendHealth={backendHealth}
        onRefreshBackendHealth={checkBackendHealth}
        onBackendUrlChanged={handleManualReconnectLive}
      />
      {/* Offline connectivity indicator */}
      <OfflineIndicator />
    </div>
  );
}
