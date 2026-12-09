import React, { useState, useEffect } from 'react';
import { CompanionMode, SystemVitals } from '../types';
import { playProceduralSfx } from '../utils/audio';
import { PREDEFINED_AFFECTION_OPTIONS } from './GfStatusPanel';
import { WsConnectionStatus } from '../utils/liveSessionProtocol';
import {
  deleteBackendApiToken,
  deleteGeminiApiKey,
  getBackendApiTokenStatus,
  getGeminiApiKeyForRequest,
  getGeminiApiKeyStatus,
  saveBackendApiToken,
  saveGeminiApiKey,
  type ServerHealthSnapshot,
} from '../utils/apiConfig';
import { verifyDirectGeminiApiKey } from '../utils/geminiDirectClient';
import type { DeviceActionDiagnosticsState } from '../utils/liveToolRelay';
import { ASSISTANT_TOOL_SPECS } from '../utils/assistantActionRegistry';
import {
  MAX_ECHO_SETTLE_MS,
  MIN_ECHO_SETTLE_MS,
  RESPONSE_SPEED_SILENCE_MS,
  type AssistantSpeechGateDiagnostics,
  type ResponseSpeedPreset,
} from '../utils/assistantSpeechGate';
import type { VoiceLatencySummary } from '../utils/voiceLatency';
import {
  DEFAULT_WAKE_WORD_CONFIG,
  deriveHandsFreeStatusLabel,
  deriveWakeDiagnosticsPanel,
  deriveWakeWordErrorReason,
  deriveWakeWordSectionState,
  type WakeWordStatusSnapshot,
  type VoiceLifecycleState,
} from '../utils/voiceLifecycle';
import {
  X,
  Settings,
  Heart,
  Shield,
  Moon,
  Smile,
  Mic,
  Mic2,
  Radio,
  Check,
  Edit2,
  Volume2,
  VolumeX,
  RefreshCw,
  AlertTriangle,
  Activity,
  ExternalLink,
  Power,
  Battery,
  Bell,
  Play,
  Square,
  ShieldCheck,
  Save,
  Key,
  Eye,
  EyeOff,
  Trash2,
  Database,
  Sliders,
  Zap,
  Volume1,
  Lock,
} from 'lucide-react';
import { getPermanentStorageHealth } from '../utils/localMemory';
import type { PermanentStorageHealth } from '../utils/permanentMemoryBackup';
import {
  GEMINI_VOICE_MODULATION_PROFILES,
  resolveVoiceModulationProfile,
  type VoiceModulationProfile,
} from '../utils/voiceModulation';
import {
  activateNativeBackgroundCommandMode,
  clearNativeSpeakerVoiceprint,
  getNativeSpeakerVerificationStatus,
  getNativeVolumeButtonGestureConfig,
  setNativeSpeakerVerificationConfig,
  setNativeStrictAnswerMode,
  setNativeVolumeButtonGestureConfig,
  type NativeSpeakerVerificationStatus,
  type NativeVolumeButtonGestureConfig,
  type NativeVolumeGestureType,
} from '../utils/androidBridge';
import {
  SmartSocketControlPanel,
  type SmartSocketSummarySnapshot,
} from './SmartSocketControlPanel';

export type GeminiConnectionSnapshot = ServerHealthSnapshot;
export type BackendHealthSnapshot = ServerHealthSnapshot;

interface ZoniSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  vitals: SystemVitals;
  selectedAffectionName: string;
  isLiveActive: boolean;
  wsStatus?: WsConnectionStatus;
  backendHealth?: GeminiConnectionSnapshot | null;
  deviceDiagnostics?: DeviceActionDiagnosticsState;
  onSelectMode: (mode: CompanionMode) => void;
  onUpdateAffectionName: (name: string) => void;
  onSelectVoice: (voice: string, modulationProfileId?: string) => void;
  onToggleSoundFx?: () => void;
  onReconnectLive?: () => void;
  onOpenBackendSetup?: () => void;
  onRefreshDiagnostics?: () => void;
  onOpenAccessibilitySettings?: () => void;
  onGeminiKeyChanged?: () => void;
  wakeWordStatus?: WakeWordStatusSnapshot | null;
  savedWakePhrase?: string;
  voiceLifecycleState?: VoiceLifecycleState;
  lastRecognizedCommand?: string;
  onStartBackgroundWakeWord?: () => void;
  onStopBackgroundWakeWord?: () => void;
  onUpdateWakePhrase?: (phrase: string) => void;
  onToggleLiveMode?: () => void;
  onOpenBatterySettings?: () => void;
  onRequestMicPermission?: () => void;
  onOpenArchiveDrawer?: () => void;
  onToggleStrictAnswerMode?: (enabled: boolean) => void;
  halfDuplexEnabled?: boolean;
  responseSpeed?: ResponseSpeedPreset;
  echoSettleMs?: number;
  speechGateDiagnostics?: AssistantSpeechGateDiagnostics | null;
  voiceLatencySummary?: VoiceLatencySummary | null;
  onToggleHalfDuplex?: (enabled: boolean) => void;
  onSelectResponseSpeed?: (preset: ResponseSpeedPreset) => void;
  onChangeEchoSettleMs?: (ms: number) => void;
}

export const ZoniSettingsModal: React.FC<ZoniSettingsModalProps> = ({
  isOpen,
  onClose,
  vitals,
  selectedAffectionName,
  isLiveActive,
  wsStatus = 'disconnected',
  backendHealth,
  deviceDiagnostics,
  onSelectMode,
  onUpdateAffectionName,
  onSelectVoice,
  onToggleSoundFx,
  onReconnectLive,
  onOpenBackendSetup,
  onRefreshDiagnostics,
  onOpenAccessibilitySettings,
  onGeminiKeyChanged,
  wakeWordStatus,
  savedWakePhrase,
  voiceLifecycleState = 'IDLE',
  lastRecognizedCommand = '',
  onStartBackgroundWakeWord,
  onStopBackgroundWakeWord,
  onUpdateWakePhrase,
  onToggleLiveMode,
  onOpenBatterySettings,
  onRequestMicPermission,
  onOpenArchiveDrawer,
  onToggleStrictAnswerMode,
  halfDuplexEnabled = true,
  responseSpeed = 'balanced',
  echoSettleMs = 250,
  speechGateDiagnostics = null,
  voiceLatencySummary = null,
  onToggleHalfDuplex,
  onSelectResponseSpeed,
  onChangeEchoSettleMs,
}) => {
  const [isEditingCustom, setIsEditingCustom] = useState(false);
  const [customInput, setCustomInput] = useState(selectedAffectionName || 'Boss');
  const [wakePhraseInput, setWakePhraseInput] = useState(
    wakeWordStatus?.wakePhrase || savedWakePhrase || DEFAULT_WAKE_WORD_CONFIG.wakePhrase
  );
  const [wakePhraseSavedNotice, setWakePhraseSavedNotice] = useState<string | null>(null);
  const [geminiKeyDraft, setGeminiKeyDraft] = useState('');
  const [showDraftKey, setShowDraftKey] = useState(false);
  const [isEditingKey, setIsEditingKey] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyFeedback, setKeyFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [keyStatusVersion, setKeyStatusVersion] = useState(0);
  const [backendTokenDraft, setBackendTokenDraft] = useState('');
  const [showBackendToken, setShowBackendToken] = useState(false);
  const [showBackendTokenEditor, setShowBackendTokenEditor] = useState(false);
  const [backendTokenFeedback, setBackendTokenFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [archiveHealth, setArchiveHealth] = useState<PermanentStorageHealth | null>(null);
  const [modulationSavedNotice, setModulationSavedNotice] = useState<string | null>(null);
  const [volumeGestureConfig, setVolumeGestureConfig] =
    useState<NativeVolumeButtonGestureConfig | null>(null);
  const [volumeGestureNotice, setVolumeGestureNotice] = useState<string | null>(null);
  const [speakerStatus, setSpeakerStatus] = useState<NativeSpeakerVerificationStatus | null>(null);
  const [speakerNotice, setSpeakerNotice] = useState<string | null>(null);
  const [smartSocketSummary, setSmartSocketSummary] = useState<SmartSocketSummarySnapshot | null>(null);

  useEffect(() => {
    setCustomInput(selectedAffectionName || 'Boss');
  }, [selectedAffectionName]);

  useEffect(() => {
    if (!isOpen) return;
    let mounted = true;
    void getPermanentStorageHealth().then((h) => {
      if (mounted) setArchiveHealth(h);
    });
    const volCfg = getNativeVolumeButtonGestureConfig();
    if (mounted) setVolumeGestureConfig(volCfg);
    const spkCfg = getNativeSpeakerVerificationStatus();
    if (mounted) setSpeakerStatus(spkCfg);
    return () => {
      mounted = false;
    };
  }, [isOpen]);

  useEffect(() => {
    const resolved = wakeWordStatus?.wakePhrase || savedWakePhrase;
    if (resolved) {
      setWakePhraseInput(resolved);
    }
  }, [wakeWordStatus?.wakePhrase, savedWakePhrase]);

  useEffect(() => {
    if (!isOpen) {
      setGeminiKeyDraft('');
      setShowDraftKey(false);
      setIsEditingKey(false);
      setKeyFeedback(null);
      setBackendTokenDraft('');
      setShowBackendToken(false);
      setShowBackendTokenEditor(false);
      setBackendTokenFeedback(null);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const handleKeyUpdated = () => setKeyStatusVersion((v) => v + 1);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('zoni:gemini-key-updated', handleKeyUpdated);
    window.addEventListener('zoni:backend-token-updated', handleKeyUpdated);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('zoni:gemini-key-updated', handleKeyUpdated);
      window.removeEventListener('zoni:backend-token-updated', handleKeyUpdated);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleApplyName = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onUpdateAffectionName(trimmed);
    if (vitals.soundFxEnabled) playProceduralSfx('click');
  };

  const handleSaveCustom = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (customInput.trim()) {
      handleApplyName(customInput.trim());
      setIsEditingCustom(false);
    }
  };

  const safeAffectionName =
    typeof selectedAffectionName === 'string' && selectedAffectionName.trim()
      ? selectedAffectionName.trim()
      : 'Boss';

  const isPredefinedMatch = PREDEFINED_AFFECTION_OPTIONS.some(
    (opt) =>
      opt.value.toLowerCase() === safeAffectionName.toLowerCase() ||
      opt.aliases.some((a) => a.toLowerCase() === safeAffectionName.toLowerCase())
  );
  const isCustomNameActive = !isPredefinedMatch;

  void keyStatusVersion;
  const geminiKeyStatus = getGeminiApiKeyStatus();
  const backendTokenStatus = getBackendApiTokenStatus();

  const handleSaveBackendTokenInline = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (vitals.soundFxEnabled) playProceduralSfx('click');
    const saved = saveBackendApiToken(backendTokenDraft);
    if (!saved.ok) {
      setBackendTokenFeedback({ ok: false, text: saved.error || 'Invalid backend API token.' });
      return;
    }
    setBackendTokenDraft('');
    setShowBackendToken(false);
    setShowBackendTokenEditor(false);
    setKeyStatusVersion((v) => v + 1);
    setBackendTokenFeedback({
      ok: true,
      text: `Backend Auth Token saved (${saved.storageKind === 'android_keystore' ? 'Android Keystore' : 'Browser Session'}).`,
    });
    onGeminiKeyChanged?.();
  };

  const handleDeleteBackendTokenInline = () => {
    if (vitals.soundFxEnabled) playProceduralSfx('click');
    deleteBackendApiToken();
    setBackendTokenDraft('');
    setShowBackendToken(false);
    setShowBackendTokenEditor(false);
    setKeyStatusVersion((v) => v + 1);
    setBackendTokenFeedback({ ok: true, text: 'Saved Backend Auth Token cleared.' });
    onGeminiKeyChanged?.();
  };

  const handleSaveGeminiKeyInline = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (vitals.soundFxEnabled) playProceduralSfx('click');
    setKeyBusy(true);
    setKeyFeedback(null);
    const saved = saveGeminiApiKey(geminiKeyDraft);
    if (!saved.ok) {
      setKeyBusy(false);
      setKeyFeedback({ ok: false, text: saved.error || 'Invalid Gemini API Key.' });
      return;
    }
    const verifyRes = await verifyDirectGeminiApiKey(
      getGeminiApiKeyForRequest(),
      fetch,
      vitals.activeLanguage
    );
    setGeminiKeyDraft('');
    setShowDraftKey(false);
    setIsEditingKey(false);
    setKeyStatusVersion((v) => v + 1);
    setKeyBusy(false);
    setKeyFeedback({ ok: verifyRes.ok, text: verifyRes.message });
    onGeminiKeyChanged?.();
  };

  const handleTestSavedGeminiKey = async () => {
    if (vitals.soundFxEnabled) playProceduralSfx('click');
    setKeyBusy(true);
    setKeyFeedback(null);
    const verifyRes = await verifyDirectGeminiApiKey(
      getGeminiApiKeyForRequest(),
      fetch,
      vitals.activeLanguage
    );
    setKeyBusy(false);
    setKeyFeedback({ ok: verifyRes.ok, text: verifyRes.message });
    onGeminiKeyChanged?.();
  };

  const handleDeleteGeminiKeyInline = () => {
    if (vitals.soundFxEnabled) playProceduralSfx('click');
    deleteGeminiApiKey();
    setGeminiKeyDraft('');
    setShowDraftKey(false);
    setIsEditingKey(false);
    setKeyStatusVersion((v) => v + 1);
    setKeyFeedback({
      ok: true,
      text: 'Saved Gemini API Key deleted.',
    });
    onGeminiKeyChanged?.();
  };

  const wsBadge = (() => {
    if (!geminiKeyStatus.configured && backendHealth?.checked && !backendHealth.geminiConfigured) {
      return { label: backendHealth.statusText || 'API KEY REQUIRED', cls: 'text-amber-400' };
    }
    if (geminiKeyStatus.configured && backendHealth?.checked && !backendHealth.geminiConfigured) {
      return { label: backendHealth.statusText || 'INVALID API KEY', cls: 'text-rose-400' };
    }
    switch (wsStatus) {
      case 'connected':
        return {
          label: isLiveActive ? 'CONNECTED & STREAMING MIC' : 'CONNECTED (STANDBY)',
          cls: 'text-emerald-400',
        };
      case 'connecting':
        return { label: 'CONNECTING TO GEMINI LIVE...', cls: 'text-cyan-300' };
      case 'reconnecting':
        return { label: 'RECONNECTING...', cls: 'text-amber-300' };
      case 'error':
        return { label: 'LIVE STANDBY (CHAT READY)', cls: 'text-amber-300' };
      default:
        return { label: 'DISCONNECTED', cls: 'text-slate-400' };
    }
  })();

  const modes: { id: CompanionMode; name: string; subtitle: string; icon: React.ReactNode; color: string }[] = [
    {
      id: 'romantic',
      name: 'Romantic & Caring',
      subtitle: 'ভালোবাসাময়, মিষ্টি ও যত্নশীল সঙ্গিনী (Caring AI GF)',
      icon: <Heart className="w-4 h-4 text-pink-400" />,
      color: 'border-pink-500/50 bg-pink-950/30 text-pink-200',
    },
    {
      id: 'jarvis_gf',
      name: 'Jarvis Tactical GF',
      subtitle: 'ট্যাকটিক্যাল জার্ভিস এআই + স্মার্ট পার্সোনাল গার্ডিয়ান',
      icon: <Shield className="w-4 h-4 text-cyan-400" />,
      color: 'border-cyan-500/50 bg-cyan-950/30 text-cyan-200',
    },
    {
      id: 'playful',
      name: 'Playful & Teasing',
      subtitle: 'মিষ্টি খুনসুটি, দুষ্টুমি ও আনন্দময় সঙ্গ',
      icon: <Smile className="w-4 h-4 text-amber-400" />,
      color: 'border-amber-500/50 bg-amber-950/30 text-amber-200',
    },
    {
      id: 'late_night',
      name: 'Late Night Cozy',
      subtitle: 'শান্ত রাতের মৃদু কণ্ঠ, মানসিক প্রশান্তি ও স্বস্তি',
      icon: <Moon className="w-4 h-4 text-indigo-400" />,
      color: 'border-indigo-500/50 bg-indigo-950/30 text-indigo-200',
    },
  ];

  const voices = [
    { id: 'Kore', label: 'Kore (Sweet & Warm GF)', desc: 'Lovable, affectionate, natural girlfriend tone' },
    { id: 'Aoede', label: 'Aoede (Melodic Whisper)', desc: 'Gentle, soothing, dreamy & soft' },
    { id: 'Zephyr', label: 'Zephyr (Jarvis Crisp)', desc: 'Smooth, analytical yet caring sci-fi assistant' },
    { id: 'Puck', label: 'Puck (Playful & Bubbly)', desc: 'Cheeky, energetic, laughing & teasing' },
  ];

  const activeModulationProfile = resolveVoiceModulationProfile(
    vitals.selectedVoice,
    vitals.voiceModulationProfile
  );

  const handleSelectModulationProfile = (profile: VoiceModulationProfile) => {
    onSelectVoice(profile.voiceId, profile.id);
    if (vitals.soundFxEnabled) playProceduralSfx('click');
    setModulationSavedNotice(`Saved "${profile.name}" (${profile.voiceId}) to local storage.`);
  };

  const getModulationAccentClasses = (
    accent: VoiceModulationProfile['accentTheme'],
    isSelected: boolean
  ) => {
    if (!isSelected) {
      return 'border-slate-800 bg-slate-950/55 text-slate-300 hover:border-cyan-500/40 hover:bg-slate-900/80';
    }
    switch (accent) {
      case 'pink':
        return 'border-pink-400/70 bg-pink-950/35 text-pink-100 shadow-[0_0_16px_rgba(236,72,153,0.22)]';
      case 'indigo':
        return 'border-indigo-400/70 bg-indigo-950/40 text-indigo-100 shadow-[0_0_16px_rgba(129,140,248,0.22)]';
      case 'cyan':
        return 'border-cyan-400/70 bg-cyan-950/35 text-cyan-100 shadow-[0_0_16px_rgba(34,211,238,0.22)]';
      case 'amber':
        return 'border-amber-400/70 bg-amber-950/35 text-amber-100 shadow-[0_0_16px_rgba(251,191,36,0.2)]';
      case 'violet':
        return 'border-violet-400/70 bg-violet-950/35 text-violet-100 shadow-[0_0_16px_rgba(167,139,250,0.22)]';
      case 'emerald':
        return 'border-emerald-400/70 bg-emerald-950/35 text-emerald-100 shadow-[0_0_16px_rgba(52,211,153,0.22)]';
    }
  };

  return (
    <div
      className="zoni-modal-backdrop bg-black/80 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="zoni-settings-modal-title"
    >
      <div className="zoni-modal-card max-w-2xl bg-slate-950 border-2 border-cyan-500/40 rounded-2xl shadow-[0_0_60px_rgba(6,182,212,0.3)] animate-in fade-in zoom-in-95 duration-200">
        {/* Modal Header (Fixed / Non-scrolling) */}
        <div className="shrink-0 flex items-center justify-between p-4 sm:p-5 border-b border-cyan-500/20 bg-slate-900/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 shrink-0 rounded-xl bg-cyan-950/80 border border-cyan-400/50 flex items-center justify-center text-cyan-400 shadow-[0_0_15px_rgba(6,182,212,0.4)]">
              <Settings className="w-5 h-5 text-cyan-300" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3
                  id="zoni-settings-modal-title"
                  className="font-sci-fi text-sm sm:text-base font-bold tracking-wider text-cyan-100 uppercase truncate"
                >
                  ZONI AI — JARVIS CORE SETTINGS
                </h3>
                <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-950 border border-cyan-400/40 text-cyan-300 shrink-0">
                  SYS CONFIG
                </span>
              </div>
              <p className="text-xs text-pink-300/80 font-hud tracking-wide mt-0.5 truncate">
                সোল কোর, পার্সোনালিটি ম্যাট্রিক্স ও ভয়েস মডুলেটর কনফিগারেশন
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Settings"
            className="shrink-0 p-1.5 rounded-lg border border-cyan-500/30 text-cyan-400 hover:bg-cyan-950/50 hover:text-cyan-200 transition-colors"
            title="Close Settings"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Single Responsive Scrollable Settings Body */}
        <div
          data-testid="settings-scroll-body"
          className="zoni-modal-scroll p-4 sm:p-6 space-y-5"
        >
          {/* SECTION 1: Zoni Soul Core & Matrix */}
          <section className="p-4 rounded-xl bg-slate-900/60 border border-pink-500/30 shadow-[0_0_20px_rgba(236,72,153,0.1)] space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-pink-500/20">
              <div className="flex items-center gap-2 min-w-0">
                <Heart className="w-4 h-4 text-pink-400 fill-pink-400 shrink-0" />
                <h4 className="font-sci-fi text-xs tracking-wider text-pink-300 uppercase">
                  1. Zoni Soul Core &amp; Matrix (জনি আপনাকে যে নামে ডাকবে)
                </h4>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsEditingCustom(!isEditingCustom);
                  setCustomInput(safeAffectionName);
                }}
                className="shrink-0 text-[10px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-hud uppercase tracking-wider"
              >
                <Edit2 className="w-3 h-3" />
                {isEditingCustom ? 'CLOSE' : 'CUSTOM NAME'}
              </button>
            </div>

            {/* Active Name Banner */}
            <div className="flex items-center justify-between p-2.5 rounded-lg bg-pink-950/40 border border-pink-500/50">
              <div className="flex items-center gap-2 min-w-0">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-pink-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-pink-500" />
                </span>
                <span className="text-xs font-hud text-pink-300 shrink-0">বর্তমান নাম:</span>
                <span className="font-sci-fi text-base font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-pink-300 via-white to-cyan-300 truncate">
                  &quot;{safeAffectionName}&quot;
                </span>
              </div>
              <span className="px-2 py-0.5 rounded text-[9px] font-mono font-bold bg-pink-500/20 text-pink-300 border border-pink-400/40 shrink-0">
                ACTIVE
              </span>
            </div>

            {/* Custom Input */}
            {isEditingCustom && (
              <form onSubmit={handleSaveCustom} className="flex gap-2 animate-in fade-in duration-200">
                <input
                  type="text"
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  onFocus={(e) => {
                    const target = e.currentTarget;
                    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    window.setTimeout(() => {
                      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }, 250);
                  }}
                  placeholder="Enter custom name (e.g. My Love)..."
                  aria-label="Custom affection name"
                  className="flex-1 min-w-0 px-3 py-1.5 text-xs rounded-lg bg-slate-950 border border-pink-500/60 text-pink-200 placeholder:text-pink-400/40 focus:outline-none focus:border-pink-400 font-medium"
                  autoFocus
                />
                <button
                  type="submit"
                  disabled={!customInput.trim()}
                  className="shrink-0 px-3 py-1.5 bg-pink-600 hover:bg-pink-500 disabled:opacity-40 text-white rounded-lg text-xs font-hud font-bold flex items-center gap-1"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>SAVE</span>
                </button>
              </form>
            )}

            {/* Predefined Name Chips */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-mono text-cyan-400/80 block uppercase">
                Available Names (ক্লিক করলে সরাসরি পরিবর্তন হবে এবং ভয়েসে জানাবে):
              </span>
              <div className="flex flex-wrap gap-2">
                {PREDEFINED_AFFECTION_OPTIONS.map((opt) => {
                  const isSelected =
                    safeAffectionName.toLowerCase() === opt.value.toLowerCase() ||
                    opt.aliases.some((a) => a.toLowerCase() === safeAffectionName.toLowerCase());
                  return (
                    <button
                      type="button"
                      key={opt.value}
                      onClick={() => handleApplyName(opt.value)}
                      className={`px-3 py-1.5 text-xs rounded-lg font-hud tracking-wide transition-all flex items-center gap-1.5 ${
                        isSelected
                          ? 'bg-pink-600/40 border-2 border-pink-400 text-pink-100 font-bold shadow-[0_0_14px_rgba(236,72,153,0.5)] scale-105'
                          : 'bg-slate-950/70 border border-cyan-500/25 text-cyan-300/80 hover:border-cyan-400 hover:text-cyan-100'
                      }`}
                    >
                      {isSelected && <Check className="w-3 h-3 text-pink-300" />}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
                {isCustomNameActive && (
                  <div className="px-3 py-1.5 text-xs rounded-lg font-hud tracking-wide bg-pink-600/40 border-2 border-pink-400 text-pink-100 font-bold shadow-[0_0_14px_rgba(236,72,153,0.5)] flex items-center gap-1.5">
                    <Check className="w-3 h-3 text-pink-300" />
                    <span>Custom: {safeAffectionName}</span>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* SECTION 2: PERSONALITY MATRIX MODE */}
          <section className="p-4 rounded-xl bg-slate-900/50 border border-cyan-500/25 space-y-3">
            <h4 className="text-xs font-hud text-cyan-300 tracking-wider font-bold block">
              2. PERSONALITY MATRIX MODE (পার্সোনালিটি ম্যাট্রিক্স মোড):
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {modes.map((m) => {
                const isActive = vitals.activeMode === m.id;
                return (
                  <button
                    type="button"
                    key={m.id}
                    onClick={() => {
                      onSelectMode(m.id);
                      if (vitals.soundFxEnabled) playProceduralSfx('click');
                    }}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      isActive
                        ? `${m.color} shadow-[0_0_15px_rgba(6,182,212,0.3)]`
                        : 'bg-slate-950/50 border-cyan-500/10 text-slate-400 hover:border-cyan-500/30 hover:text-cyan-200'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {m.icon}
                      <span className="font-hud font-bold text-xs tracking-wider">{m.name}</span>
                      {isActive && (
                        <span className="ml-auto text-[9px] font-mono uppercase px-1.5 py-0.2 rounded bg-cyan-950 border border-cyan-400/40 text-cyan-300">
                          ACTIVE
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400 font-normal mt-1 leading-snug">
                      {m.subtitle}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* SECTION 3: Voice Matrix & Telemetry */}
          <section className="p-4 rounded-xl bg-slate-900/50 border border-cyan-500/25 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-cyan-500/20">
              <div className="flex items-center gap-2">
                <Mic2 className="w-4 h-4 text-cyan-400 shrink-0" />
                <h4 className="font-sci-fi text-xs tracking-wider text-cyan-300 uppercase">
                  3. Voice Matrix &amp; Telemetry (ভয়েস মডুলেটর)
                </h4>
              </div>
              <span className="text-[10px] font-mono text-cyan-400/70 shrink-0">GEMINI LIVE AUDIO</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {voices.map((v) => {
                const isSelected = vitals.selectedVoice === v.id;
                return (
                  <button
                    type="button"
                    key={v.id}
                    onClick={() => {
                      onSelectVoice(v.id);
                      if (vitals.soundFxEnabled) playProceduralSfx('click');
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      isSelected
                        ? 'border-pink-500/60 bg-pink-950/30 text-pink-200 shadow-[0_0_10px_rgba(236,72,153,0.3)]'
                        : 'border-cyan-500/10 bg-slate-950/40 text-slate-400 hover:border-cyan-500/30 hover:text-cyan-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-hud font-bold text-xs tracking-wide">{v.label}</span>
                      {isSelected && (
                        <span className="text-[9px] font-mono text-pink-400 px-1 rounded bg-pink-950 border border-pink-500/40 shrink-0">
                          EQUIPPED
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-slate-400 font-normal mt-0.5 leading-tight">{v.desc}</p>
                  </button>
                );
              })}
            </div>

            {onToggleSoundFx && (
              <div className="pt-2 border-t border-cyan-500/15 flex items-center justify-between gap-3">
                <div className="text-xs text-slate-300 font-hud">
                  HUD Interface Sound Effects (Clicks &amp; Alerts)
                </div>
                <button
                  type="button"
                  onClick={onToggleSoundFx}
                  className={`px-3 py-1 rounded-lg border text-xs font-hud font-bold flex items-center gap-1.5 transition-all ${
                    vitals.soundFxEnabled
                      ? 'border-emerald-500/50 bg-emerald-950/50 text-emerald-300'
                      : 'border-slate-700 bg-slate-900 text-slate-400'
                  }`}
                >
                  {vitals.soundFxEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                  <span>{vitals.soundFxEnabled ? 'SFX ON' : 'SFX OFF'}</span>
                </button>
              </div>
            )}
          </section>

          {/* SECTION 3B: GEMINI VOICE MODULATION PROFILES */}
          <section
            data-testid="gemini-voice-modulation-section"
            aria-labelledby="gemini-voice-modulation-heading"
            className="p-4 rounded-xl bg-slate-900/65 border border-cyan-500/35 space-y-3.5"
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-cyan-500/20">
              <div className="flex items-center gap-2 min-w-0">
                <Sliders className="w-4 h-4 text-cyan-300 shrink-0" />
                <h4
                  id="gemini-voice-modulation-heading"
                  className="font-sci-fi text-xs tracking-wider text-cyan-200 uppercase truncate"
                >
                  Gemini Voice Modulation Profiles (ভয়েস মডুলেশন প্রোফাইল)
                </h4>
              </div>
              <span className="text-[10px] font-mono text-emerald-300 shrink-0">
                AUTO-SAVED
              </span>
            </div>

            {/* Active Modulation Readout */}
            <div
              data-testid="active-voice-modulation-summary"
              className="p-3 rounded-lg bg-slate-950/80 border border-cyan-500/20 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                  ACTIVE MODULATION PROFILE
                </div>
                <div className="font-hud text-sm font-bold text-cyan-100 truncate">
                  {activeModulationProfile.name}
                </div>
                <div className="text-[11px] text-slate-400">
                  {activeModulationProfile.modulationLabel} · Gemini Voice:{' '}
                  <span className="font-mono text-cyan-300">{activeModulationProfile.voiceId}</span>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 text-[10px] font-mono shrink-0">
                <div className="px-2 py-1.5 rounded bg-slate-900/90 border border-slate-800">
                  <div className="text-slate-500">TIMBRE</div>
                  <div className="text-cyan-200 font-semibold">{activeModulationProfile.timbre}</div>
                </div>
                <div className="px-2 py-1.5 rounded bg-slate-900/90 border border-slate-800">
                  <div className="text-slate-500">CADENCE</div>
                  <div className="text-pink-200 font-semibold">{activeModulationProfile.cadence}</div>
                </div>
                <div className="px-2 py-1.5 rounded bg-slate-900/90 border border-slate-800">
                  <div className="text-slate-500">ENERGY</div>
                  <div className="text-emerald-200 font-semibold">{activeModulationProfile.energy}</div>
                </div>
              </div>
            </div>

            {/* Selectable Gemini Voice Modulation Profile Grid */}
            <div
              role="group"
              aria-label="Gemini Voice Modulation Profiles"
              className="grid grid-cols-1 sm:grid-cols-2 gap-2.5"
            >
              {GEMINI_VOICE_MODULATION_PROFILES.map((profile) => {
                const isSelected = activeModulationProfile.id === profile.id;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    aria-pressed={isSelected}
                    data-testid={`voice-modulation-profile-${profile.id}`}
                    onClick={() => handleSelectModulationProfile(profile)}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${getModulationAccentClasses(
                      profile.accentTheme,
                      isSelected
                    )}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-hud font-bold text-xs tracking-wide truncate">
                          {profile.name}
                        </div>
                        <div className="text-[10px] font-mono text-cyan-300/80 mt-0.5">
                          {profile.modulationLabel}
                        </div>
                      </div>
                      {isSelected ? (
                        <span className="inline-flex items-center gap-1 text-[9px] font-mono font-bold uppercase text-emerald-300 shrink-0">
                          <Check className="w-3 h-3" />
                          ACTIVE
                        </span>
                      ) : (
                        <span className="text-[10px] font-mono text-slate-500 shrink-0">
                          {profile.voiceId}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400 font-normal mt-1.5 leading-snug">
                      {profile.description}
                    </p>
                    <div className="mt-2 pt-1.5 border-t border-white/5 flex items-center justify-between text-[10px] font-mono text-slate-400">
                      <span>{profile.timbre}</span>
                      <span>
                        {profile.cadence} · {profile.energy}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {modulationSavedNotice && (
              <p
                data-testid="voice-modulation-saved-notice"
                className="text-[11px] font-mono text-emerald-300 flex items-center gap-1.5"
              >
                <Check className="w-3.5 h-3.5 shrink-0" />
                <span>{modulationSavedNotice}</span>
              </p>
            )}
          </section>

          {/* SECTION 4: WAKE WORD & 24-HOUR BACKGROUND LISTENING */}
          {(() => {
            const bridgeConnected = Boolean(deviceDiagnostics?.bridgeConnected);
            const wakeWordSectionState = deriveWakeWordSectionState({
              wakeWordStatus,
              isLiveActive,
              bridgeConnected,
            });
            const wakeWordErrorReason = deriveWakeWordErrorReason({
              wakeWordStatus,
              sectionState: wakeWordSectionState,
              bridgeConnected,
            });
            const resolvedSavedPhrase =
              wakeWordStatus?.wakePhrase ||
              savedWakePhrase ||
              DEFAULT_WAKE_WORD_CONFIG.wakePhrase;
            const activeDetectorPhrase = wakeWordStatus?.activeDetectorPhrase || '';
            const detectorMatchesSaved =
              Boolean(activeDetectorPhrase) &&
              activeDetectorPhrase.toLowerCase() === resolvedSavedPhrase.toLowerCase();
            const commandMicReady = Boolean(wakeWordStatus?.commandMicrophoneReady);
            const geminiBgConnected = Boolean(wakeWordStatus?.geminiConnected);
            const diagnosticStage = wakeWordStatus?.diagnosticStage || 'IDLE';
            const diagnosticRows = deriveWakeDiagnosticsPanel(wakeWordStatus, bridgeConnected);
            const handsFreeStatus = deriveHandsFreeStatusLabel({
              wakeWordStatus,
              sectionState: wakeWordSectionState,
              bridgeConnected,
            });
            const micPermGranted = Boolean(wakeWordStatus?.micPermissionGranted);
            const handsFreeToggleOn = Boolean(
              bridgeConnected &&
                micPermGranted &&
                (wakeWordStatus?.wakeWordEnabled || wakeWordStatus?.backgroundServiceRunning)
            );
            const handsFreeToneClass =
              handsFreeStatus.tone === 'ok'
                ? 'text-emerald-300'
                : handsFreeStatus.tone === 'active'
                ? 'text-cyan-300'
                : handsFreeStatus.tone === 'warn'
                ? 'text-amber-300'
                : handsFreeStatus.tone === 'error'
                ? 'text-rose-300'
                : 'text-slate-400';
            return (
          <section
            data-testid="wake-word-settings-section"
            className="p-4 rounded-xl bg-slate-900/60 border border-pink-500/30 space-y-3 font-mono text-xs"
          >
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-pink-500/20">
              <div className="flex items-center gap-2 min-w-0">
                <Mic className="w-4 h-4 text-pink-400 shrink-0" />
                <h4 className="font-sci-fi text-[11px] text-pink-300 tracking-wider uppercase truncate">
                  4. On-Device Wake Word &amp; Background Service
                </h4>
              </div>
              <span
                data-testid="wake-word-voice-state"
                className={`text-[10px] font-bold px-2 py-0.5 rounded border shrink-0 ${
                  wakeWordSectionState === 'ERROR'
                    ? 'bg-rose-950/60 border-rose-500/50 text-rose-300'
                    : wakeWordSectionState === 'RECONNECTING'
                    ? 'bg-amber-950/60 border-amber-500/50 text-amber-300'
                    : wakeWordSectionState === 'WAKE_WORD_LISTENING' ||
                      wakeWordSectionState === 'LISTENING' ||
                      wakeWordSectionState === 'CONNECTED'
                    ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                    : wakeWordSectionState === 'SPEAKING' ||
                      wakeWordSectionState === 'PROCESSING' ||
                      wakeWordSectionState === 'CONNECTING' ||
                      wakeWordSectionState === 'ACTIVATING' ||
                      wakeWordSectionState === 'GREETING' ||
                      wakeWordSectionState === 'WAKE_WORD_DETECTED' ||
                      wakeWordSectionState === 'PAUSED'
                    ? 'bg-cyan-950/60 border-cyan-500/50 text-cyan-300'
                    : 'bg-slate-950 border-slate-700 text-slate-300'
                }`}
              >
                {wakeWordSectionState}
              </span>
            </div>

            {/* Hands-Free Wake Word ('Hey Johnny') Toggle & Real-Time Status */}
            <div className="p-3 rounded-lg bg-slate-950/80 border border-pink-500/30 flex items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="font-hud text-xs font-bold text-pink-100">
                  Hands-Free Wake Word (&apos;Hey Johnny&apos;)
                </div>
                <div
                  data-testid="hands-free-status-label"
                  className={`text-[11px] font-sans font-semibold ${handsFreeToneClass}`}
                >
                  {handsFreeStatus.label}
                </div>
                <div className="text-[10px] font-sans text-slate-400">
                  Wake phrases: Hey Johnny, Johnny, Hey Zoni, Zoni, জনি, জোনি
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={handsFreeToggleOn}
                aria-label="Hands-Free Wake Word ('Hey Johnny')"
                data-testid="hands-free-wake-word-toggle"
                onClick={() => {
                  if (vitals.soundFxEnabled) playProceduralSfx('click');
                  if (handsFreeToggleOn) {
                    onStopBackgroundWakeWord?.();
                  } else if (bridgeConnected && !micPermGranted && onRequestMicPermission) {
                    onRequestMicPermission();
                  } else {
                    onStartBackgroundWakeWord?.();
                  }
                }}
                className={`shrink-0 px-3 py-1.5 rounded-lg border text-xs font-hud font-bold cursor-pointer transition-all ${
                  handsFreeToggleOn
                    ? 'border-emerald-400/60 bg-emerald-950/70 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.25)]'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-pink-400/50'
                }`}
              >
                {handsFreeToggleOn ? 'ON' : 'OFF'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400">WAKE WORD:</span>
                <span
                  data-testid="wake-word-enabled-status"
                  className={
                    wakeWordStatus?.wakeWordEnabled ? 'text-emerald-400 font-bold' : 'text-slate-400 font-bold'
                  }
                >
                  {wakeWordStatus?.wakeWordEnabled ? 'ENABLED' : 'DISABLED'}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400">DETECTOR:</span>
                <span
                  data-testid="wake-word-listening-status"
                  className={
                    wakeWordStatus?.listening
                      ? 'text-emerald-400 font-bold'
                      : commandMicReady
                      ? 'text-cyan-300 font-bold'
                      : isLiveActive
                      ? 'text-cyan-300 font-bold'
                      : 'text-slate-400 font-bold'
                  }
                >
                  {wakeWordStatus?.listening
                    ? 'LISTENING (ON-DEVICE)'
                    : commandMicReady
                    ? 'COMMAND MODE ACTIVE'
                    : isLiveActive
                    ? 'PAUSED FOR LIVE VOICE'
                    : 'NOT LISTENING'}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400">MIC PERMISSION:</span>
                <span
                  className={
                    wakeWordStatus?.micPermissionGranted
                      ? 'text-emerald-400 font-bold'
                      : deviceDiagnostics?.bridgeConnected
                      ? 'text-amber-300 font-bold'
                      : 'text-slate-400 font-bold'
                  }
                >
                  {wakeWordStatus?.micPermissionGranted
                    ? 'GRANTED'
                    : deviceDiagnostics?.bridgeConnected
                    ? 'REQUIRED'
                    : 'ANDROID APK ONLY'}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400">FOREGROUND SERVICE:</span>
                <span
                  className={
                    wakeWordStatus?.backgroundServiceRunning
                      ? 'text-emerald-400 font-bold'
                      : 'text-slate-400 font-bold'
                  }
                >
                  {wakeWordStatus?.backgroundServiceRunning
                    ? 'RUNNING (VISIBLE NOTIFICATION)'
                    : 'STOPPED'}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400">DIAGNOSTIC STAGE:</span>
                <span
                  data-testid="wake-word-diagnostic-stage"
                  className="text-cyan-200 font-bold text-right truncate"
                >
                  {diagnosticStage}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400">COMMAND PIPELINE:</span>
                <span
                  data-testid="wake-word-command-pipeline-status"
                  className={
                    commandMicReady
                      ? 'text-emerald-400 font-bold text-right'
                      : geminiBgConnected
                      ? 'text-cyan-300 font-bold text-right'
                      : 'text-slate-400 font-bold text-right'
                  }
                >
                  {commandMicReady
                    ? 'CMD MIC READY'
                    : geminiBgConnected
                    ? 'GEMINI CONNECTED'
                    : 'STANDBY'}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400">GEMINI LIVE:</span>
                <span className={`${wsBadge.cls} font-bold text-right truncate`}>
                  {wsBadge.label}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400">SMART SOCKET:</span>
                <span
                  data-testid="bg-panel-smart-socket-status"
                  className={
                    smartSocketSummary?.ready
                      ? 'text-emerald-400 font-bold text-right truncate'
                      : smartSocketSummary?.configured
                      ? 'text-amber-300 font-bold text-right truncate'
                      : 'text-slate-400 font-bold text-right truncate'
                  }
                >
                  {smartSocketSummary?.loaded ? smartSocketSummary.statusLabel : 'CHECKING...'}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400 shrink-0">LAST COMMAND:</span>
                <span
                  data-testid="bg-panel-last-command"
                  className="text-cyan-100 font-sans text-right truncate"
                  title={lastRecognizedCommand || 'None'}
                >
                  {lastRecognizedCommand || 'None yet'}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-950/70 border border-cyan-500/15 flex items-center justify-between gap-2">
                <span className="text-slate-400 shrink-0">LAST ACTION:</span>
                <span
                  data-testid="bg-panel-last-action"
                  className="text-emerald-200 font-sans text-right truncate"
                  title={deviceDiagnostics?.lastActionRequested || 'None'}
                >
                  {deviceDiagnostics?.lastActionRequested &&
                  deviceDiagnostics.lastActionRequested !== 'None'
                    ? `${deviceDiagnostics.lastActionRequested} (${deviceDiagnostics.lastActionResult || 'done'})`
                    : 'None yet'}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 py-1 border-b border-pink-500/10">
              <span className="text-slate-400 flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-cyan-400" />
                <span>ACTIVE DETECTOR CONFIG:</span>
              </span>
              <span
                data-testid="wake-active-detector-config"
                className={
                  detectorMatchesSaved
                    ? 'text-emerald-300 font-bold text-right'
                    : 'text-cyan-200 font-bold text-right'
                }
              >
                {activeDetectorPhrase
                  ? `"${activeDetectorPhrase}" (${
                      detectorMatchesSaved ? 'SYNCED' : 'RELOADING'
                    })`
                  : !bridgeConnected
                  ? `"${resolvedSavedPhrase}" (saved)`
                  : 'DETECTOR INACTIVE'}
              </span>
            </div>

            {/* 10-Stage Live Voice Pipeline Diagnostics (Honest Real-Time Status) */}
            <div
              data-testid="wake-diagnostics-panel"
              className="rounded-lg bg-slate-950/80 border border-cyan-500/20 p-2.5 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 pb-1 border-b border-cyan-500/15">
                <span className="text-[10px] text-cyan-300 uppercase tracking-wider font-bold flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-cyan-400" />
                  <span>LIVE PIPELINE DIAGNOSTICS</span>
                </span>
                <span className="text-[9px] text-slate-400">
                  {bridgeConnected ? 'ANDROID NATIVE TELEMETRY' : 'WEB PREVIEW (NO NATIVE MIC)'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {diagnosticRows.map((row) => {
                  const valueColor =
                    row.tone === 'ok'
                      ? 'text-emerald-400'
                      : row.tone === 'active'
                      ? 'text-cyan-300'
                      : row.tone === 'warn'
                      ? 'text-amber-300'
                      : row.tone === 'error'
                      ? 'text-rose-400'
                      : 'text-slate-400';
                  return (
                    <div
                      key={row.id}
                      data-testid={`wake-diag-${row.id}`}
                      className={`px-2 py-1.5 rounded bg-slate-900/70 border border-slate-800/80 flex flex-col gap-0.5 ${
                        row.id === 'command_execution' ? 'sm:col-span-2' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] text-slate-400 truncate">{row.label}:</span>
                        <span className={`text-[10px] font-bold text-right truncate ${valueColor}`}>
                          {row.value}
                        </span>
                      </div>
                      {row.detail && (
                        <span className="text-[9px] text-slate-400 font-sans truncate">
                          {row.detail}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Configurable Wake Phrase (Default: Johnny) */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleaned = wakePhraseInput.trim() || DEFAULT_WAKE_WORD_CONFIG.wakePhrase;
                setWakePhraseInput(cleaned);
                if (onUpdateWakePhrase) {
                  onUpdateWakePhrase(cleaned);
                  setWakePhraseSavedNotice(`Wake word set to "${cleaned}"`);
                  window.setTimeout(() => setWakePhraseSavedNotice(null), 2500);
                }
              }}
              className="flex items-center gap-2 pt-1"
            >
              <label htmlFor="zoni-wake-phrase-input" className="text-slate-400 shrink-0">
                WAKE PHRASE:
              </label>
              <input
                id="zoni-wake-phrase-input"
                type="text"
                value={wakePhraseInput}
                onChange={(e) => setWakePhraseInput(e.target.value)}
                placeholder="Johnny"
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-pink-500/40 text-xs text-pink-100 focus:outline-none focus:border-pink-400"
              />
              <button
                type="submit"
                className="shrink-0 px-3 py-1.5 rounded-lg bg-pink-600 hover:bg-pink-500 text-white font-hud text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>SAVE</span>
              </button>
            </form>

            {wakePhraseSavedNotice && (
              <p data-testid="wake-phrase-saved-notice" className="text-[11px] font-sans text-emerald-300">
                {wakePhraseSavedNotice}
              </p>
            )}

            {wakeWordErrorReason && (
              <div
                data-testid="wake-word-error-reason"
                className={`p-2.5 rounded-lg border font-sans text-[11px] flex items-start gap-2 ${
                  wakeWordSectionState === 'ERROR'
                    ? 'bg-rose-950/40 border-rose-500/40 text-rose-200'
                    : 'bg-amber-950/40 border-amber-500/40 text-amber-200'
                }`}
              >
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    wakeWordSectionState === 'ERROR' ? 'text-rose-400' : 'text-amber-400'
                  }`}
                />
                <span>{wakeWordErrorReason}</span>
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-1 font-hud">
              {(wakeWordSectionState === 'ERROR' || wakeWordSectionState === 'RECONNECTING') &&
                onStartBackgroundWakeWord && (
                  <button
                    type="button"
                    data-testid="retry-wake-word-btn"
                    onClick={onStartBackgroundWakeWord}
                    className="px-3 py-1.5 rounded-lg border border-emerald-500/50 bg-emerald-950/60 hover:bg-emerald-900/60 text-emerald-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>RETRY WAKE WORD</span>
                  </button>
                )}

              {wakeWordStatus?.backgroundServiceRunning || wakeWordStatus?.wakeWordEnabled ? (
                <button
                  type="button"
                  onClick={onStopBackgroundWakeWord}
                  className="px-3 py-1.5 rounded-lg border border-rose-500/50 bg-rose-950/60 hover:bg-rose-900/60 text-rose-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>STOP BACKGROUND LISTENING</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onStartBackgroundWakeWord}
                  className="px-3 py-1.5 rounded-lg border border-emerald-500/50 bg-emerald-950/60 hover:bg-emerald-900/60 text-emerald-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>ENABLE 24H BACKGROUND &quot;JOHNNY&quot;</span>
                </button>
              )}

              {onToggleLiveMode && (
                <button
                  type="button"
                  onClick={onToggleLiveMode}
                  className="px-3 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/50 hover:bg-cyan-900/60 text-cyan-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  {isLiveActive ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{isLiveActive ? 'STOP ASSISTANT' : 'START ASSISTANT'}</span>
                </button>
              )}

              {onOpenBatterySettings && (
                <button
                  type="button"
                  onClick={onOpenBatterySettings}
                  className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-950/50 hover:bg-amber-900/60 text-amber-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Battery className="w-3.5 h-3.5" />
                  <span>BATTERY OPTIMIZATION</span>
                </button>
              )}

              {onRequestMicPermission &&
                deviceDiagnostics?.bridgeConnected &&
                wakeWordStatus &&
                !wakeWordStatus.micPermissionGranted && (
                  <button
                    type="button"
                    onClick={onRequestMicPermission}
                    className="px-3 py-1.5 rounded-lg border border-pink-500/40 bg-pink-950/50 hover:bg-pink-900/60 text-pink-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Mic className="w-3.5 h-3.5" />
                    <span>GRANT MIC PERMISSION</span>
                  </button>
                )}
            </div>

            <p className="text-[10px] font-sans text-slate-400 leading-relaxed">
              On-device wake word detection listens locally only for &ldquo;{resolvedSavedPhrase}&rdquo;
              with a visible Android microphone notification and never streams ambient audio to Gemini
              until triggered. Screen-off operation depends on Android OS battery optimization settings,
              OEM background restrictions, and will stop if Android force-stops the app.
            </p>
          </section>
            );
          })()}

          {/* SECTION 4A: REAL-TIME TURN-TAKING & HALF-DUPLEX MICROPHONE */}
          <section
            data-testid="half-duplex-turn-taking-section"
            className="p-4 rounded-xl bg-slate-900/60 border border-cyan-500/30 space-y-4 font-mono text-xs"
          >
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-cyan-500/20">
              <div className="flex items-center gap-2 min-w-0">
                <Radio className="w-4 h-4 text-cyan-400 shrink-0" />
                <h4 className="font-sci-fi text-[11px] text-cyan-300 tracking-wider uppercase truncate">
                  4A. Real-Time Turn-Taking &amp; Half-Duplex Microphone
                </h4>
              </div>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-950/60 text-emerald-200 shrink-0">
                {halfDuplexEnabled ? 'HALF-DUPLEX' : 'FULL-DUPLEX'}
              </span>
            </div>

            {/* 1. Half-Duplex Toggle (Default ON) */}
            <div className="p-3 rounded-lg bg-slate-950/75 border border-cyan-500/20 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-hud text-xs font-bold text-cyan-100">
                    Half-duplex: microphone off while Zoni speaks
                  </div>
                  <p className="font-sans text-[11px] text-slate-400 leading-snug mt-0.5">
                    Drops 100% of mic audio while Zoni speaks, drains playback, and settles room echo
                    so Zoni never hears herself. Voice barge-in is disabled in this mode — tap the
                    HUD STOP button, Android notification STOP SPEECH, or press Ctrl+Space to
                    interrupt immediately.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="toggle-half-duplex-btn"
                  onClick={() => {
                    onToggleHalfDuplex?.(!halfDuplexEnabled);
                    if (vitals.soundFxEnabled) playProceduralSfx('click');
                  }}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border text-xs font-hud font-bold cursor-pointer transition-all ${
                    halfDuplexEnabled
                      ? 'border-emerald-500/50 bg-emerald-950/60 text-emerald-300'
                      : 'border-amber-500/50 bg-amber-950/50 text-amber-300'
                  }`}
                >
                  {halfDuplexEnabled ? 'ON (DEFAULT)' : 'OFF'}
                </button>
              </div>
            </div>

            {/* 2. Response Speed (End-of-Speech Silence Duration) */}
            <div className="p-3 rounded-lg bg-slate-950/75 border border-cyan-500/20 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="font-hud text-xs font-bold text-cyan-100">
                  Response speed (End-of-Speech silence)
                </div>
                <span className="text-[11px] text-cyan-300 font-bold">
                  {RESPONSE_SPEED_SILENCE_MS[responseSpeed]} ms
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'fast', label: 'Fast', ms: 200, desc: 'Quick replies' },
                    { id: 'balanced', label: 'Balanced', ms: 300, desc: 'Recommended' },
                    { id: 'careful', label: 'Careful', ms: 500, desc: 'Longer pauses' },
                  ] as const
                ).map((opt) => {
                  const active = responseSpeed === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`response-speed-${opt.id}-btn`}
                      onClick={() => {
                        onSelectResponseSpeed?.(opt.id);
                        if (vitals.soundFxEnabled) playProceduralSfx('click');
                      }}
                      className={`p-2 rounded-lg border text-left cursor-pointer transition-all ${
                        active
                          ? 'border-cyan-400/70 bg-cyan-950/60 text-cyan-100 shadow-[0_0_12px_rgba(34,211,238,0.2)]'
                          : 'border-slate-700/80 bg-slate-900/70 text-slate-400 hover:border-cyan-500/40 hover:text-cyan-200'
                      }`}
                    >
                      <div className="font-hud text-xs font-bold">{opt.label}</div>
                      <div className="text-[10px] text-cyan-300/90">{opt.ms} ms</div>
                      <div className="font-sans text-[10px] text-slate-400 mt-0.5">{opt.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. Echo Settle Time (150-400ms, Default 250ms) */}
            <div className="p-3 rounded-lg bg-slate-950/75 border border-cyan-500/20 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="zoni-echo-settle-slider" className="font-hud text-xs font-bold text-cyan-100">
                  Echo settle time after playback drain
                </label>
                <span className="text-[11px] font-bold text-cyan-300">{echoSettleMs} ms</span>
              </div>
              <input
                id="zoni-echo-settle-slider"
                data-testid="echo-settle-slider"
                type="range"
                min={MIN_ECHO_SETTLE_MS}
                max={MAX_ECHO_SETTLE_MS}
                step={10}
                value={echoSettleMs}
                onChange={(e) => onChangeEchoSettleMs?.(Number(e.target.value))}
                className="w-full accent-cyan-400 cursor-pointer"
              />
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>{MIN_ECHO_SETTLE_MS} ms (Headset / dry room)</span>
                <span>250 ms default</span>
                <span>{MAX_ECHO_SETTLE_MS} ms (Echoey room)</span>
              </div>
            </div>

            {/* 4. Honest Measured Speech Gate & Turn-Taking Latency Diagnostics */}
            <div className="p-3 rounded-lg bg-slate-950/75 border border-cyan-500/20 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-hud text-[11px] font-bold text-cyan-200 uppercase tracking-wider">
                  Measured Turn-Taking &amp; Gate Telemetry
                </span>
                <span
                  data-testid="speech-gate-state-label"
                  className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                    speechGateDiagnostics?.state === 'IDLE'
                      ? 'border-emerald-500/40 bg-emerald-950/60 text-emerald-300'
                      : 'border-amber-500/40 bg-amber-950/60 text-amber-200'
                  }`}
                >
                  GATE: {speechGateDiagnostics?.state ?? 'IDLE'}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <div className="p-2 rounded bg-slate-900/70 border border-slate-800">
                  <div className="text-[10px] text-slate-400">Mic Frames Sent</div>
                  <div className="text-cyan-200 font-bold">
                    {speechGateDiagnostics?.sentFrames ?? 0}
                  </div>
                </div>
                <div className="p-2 rounded bg-slate-900/70 border border-slate-800">
                  <div className="text-[10px] text-slate-400">Dropped (Speaking)</div>
                  <div className="text-emerald-300 font-bold">
                    {speechGateDiagnostics?.droppedFramesWhileSpeaking ?? 0}
                  </div>
                </div>
                <div className="p-2 rounded bg-slate-900/70 border border-slate-800">
                  <div className="text-[10px] text-slate-400">EOS → Audio p50</div>
                  <div className="text-cyan-200 font-bold">
                    {(voiceLatencySummary?.eosToFirstAudioSampleCount ?? 0) > 0
                      ? `${Math.round(voiceLatencySummary!.medianEosToFirstAudioMs)} ms`
                      : '—'}
                  </div>
                </div>
                <div className="p-2 rounded bg-slate-900/70 border border-slate-800">
                  <div className="text-[10px] text-slate-400">EOS → Audio p95</div>
                  <div className="text-pink-200 font-bold">
                    {(voiceLatencySummary?.eosToFirstAudioSampleCount ?? 0) > 0
                      ? `${Math.round(voiceLatencySummary!.p95EosToFirstAudioMs)} ms`
                      : '—'}
                  </div>
                </div>
              </div>
              {(voiceLatencySummary?.eosToFirstAudioSampleCount ?? 0) > 0 ? (
                <div className="text-[10px] text-slate-400 flex flex-wrap gap-x-4 gap-y-1 pt-0.5">
                  <span>
                    Turns measured: <strong className="text-cyan-200">{voiceLatencySummary!.eosToFirstAudioSampleCount}</strong>
                  </span>
                  {voiceLatencySummary!.medianStageDurationsMs.speech_endpoint_detection !== undefined && (
                    <span>
                      EOS detect p50: <strong className="text-cyan-200">{Math.round(voiceLatencySummary!.medianStageDurationsMs.speech_endpoint_detection)} ms</strong>
                    </span>
                  )}
                  {voiceLatencySummary!.medianStageDurationsMs.network_to_first_byte !== undefined && (
                    <span>
                      Net→1st byte p50: <strong className="text-cyan-200">{Math.round(voiceLatencySummary!.medianStageDurationsMs.network_to_first_byte)} ms</strong>
                    </span>
                  )}
                  {voiceLatencySummary!.medianStageDurationsMs.playback_start !== undefined && (
                    <span>
                      Play start p50: <strong className="text-cyan-200">{Math.round(voiceLatencySummary!.medianStageDurationsMs.playback_start)} ms</strong>
                    </span>
                  )}
                </div>
              ) : (
                <p className="font-sans text-[11px] text-slate-400">
                  No live voice turns measured in this session yet. Real p50/p95 timings populate
                  after your first live voice reply.
                </p>
              )}
            </div>
          </section>

          {/* SECTION 4B: STRICT ANSWER MODE, VOLUME BUTTON BACKGROUND ACTIVATION & VOICE ISOLATION */}
          <section
            data-testid="strict-volume-isolation-section"
            className="p-4 rounded-xl bg-slate-900/60 border border-cyan-500/30 space-y-4 font-mono text-xs"
          >
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-cyan-500/20">
              <div className="flex items-center gap-2 min-w-0">
                <Zap className="w-4 h-4 text-cyan-400 shrink-0" />
                <h4 className="font-sci-fi text-[11px] text-cyan-300 tracking-wider uppercase truncate">
                  4B. Strict Answer Mode, Volume Button Trigger &amp; Voice Isolation
                </h4>
              </div>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded border border-cyan-500/40 bg-cyan-950/60 text-cyan-200 shrink-0">
                MK-IX CORE
              </span>
            </div>

            {/* 1. Strict Answer Mode (Default ON) */}
            <div className="p-3 rounded-lg bg-slate-950/75 border border-cyan-500/20 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-hud text-xs font-bold text-cyan-100">
                    Strict Answer Mode (Default ON)
                  </div>
                  <p className="font-sans text-[11px] text-slate-400 leading-snug mt-0.5">
                    Gives exact, direct, factual answers with zero unnecessary chatter and speaks clean
                    10-digit phone numbers without saying &ldquo;+91&rdquo;.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="toggle-strict-answer-mode-btn"
                  onClick={() => {
                    const next = !(vitals.strictAnswerMode !== false);
                    setNativeStrictAnswerMode(next);
                    onToggleStrictAnswerMode?.(next);
                    if (vitals.soundFxEnabled) playProceduralSfx('click');
                  }}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border text-xs font-hud font-bold cursor-pointer transition-all ${
                    vitals.strictAnswerMode !== false
                      ? 'border-emerald-500/50 bg-emerald-950/60 text-emerald-300'
                      : 'border-slate-700 bg-slate-900 text-slate-400'
                  }`}
                >
                  {vitals.strictAnswerMode !== false ? 'STRICT ON' : 'DETAILED'}
                </button>
              </div>
            </div>

            {/* 2. Volume Button Silent Background Activation */}
            <div className="p-3 rounded-lg bg-slate-950/75 border border-cyan-500/20 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-hud text-xs font-bold text-cyan-100 flex items-center gap-1.5">
                    <Volume1 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span>Volume Button Silent Background Command Mode</span>
                  </div>
                  <p className="font-sans text-[11px] text-slate-400 leading-snug mt-0.5">
                    Activates ZONI voice listening silently in the background via Accessibility Key
                    Filtering without opening the app UI or disturbing your current screen.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="toggle-volume-gesture-btn"
                  onClick={() => {
                    const nextEnabled = !(volumeGestureConfig?.enabled ?? true);
                    const updated = setNativeVolumeButtonGestureConfig({
                      enabled: nextEnabled,
                      gestureType: volumeGestureConfig?.gestureType ?? 'double_volume_up',
                    });
                    if (updated) {
                      setVolumeGestureConfig(updated);
                      setVolumeGestureNotice(
                        updated.enabled
                          ? 'Volume button background trigger enabled.'
                          : 'Volume button background trigger disabled.'
                      );
                    } else {
                      setVolumeGestureNotice(
                        'Android APK + Accessibility Service required to bind hardware volume buttons.'
                      );
                    }
                    if (vitals.soundFxEnabled) playProceduralSfx('click');
                  }}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border text-xs font-hud font-bold cursor-pointer transition-all ${
                    (volumeGestureConfig?.enabled ?? true)
                      ? 'border-emerald-500/50 bg-emerald-950/60 text-emerald-300'
                      : 'border-slate-700 bg-slate-900 text-slate-400'
                  }`}
                >
                  {(volumeGestureConfig?.enabled ?? true) ? 'ENABLED' : 'DISABLED'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 font-hud">
                {(
                  [
                    { id: 'double_volume_up', label: 'Double Vol Up' },
                    { id: 'volume_up_down_chord', label: 'Vol Up + Down' },
                    { id: 'long_press_volume_down', label: 'Long Vol Down' },
                  ] as Array<{ id: NativeVolumeGestureType; label: string }>
                ).map((opt) => {
                  const active = (volumeGestureConfig?.gestureType ?? 'double_volume_up') === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        const updated = setNativeVolumeButtonGestureConfig({
                          enabled: volumeGestureConfig?.enabled ?? true,
                          gestureType: opt.id,
                        });
                        if (updated) {
                          setVolumeGestureConfig(updated);
                          setVolumeGestureNotice(`Gesture set to ${opt.label}.`);
                        } else {
                          setVolumeGestureNotice(
                            `Saved preference (${opt.label}) — active inside installed Android APK.`
                          );
                        }
                        if (vitals.soundFxEnabled) playProceduralSfx('click');
                      }}
                      className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer transition-all ${
                        active
                          ? 'border-cyan-400/70 bg-cyan-950/60 text-cyan-200'
                          : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-cyan-500/40'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[10px] text-slate-400">
                  ACCESSIBILITY KEY FILTER:{' '}
                  <strong
                    className={
                      volumeGestureConfig?.accessibilityConnected
                        ? 'text-emerald-400'
                        : 'text-amber-300'
                    }
                  >
                    {volumeGestureConfig
                      ? volumeGestureConfig.accessibilityConnected
                        ? 'CONNECTED'
                        : 'ENABLE ACCESSIBILITY'
                      : 'ANDROID APK ONLY'}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const res = activateNativeBackgroundCommandMode('settings_test');
                    setVolumeGestureNotice(res.message);
                  }}
                  className="px-2.5 py-1 rounded-lg border border-cyan-500/40 bg-cyan-950/50 hover:bg-cyan-900/60 text-cyan-200 font-hud text-[10px] font-bold cursor-pointer"
                >
                  TEST SILENT BACKGROUND LISTEN
                </button>
              </div>

              {volumeGestureNotice && (
                <p className="text-[11px] font-sans text-cyan-200">{volumeGestureNotice}</p>
              )}

              <p className="text-[10px] font-sans text-slate-400 leading-relaxed">
                Honest Android note: hardware volume key interception requires Zoni Accessibility
                Service to be enabled. On some OEM phones (MIUI, ColorOS, OneUI), Android may block
                volume key events while the screen is fully locked/asleep; normal single presses
                always pass through to system volume unchanged.
              </p>
            </div>

            {/* 3. Voice Isolation & Speaker Verification */}
            <div className="p-3 rounded-lg bg-slate-950/75 border border-cyan-500/20 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-hud text-xs font-bold text-cyan-100 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-pink-400 shrink-0" />
                    <span>Voice Isolation &amp; Owner Speaker Verification</span>
                  </div>
                  <p className="font-sans text-[11px] text-slate-400 leading-snug mt-0.5">
                    Near-field speech gate + encrypted on-device voiceprint check reduces background
                    chatter and prevents other voices from hijacking commands.
                  </p>
                </div>
                <span
                  className={`shrink-0 text-[10px] font-bold px-2 py-0.5 rounded border ${
                    speakerStatus?.enrolled
                      ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300'
                      : 'border-slate-700 bg-slate-900 text-slate-400'
                  }`}
                >
                  {speakerStatus
                    ? speakerStatus.enrolled
                      ? `ENROLLED (${speakerStatus.sampleCount})`
                      : 'NOT ENROLLED'
                    : 'NEAR-FIELD GATE'}
                </span>
              </div>

              <div className="flex flex-wrap gap-2 font-hud pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const nextEnabled = !(speakerStatus?.enabled ?? false);
                    const updated = setNativeSpeakerVerificationConfig({
                      enabled: nextEnabled,
                      strictMode: speakerStatus?.strictMode ?? false,
                    });
                    if (updated) {
                      setSpeakerStatus(updated);
                      setSpeakerNotice(
                        updated.enabled
                          ? 'On-device speaker verification enabled.'
                          : 'On-device speaker verification paused.'
                      );
                    } else {
                      setSpeakerNotice(
                        'Web near-field speech gate is active; full voiceprint verification runs in the Android APK.'
                      );
                    }
                  }}
                  className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer ${
                    speakerStatus?.enabled
                      ? 'border-emerald-500/50 bg-emerald-950/60 text-emerald-200'
                      : 'border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  {speakerStatus?.enabled ? 'VOICEPRINT: ON' : 'VOICEPRINT: OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const nextStrict = !(speakerStatus?.strictMode ?? false);
                    const updated = setNativeSpeakerVerificationConfig({
                      enabled: speakerStatus?.enabled ?? true,
                      strictMode: nextStrict,
                    });
                    if (updated) {
                      setSpeakerStatus(updated);
                      setSpeakerNotice(
                        updated.strictMode
                          ? 'Strict owner-only voice filtering enabled.'
                          : 'Balanced speaker verification enabled.'
                      );
                    } else {
                      setSpeakerNotice('Strict speaker verification requires the Android APK.');
                    }
                  }}
                  className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer ${
                    speakerStatus?.strictMode
                      ? 'border-pink-500/50 bg-pink-950/60 text-pink-200'
                      : 'border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  {speakerStatus?.strictMode ? 'STRICT ISOLATION: ON' : 'STRICT ISOLATION: OFF'}
                </button>
                {speakerStatus?.enrolled && (
                  <button
                    type="button"
                    onClick={() => {
                      const cleared = clearNativeSpeakerVoiceprint();
                      if (cleared) {
                        setSpeakerStatus(getNativeSpeakerVerificationStatus());
                        setSpeakerNotice('Saved encrypted voiceprint cleared.');
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-rose-500/40 bg-rose-950/50 text-rose-200 text-[11px] font-bold cursor-pointer"
                  >
                    RESET VOICEPRINT
                  </button>
                )}
              </div>

              {speakerNotice && (
                <p className="text-[11px] font-sans text-pink-200">{speakerNotice}</p>
              )}
            </div>
          </section>

          {/* SECTION 4B: SMART LIGHT SOCKET / IOT CONTROL */}
          <SmartSocketControlPanel
            isOpen={isOpen}
            onStatusSummaryChange={setSmartSocketSummary}
          />

          {/* SECTION 5: GEMINI API KEY (BYOK) & LIVE CONNECTION */}
          <section
            data-testid="gemini-server-settings-section"
            className="p-4 rounded-xl bg-slate-900/60 border border-cyan-500/30 space-y-2.5 font-mono text-xs"
          >
            <h4 className="font-sci-fi text-[11px] text-cyan-300 tracking-wider uppercase block pb-1 border-b border-cyan-500/20">
              5. Gemini API Key &amp; Live Connection:
            </h4>
            <div className="flex items-center justify-between gap-2 py-1 border-b border-cyan-500/10">
              <span className="text-slate-400 shrink-0">CONNECTION MODE:</span>
              <span className="text-cyan-300 flex items-center gap-1.5 font-bold text-right">
                {geminiKeyStatus.configured ? (
                  <>
                    <Key className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    DIRECT GOOGLE GEMINI (YOUR API KEY)
                  </>
                ) : backendHealth?.geminiConfigured ? (
                  <>
                    <Radio className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    MANAGED SERVER-SIDE GEMINI API
                  </>
                ) : (
                  <>
                    <Key className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    GEMINI API KEY REQUIRED
                  </>
                )}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 py-1 border-b border-cyan-500/10">
              <span className="text-slate-400 shrink-0">MASKED API KEY:</span>
              <span
                data-testid="settings-masked-key"
                className={geminiKeyStatus.configured ? 'text-emerald-300 font-bold text-right' : 'text-slate-400 text-right'}
              >
                {geminiKeyStatus.configured ? geminiKeyStatus.maskedPreview : 'NOT CONFIGURED'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 py-1 border-b border-cyan-500/10">
              <span className="text-slate-400 shrink-0">KEY STORAGE:</span>
              <span className="text-cyan-200 text-right flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>{geminiKeyStatus.storageLabel}</span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 py-1 border-b border-cyan-500/10">
              <span className="text-slate-400 shrink-0">AUDIO IN / OUT:</span>
              <span className="text-pink-300 font-bold text-right">16kHz PCM ⇄ 24kHz PCM</span>
            </div>
            <div className="flex items-center justify-between gap-2 py-1 border-b border-cyan-500/10">
              <span className="text-slate-400 shrink-0">LIVE LINK STATUS:</span>
              <span className={`${wsBadge.cls} font-bold text-right`}>{wsBadge.label}</span>
            </div>
            <div className="flex items-center justify-between gap-2 py-1">
              <span className="text-slate-400 shrink-0">AI SERVICE STATUS:</span>
              <span
                data-testid="settings-gemini-service-status"
                className={
                  backendHealth?.geminiConfigured
                    ? 'text-emerald-400 font-bold text-right'
                    : backendHealth?.checked
                    ? 'text-amber-400 font-bold text-right'
                    : 'text-cyan-300 font-bold text-right'
                }
              >
                {geminiKeyStatus.configured && backendHealth?.geminiConfigured
                  ? 'READY (YOUR GEMINI KEY)'
                  : backendHealth?.geminiConfigured
                  ? 'READY (SERVER MANAGED)'
                  : backendHealth?.checked
                  ? backendHealth.statusText
                  : 'CHECKING...'}
              </span>
            </div>

            {keyFeedback && (
              <div
                className={`p-2.5 rounded-lg border font-sans text-[11px] flex items-start gap-2 ${
                  keyFeedback.ok
                    ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                    : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
                }`}
              >
                <span>{keyFeedback.text}</span>
              </div>
            )}

            {backendHealth?.checked && !backendHealth.geminiConfigured && backendHealth.configurationError && (
              <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-500/40 text-amber-200 font-sans text-[11px] flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>{backendHealth.configurationError}</span>
              </div>
            )}

            {/* Inline BYOK Gemini API Key Editor */}
            {(!geminiKeyStatus.configured || isEditingKey) && (
              <form
                onSubmit={handleSaveGeminiKeyInline}
                className="pt-2 space-y-2 border-t border-cyan-500/15"
              >
                <label
                  htmlFor="settings-gemini-api-key-input"
                  className="block text-[11px] font-hud text-cyan-200 font-bold uppercase tracking-wider"
                >
                  {geminiKeyStatus.configured ? 'Enter New Gemini API Key' : 'Enter Your Own Gemini API Key'}
                </label>
                <div className="relative flex items-center">
                  <input
                    id="settings-gemini-api-key-input"
                    data-testid="settings-gemini-key-input"
                    type={showDraftKey ? 'text' : 'password'}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={geminiKeyDraft}
                    onChange={(e) => setGeminiKeyDraft(e.target.value)}
                    placeholder="Paste your Gemini API Key (AIza... or AQ....)"
                    className="w-full pr-9 pl-3 py-2 rounded-lg bg-slate-950 border border-cyan-500/40 text-xs font-mono text-cyan-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowDraftKey((prev) => !prev)}
                    aria-label={showDraftKey ? 'Hide Gemini API key' : 'Show Gemini API key'}
                    className="absolute right-2 p-1 text-slate-400 hover:text-cyan-300 cursor-pointer"
                  >
                    {showDraftKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <div className="flex flex-wrap gap-2 font-hud">
                  <button
                    type="submit"
                    disabled={keyBusy}
                    data-testid="settings-save-verify-key-btn"
                    className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{keyBusy ? 'VERIFYING...' : 'SAVE & VERIFY KEY'}</span>
                  </button>
                  {isEditingKey && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsEditingKey(false);
                        setGeminiKeyDraft('');
                        setShowDraftKey(false);
                      }}
                      className="px-3 py-1.5 rounded-lg border border-slate-600 bg-slate-800/60 text-slate-300 text-xs font-bold cursor-pointer"
                    >
                      CANCEL
                    </button>
                  )}
                </div>
              </form>
            )}

            <p className="text-[10px] font-sans text-slate-400 leading-relaxed">
              Every user can connect Zoni AI using their own Google Gemini API Key (stored locally / encrypted in Android Keystore on APK—no backend server URL required).
            </p>

            <div className="pt-1 flex flex-wrap gap-2 font-hud">
              {geminiKeyStatus.configured && !isEditingKey && (
                <>
                  <button
                    type="button"
                    onClick={() => setIsEditingKey(true)}
                    data-testid="settings-replace-key-btn"
                    className="px-3 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/50 hover:bg-cyan-900/60 text-cyan-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Key className="w-3.5 h-3.5" />
                    <span>REPLACE KEY</span>
                  </button>
                  <button
                    type="button"
                    disabled={keyBusy}
                    onClick={() => void handleTestSavedGeminiKey()}
                    className="px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{keyBusy ? 'TESTING...' : 'VERIFY KEY'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteGeminiKeyInline}
                    data-testid="settings-delete-key-btn"
                    className="px-3 py-1.5 rounded-lg border border-rose-500/40 bg-rose-950/50 hover:bg-rose-900/60 text-rose-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>DELETE KEY</span>
                  </button>
                </>
              )}
              {onReconnectLive && (
                <button
                  type="button"
                  onClick={onReconnectLive}
                  className="px-3 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/50 hover:bg-cyan-900/60 text-cyan-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>RECONNECT LIVE</span>
                </button>
              )}
              {onOpenBackendSetup && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenBackendSetup();
                  }}
                  className="px-3 py-1.5 rounded-lg border border-pink-500/40 bg-pink-950/50 hover:bg-pink-900/60 text-pink-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>SETUP WIZARD</span>
                </button>
              )}
            </div>

            {/* Optional Shared Backend Auth Token (ZONI_API_TOKEN) — Unified across Web & Android APK */}
            <div
              data-testid="settings-backend-auth-section"
              className="mt-3 pt-3 border-t border-cyan-500/20 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400 shrink-0">BACKEND AUTH (ZONI_API_TOKEN):</span>
                <span
                  data-testid="settings-backend-token-status"
                  className={
                    backendTokenStatus.configured
                      ? 'text-emerald-300 font-bold text-right'
                      : backendHealth?.authRequired
                      ? 'text-amber-300 font-bold text-right'
                      : 'text-slate-400 text-right'
                  }
                >
                  {backendTokenStatus.configured
                    ? `SET (${backendTokenStatus.maskedPreview})`
                    : backendHealth?.authRequired
                    ? 'TOKEN REQUIRED BY SERVER'
                    : backendHealth?.authProtected
                    ? 'PROTECTED'
                    : 'OPTIONAL (OPEN / LOCAL)'}
                </span>
              </div>

              {backendTokenFeedback && (
                <div
                  className={`p-2 rounded-lg border font-sans text-[11px] ${
                    backendTokenFeedback.ok
                      ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                      : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
                  }`}
                >
                  {backendTokenFeedback.text}
                </div>
              )}

              {(showBackendTokenEditor || backendHealth?.authRequired) && (
                <form onSubmit={handleSaveBackendTokenInline} className="space-y-2">
                  <div className="relative flex items-center">
                    <input
                      id="settings-backend-api-token-input"
                      data-testid="settings-backend-token-input"
                      type={showBackendToken ? 'text' : 'password'}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={backendTokenDraft}
                      onChange={(e) => setBackendTokenDraft(e.target.value)}
                      placeholder="Paste backend ZONI_API_TOKEN (min 16 chars)"
                      className="w-full pr-9 pl-3 py-2 rounded-lg bg-slate-950 border border-cyan-500/40 text-xs font-mono text-cyan-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                    />
                    <button
                      type="button"
                      onClick={() => setShowBackendToken((prev) => !prev)}
                      aria-label={showBackendToken ? 'Hide backend token' : 'Show backend token'}
                      className="absolute right-2 p-1 text-slate-400 hover:text-cyan-300 cursor-pointer"
                    >
                      {showBackendToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2 font-hud">
                    <button
                      type="submit"
                      data-testid="settings-save-backend-token-btn"
                      className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      <span>SAVE BACKEND TOKEN</span>
                    </button>
                    {showBackendTokenEditor && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowBackendTokenEditor(false);
                          setBackendTokenDraft('');
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-600 bg-slate-800/60 text-slate-300 text-xs font-bold cursor-pointer"
                      >
                        CANCEL
                      </button>
                    )}
                  </div>
                </form>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 font-hud">
                <span className="text-[10px] font-sans text-slate-400">
                  Storage: {backendTokenStatus.storageLabel}
                </span>
                <div className="flex gap-2">
                  {!showBackendTokenEditor && !backendHealth?.authRequired && (
                    <button
                      type="button"
                      onClick={() => setShowBackendTokenEditor(true)}
                      className="px-2.5 py-1 rounded-lg border border-cyan-500/35 bg-cyan-950/40 hover:bg-cyan-900/50 text-cyan-200 text-[11px] font-bold cursor-pointer"
                    >
                      {backendTokenStatus.configured ? 'UPDATE TOKEN' : 'SET BACKEND TOKEN'}
                    </button>
                  )}
                  {backendTokenStatus.configured && (
                    <button
                      type="button"
                      onClick={handleDeleteBackendTokenInline}
                      className="px-2.5 py-1 rounded-lg border border-rose-500/35 bg-rose-950/40 hover:bg-rose-900/50 text-rose-200 text-[11px] font-bold cursor-pointer"
                    >
                      CLEAR TOKEN
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* SECTION 5: REAL-TIME DEVICE ACTION DIAGNOSTICS */}
          <section
            data-testid="device-action-diagnostics"
            className="p-4 rounded-xl bg-slate-900/60 border border-emerald-500/30 space-y-2.5 font-mono text-xs"
          >
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-emerald-500/20">
              <div className="flex items-center gap-2 min-w-0">
                <Activity className="w-4 h-4 text-emerald-400 shrink-0" />
                <h4 className="font-sci-fi text-[11px] text-emerald-300 tracking-wider uppercase truncate">
                  6. Device Action Diagnostics (রিয়েল-টাইম ডায়াগনস্টিক্স)
                </h4>
              </div>
              {onRefreshDiagnostics && (
                <button
                  type="button"
                  onClick={onRefreshDiagnostics}
                  className="shrink-0 px-2 py-1 rounded-md border border-emerald-500/40 bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-200 text-[10px] font-hud font-bold flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>REFRESH</span>
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 py-1 border-b border-emerald-500/10">
              <span className="text-slate-400 shrink-0">ANDROID BRIDGE:</span>
              <span
                className={
                  deviceDiagnostics?.bridgeConnected
                    ? 'text-emerald-400 font-bold text-right'
                    : 'text-amber-300 font-bold text-right'
                }
              >
                {deviceDiagnostics?.bridgeConnected
                  ? 'CONNECTED (NATIVE APK)'
                  : 'DISCONNECTED (WEB PREVIEW)'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 py-1 border-b border-emerald-500/10">
              <span className="text-slate-400 shrink-0">EXECUTION PATH:</span>
              <span className="text-cyan-300 font-bold text-right">
                {deviceDiagnostics?.executionPath === 'live_ws'
                  ? 'DIRECT GEMINI LIVE TOOL RELAY'
                  : deviceDiagnostics?.executionPath === 'http_chat'
                  ? 'DIRECT GEMINI REST FUNCTION CALLING'
                  : deviceDiagnostics?.executionPath === 'deterministic_native'
                  ? 'DETERMINISTIC NATIVE ENGINE'
                  : 'IDLE (READY)'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 py-1 border-b border-emerald-500/10">
              <span className="text-slate-400 shrink-0">GEMINI TOOL CALLING:</span>
              <span
                className={
                  deviceDiagnostics?.geminiToolCallingAvailable
                    ? 'text-emerald-400 font-bold text-right'
                    : 'text-amber-300 font-bold text-right'
                }
              >
                {deviceDiagnostics?.geminiToolCallingAvailable
                  ? `AVAILABLE (${deviceDiagnostics.declaredToolsCount || ASSISTANT_TOOL_SPECS.length} TOOLS)`
                  : 'UNAVAILABLE'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 py-1 border-b border-emerald-500/10">
              <span className="text-slate-400 shrink-0">ACCESSIBILITY SERVICE:</span>
              <span
                className={
                  deviceDiagnostics?.accessibilityEnabled
                    ? 'text-emerald-400 font-bold text-right'
                    : 'text-amber-300 font-bold text-right'
                }
              >
                {deviceDiagnostics?.accessibilityEnabled
                  ? 'CONNECTED & ENABLED'
                  : deviceDiagnostics?.bridgeConnected
                  ? 'DISABLED (OPEN SETTINGS)'
                  : 'APK REQUIRED'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 py-1 border-b border-emerald-500/10">
              <span className="text-slate-400 shrink-0">CONTACTS PERMISSION:</span>
              <span
                className={
                  deviceDiagnostics?.contactsPermissionGranted
                    ? 'text-emerald-400 font-bold text-right'
                    : 'text-amber-300 font-bold text-right'
                }
              >
                {deviceDiagnostics?.contactsPermissionGranted
                  ? 'GRANTED'
                  : deviceDiagnostics?.bridgeConnected
                  ? 'DENIED'
                  : 'APK REQUIRED'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 py-1 border-b border-emerald-500/10">
              <span className="text-slate-400 shrink-0">APP DISCOVERY:</span>
              <span className="text-cyan-200 font-bold text-right">
                {deviceDiagnostics?.installedAppDiscoveryStatus || 'APK REQUIRED'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 py-1 border-b border-emerald-500/10">
              <span className="text-slate-400 shrink-0">LAST ACTION:</span>
              <span
                data-testid="diag-last-action"
                className="text-cyan-100 truncate text-right"
                title={deviceDiagnostics?.lastActionRequested || 'None'}
              >
                {deviceDiagnostics?.lastActionRequested || 'None'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 py-1 border-b border-emerald-500/10">
              <span className="text-slate-400 shrink-0">LAST RESULT:</span>
              <span
                data-testid="diag-last-result"
                className="text-emerald-200 truncate text-right"
                title={deviceDiagnostics?.lastActionResult || 'None'}
              >
                {deviceDiagnostics?.lastActionResult || 'None'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 py-1">
              <span className="text-slate-400 shrink-0">FAILURE REASON:</span>
              <span
                data-testid="diag-failure-reason"
                className={
                  deviceDiagnostics?.lastFailureReason &&
                  deviceDiagnostics.lastFailureReason !== 'None'
                    ? 'text-rose-300 font-bold truncate text-right'
                    : 'text-slate-400 text-right'
                }
                title={deviceDiagnostics?.lastFailureReason || 'None'}
              >
                {deviceDiagnostics?.lastFailureReason || 'None'}
              </span>
            </div>

            <p className="text-[10px] font-sans text-slate-400 pt-1">
              Privacy protection: diagnostics never display or log private message contents, phone numbers, or API secrets.
            </p>

            {onOpenAccessibilitySettings && !deviceDiagnostics?.accessibilityEnabled && (
              <div className="pt-1 font-hud">
                <button
                  type="button"
                  onClick={onOpenAccessibilitySettings}
                  className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-950/50 hover:bg-amber-900/60 text-amber-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>OPEN ACCESSIBILITY SETTINGS</span>
                </button>
              </div>
            )}
          </section>

          {/* Permanent Conversation Memory & Encrypted Backup Summary */}
          <section
            data-testid="settings-permanent-memory-section"
            className="p-3.5 sm:p-4 rounded-xl bg-slate-900/70 border border-cyan-500/25 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-cyan-400" />
                <h4 className="font-sci-fi text-xs font-bold tracking-wider text-cyan-200">
                  PERMANENT CONVERSATION MEMORY &amp; BACKUP
                </h4>
              </div>
              <span className="text-[10px] font-mono text-emerald-300 font-bold">
                NO AUTO-DELETE
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] font-mono">
              <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800">
                <div className="text-[10px] text-slate-400">ARCHIVED TURNS</div>
                <div className="text-cyan-200 font-bold">
                  {archiveHealth?.totalConversations ?? 0}
                </div>
              </div>
              <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800">
                <div className="text-[10px] text-slate-400">LONG-TERM FACTS</div>
                <div className="text-pink-200 font-bold">
                  {archiveHealth?.totalMemories ?? 0}
                </div>
              </div>
              <div className="p-2 rounded-lg bg-slate-950/80 border border-slate-800 col-span-2 sm:col-span-1">
                <div className="text-[10px] text-slate-400">PROTECTION</div>
                <div className="text-emerald-300 font-bold truncate">
                  {archiveHealth?.encryptedAtRest ? 'KEYSTORE AES-256' : 'AES-256 BACKUP'}
                </div>
              </div>
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed">
              Every finalized voice and text conversation is permanently saved on-device without a
              500-message cap. Local storage alone cannot survive app uninstall or Clear Data —
              export an encrypted <span className="text-cyan-300 font-mono">.zonibak</span> archive
              before reinstalling or switching phones.
            </p>

            {onOpenArchiveDrawer && (
              <button
                type="button"
                data-testid="settings-open-archive-button"
                onClick={onOpenArchiveDrawer}
                className="px-3.5 py-2 rounded-lg border border-cyan-500/40 bg-cyan-950/50 hover:bg-cyan-900/60 text-cyan-100 font-hud text-xs font-bold tracking-wider flex items-center gap-2 cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <span>OPEN ARCHIVE SEARCH &amp; ENCRYPTED BACKUP</span>
              </button>
            )}
          </section>
        </div>

        {/* Modal Footer (Fixed / Non-scrolling) */}
        <div className="shrink-0 p-3.5 sm:p-4 border-t border-cyan-500/20 bg-slate-900/80 flex items-center justify-between gap-2">
          <span className="text-[11px] font-hud text-cyan-400/80 truncate">
            ZONI AI JARVIS SYSTEM CORE // ACTIVE
          </span>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-600 via-pink-600 to-cyan-600 hover:from-cyan-500 hover:to-pink-500 text-white font-hud text-xs font-bold tracking-wider shadow-[0_0_15px_rgba(6,182,212,0.4)]"
          >
            CLOSE SETTINGS
          </button>
        </div>
      </div>
    </div>
  );
};
