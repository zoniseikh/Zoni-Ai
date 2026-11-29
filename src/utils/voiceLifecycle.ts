/**
 * Zoni AI — Unified Voice Lifecycle State Machine, Wake-Word Matcher & Call-Control Contracts.
 *
 * Mirrors `ZoniWakeWordEngine.kt` and `SimCallManager.kt` 1:1 so the React frontend,
 * Android Foreground Service, and backend always speak the exact same states.
 */

export type VoiceLifecycleState =
  | 'DISABLED'
  | 'IDLE'
  | 'WAKE_WORD_LISTENING'
  | 'WAKE_WORD_DETECTED'
  | 'ACTIVATING'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'LISTENING'
  | 'PROCESSING'
  | 'SPEAKING'
  | 'DISCONNECTING'
  | 'RECONNECTING'
  | 'ERROR';

export const ALL_VOICE_LIFECYCLE_STATES: readonly VoiceLifecycleState[] = [
  'DISABLED',
  'IDLE',
  'WAKE_WORD_LISTENING',
  'WAKE_WORD_DETECTED',
  'ACTIVATING',
  'CONNECTING',
  'CONNECTED',
  'LISTENING',
  'PROCESSING',
  'SPEAKING',
  'DISCONNECTING',
  'RECONNECTING',
  'ERROR',
] as const;

export type WakeWordAliasId = 'johnny_en' | 'johnny_bn' | 'hey_johnny_en' | 'hey_johnny_bn';

export const WAKE_WORD_ALIAS_IDS: readonly WakeWordAliasId[] = [
  'johnny_en',
  'johnny_bn',
  'hey_johnny_en',
  'hey_johnny_bn',
] as const;

export const DEFAULT_WAKE_WORD_ALIASES: readonly WakeWordAliasId[] = [
  'johnny_en',
  'johnny_bn',
  'hey_johnny_en',
  'hey_johnny_bn',
] as const;

export interface WakeWordAliasDefinition {
  id: WakeWordAliasId;
  group: 'primary' | 'secondary';
  label: string;
  languageLabel: string;
  examples: string;
}

export const WAKE_WORD_ALIAS_CATALOG: readonly WakeWordAliasDefinition[] = [
  {
    id: 'johnny_en',
    group: 'primary',
    label: 'Johnny',
    languageLabel: 'EN Primary',
    examples: 'Johnny / JOHN-NY / Johnny, Johnny',
  },
  {
    id: 'johnny_bn',
    group: 'primary',
    label: 'জনি',
    languageLabel: 'BN Primary',
    examples: 'জনি / জনী / জনি জনি',
  },
  {
    id: 'hey_johnny_en',
    group: 'secondary',
    label: 'Hey Johnny',
    languageLabel: 'EN Secondary',
    examples: 'Hey Johnny / hey johnny',
  },
  {
    id: 'hey_johnny_bn',
    group: 'secondary',
    label: 'হে জনি',
    languageLabel: 'BN Secondary',
    examples: 'হে জনি / হে জনী / হেই জনি',
  },
] as const;

export function sanitizeWakeWordAliases(raw?: readonly string[] | null): WakeWordAliasId[] {
  if (!raw) return [...DEFAULT_WAKE_WORD_ALIASES];
  const valid = new Set<string>(WAKE_WORD_ALIAS_IDS);
  const out: WakeWordAliasId[] = [];
  for (const item of raw) {
    const clean = String(item || '').trim().toLowerCase();
    if (valid.has(clean) && !out.includes(clean as WakeWordAliasId)) {
      out.push(clean as WakeWordAliasId);
    }
  }
  return out;
}

export type WakeDiagnosticStage =
  | 'IDLE'
  | 'WAKE_SERVICE_RUNNING'
  | 'MICROPHONE_READY'
  | 'ACOUSTIC_LISTENING'
  | 'ACOUSTIC_CANDIDATE'
  | 'SPEECH_RECOGNITION'
  | 'TRANSCRIPT_RECEIVED'
  | 'WAKE_WORD_MATCHED'
  | 'WAKE_WORD_REJECTED'
  | 'WAKE_EVENT_EMITTED'
  | 'BACKGROUND_ACTIVATION'
  | 'GREETING_STARTED'
  | 'GREETING_COMPLETED'
  | 'GEMINI_CONNECTING'
  | 'GEMINI_CONNECTED'
  | 'COMMAND_MICROPHONE_READY'
  | 'COMMAND_RECEIVED'
  | 'EXECUTING_ACTION'
  | 'ACTION_COMPLETED'
  | 'COMMAND_PROCESSED'
  | 'RETURN_TO_WAKE_LISTENING'
  | 'RECONNECTING'
  | 'ERROR';

export interface WakeWordConfig {
  wakePhrase: string;
  enabledAliases?: readonly WakeWordAliasId[];
  confidenceThreshold: number;
  cooldownMs: number;
}

export const DEFAULT_WAKE_WORD_CONFIG: WakeWordConfig = {
  wakePhrase: 'Johnny',
  enabledAliases: [...DEFAULT_WAKE_WORD_ALIASES],
  confidenceThreshold: 0.72,
  cooldownMs: 2500,
};

export interface WakeWordMatchResult {
  matched: boolean;
  confidence: number;
  matchedVariant: string;
  matchedAliasId?: string;
  remainingCommand: string;
  rejectedReason: string;
}

export interface WakeWordStatusSnapshot {
  wakeWordEnabled: boolean;
  backgroundServiceRunning: boolean;
  listening: boolean;
  backgroundCommandMode?: boolean;
  commandMicrophoneReady?: boolean;
  geminiConnected?: boolean;
  wakePhrase: string;
  enabledAliases?: WakeWordAliasId[];
  activeDetectorPhrase?: string;
  activeDetectorAliases?: WakeWordAliasId[];
  voiceState: VoiceLifecycleState;
  diagnosticStage?: WakeDiagnosticStage | string;
  micPermissionGranted: boolean;
  notificationPermissionGranted: boolean;
  detectorEngine: string;
  recognitionMode?: string;
  lastDetectedAtMs: number;
  lastConfidence: number;
  lastVerificationLatencyMs?: number;
  lastError: string;
  wakeMicrophoneStatus?: string;
  acousticDetectionStatus?: string;
  speechRecognitionStatus?: string;
  lastRecognizedTranscript?: string;
  wakeWordMatchStatus?: string;
  assistantActivationStatus?: string;
  greetingStatus?: string;
  wakeToGreetingLatencyMs?: number;
  geminiLiveStatus?: string;
  commandMicrophoneStatus?: string;
  commandExecutionStatus?: string;
  lastCommandSummary?: string;
}

export const WAKE_RESPONSE_PHRASE_BN = 'হ্যাঁ, বলো।';
export const STOP_ACK_PHRASE_BN = 'ঠিক আছে।';

export type AppLaunchWakeAction =
  | 'START_WAKE_WORD'
  | 'REQUEST_MIC_PERMISSION'
  | 'KEEP_CURRENT_SESSION'
  | 'RESPECT_USER_STOP';

export interface AppLaunchWakePolicyInput {
  hasMicPermission: boolean;
  isServiceRunning: boolean;
  isWakeWordListening: boolean;
  isBackgroundCommandActive: boolean;
  isForegroundLiveVoiceActive: boolean;
  isFreshAppLaunch: boolean;
  userExplicitlyStoppedInSession: boolean;
}

/**
 * Pure mirror of `BackgroundCommandPolicy.decideAppLaunchWakeAction` in Android Kotlin.
 * Ensures opening ZONI automatically activates background wake-word listening without
 * interrupting active sessions or fighting an explicit in-session Stop click.
 */
export function decideAppLaunchWakeAction(input: AppLaunchWakePolicyInput): AppLaunchWakeAction {
  if (input.isForegroundLiveVoiceActive || input.isBackgroundCommandActive) {
    return 'KEEP_CURRENT_SESSION';
  }
  if (input.isServiceRunning && input.isWakeWordListening) {
    return 'KEEP_CURRENT_SESSION';
  }
  if (!input.isFreshAppLaunch && input.userExplicitlyStoppedInSession) {
    return 'RESPECT_USER_STOP';
  }
  if (!input.hasMicPermission) {
    return 'REQUEST_MIC_PERMISSION';
  }
  return 'START_WAKE_WORD';
}

const EXACT_STOP_COMMAND_PHRASES = new Set([
  // Bengali stop phrases
  'ধন্যবাদ জোনি',
  'ধন্যবাদ জনি',
  'ধন্যবাদ জোনী',
  'ধন্যবাদ জনী',
  'ধন্যবাদ জুনি',
  'ধন্যবাদ জোনি এআই',
  'ধন্যবাদ জনি এআই',
  'অনেক ধন্যবাদ জোনি',
  'অনেক ধন্যবাদ জনি',
  'জোনি ধন্যবাদ',
  'জনি ধন্যবাদ',
  'থ্যাংক ইউ জোনি',
  'থ্যাঙ্ক ইউ জোনি',
  'থ্যাংক ইউ জনি',
  'থ্যাঙ্ক ইউ জনি',
  'থ্যাংকস জোনি',
  'থ্যাংকস জনি',
  'শোনা বন্ধ করো',
  'শোনা বন্ধ কর',
  'জোনি শোনা বন্ধ করো',
  'জনি শোনা বন্ধ করো',
  'কমান্ড মোড বন্ধ করো',
  'কমান্ড মোড অফ করো',
  'স্টপ লিসেনিং',
  'স্টপ লিসেনিং জোনি',
  'স্টপ লিসেনিং জনি',
  'বাই জোনি',
  'বাই জনি',
  'ঘুমাও জনি',
  'ঘুমাও জোনি',
  'ঘুমাও জনী',
  'ঘুমাও জোনী',
  'জনি ঘুমাও',
  'জোনি ঘুমাও',
  // English stop phrases (Johnny + Zoni)
  'stop listening',
  'stop listening johnny',
  'stop listening johnny ai',
  'johnny stop listening',
  'stop listening zoni',
  'stop listening zoni ai',
  'zoni stop listening',
  'zoni ai stop listening',
  'please stop listening',
  'stop command mode',
  'exit command mode',
  'close command mode',
  'end command mode',
  'thank you johnny',
  'thanks johnny',
  'johnny thank you',
  'bye johnny',
  'goodbye johnny',
  'sleep johnny',
  'johnny sleep',
  'go to sleep johnny',
  'thank you zoni',
  'thank you zoni ai',
  'thanks zoni',
  'thanks zoni ai',
  'thank you joni',
  'thanks joni',
  'zoni thank you',
  'bye zoni',
  'goodbye zoni',
  // Hindi stop phrases
  'धन्यवाद ज़ोनी',
  'धन्यवाद जोनी',
  'धन्यवाद जॉनी',
  'शुक्रिया ज़ोनी',
  'शुक्रिया जोनी',
  'शुक्रिया जॉनी',
  'सुनना बंद करो',
  'कमांड मोड बंद करो',
]);

const STOP_COMMAND_REGEX =
  /^(?:(?:ok|okay|alright|please|ঠিক\s*আছে|আচ্ছা|ওকে)\s+)?(?:(?:অনেক\s+)?(?:ধন্যবাদ|থ্যাংক\s*ইউ|থ্যাঙ্ক\s*ইউ|থ্যাংকস|ঘুমাও)\s+(?:জোনি|জনি|জোনী|জনী|জুনি|johnny|johny|zoni|joni)(?:\s*(?:এআই|ai))?|(?:জোনি|জনি|johnny|zoni)\s+(?:অনেক\s+)?(?:ধন্যবাদ|ঘুমাও|শোনা\s*বন্ধ\s*করো?|কমান্ড\s*মোড\s*(?:বন্ধ|অফ)\s*করো?|stop\s+listening|sleep)|(?:শোনা\s*বন্ধ\s*করো?|কমান্ড\s*মোড\s*(?:বন্ধ|অফ)\s*করো?|স্টপ\s*লিসেনিং(?:\s+(?:জোনি|জনি|johnny|zoni))?)|(?:stop\s+listening|stop\s+command\s+mode|exit\s+command\s+mode|close\s+command\s+mode|end\s+command\s+mode)(?:\s+(?:johnny|johny|zoni|joni|zoni\s+ai|please))?|(?:thank\s+you|thanks|bye|goodbye|sleep|go\s+to\s+sleep)\s+(?:johnny|johny|jonny|zoni|joni|zonie|zony)(?:\s+ai)?|(?:धन्यवाद|शुक्रिया)\s+(?:ज़ोनी|जोनी|जॉनी)|(?:सुनना\s*बंद\s*करो|कमांड\s*मोड\s*बंद\s*करो))$/i;

/**
 * Strictly detects explicit Continuous Command Mode exit phrases
 * ("ধন্যবাদ জনি", "ধন্যবাদ জোনি", "Thank you Johnny", "Stop Listening", etc.)
 * while rejecting unrelated commands like "Stop the video" or "টর্চ বন্ধ করো".
 */
export function isStopCommandModePhrase(rawText: string): boolean {
  const normalized = normalizeWakeText(rawText);
  if (!normalized) return false;
  if (EXACT_STOP_COMMAND_PHRASES.has(normalized)) return true;
  return STOP_COMMAND_REGEX.test(normalized);
}

export interface IncomingCallStatusSnapshot {
  callState: 'IDLE' | 'RINGING' | 'DIALING' | 'ACTIVE' | 'HOLDING' | 'DISCONNECTED';
  isIncomingRinging: boolean;
  isActiveCall: boolean;
  callerNumber: string;
  callerDisplayName: string;
  canAnswer: boolean;
  canReject: boolean;
  canEnd: boolean;
  hasAnswerPermission: boolean;
  hasReadPhoneStatePermission: boolean;
  isDefaultDialerRoleHeld: boolean;
  source: 'in_call_service' | 'telephony_state' | 'call_screening' | 'none';
  lastError: string;
  updatedAtMs: number;
}

export interface CallControlActionResult {
  success: boolean;
  verified: boolean;
  action: 'answer' | 'reject' | 'end';
  resultingCallState: string;
  status: string;
  message: string;
  missingPermissions?: string[];
  requiresDialerRole?: boolean;
}

interface AliasVariant {
  phrase: string;
  weight: number;
  aliasId: WakeWordAliasId;
}

const JOHNNY_ALIAS_VARIANTS: readonly AliasVariant[] = [
  // Repeated primary wake phrases checked first so "Johnny, Johnny" / "জনি জনি" emit a single clean wake event
  { phrase: 'johnny johnny', weight: 1.0, aliasId: 'johnny_en' },
  { phrase: 'johny johny', weight: 0.96, aliasId: 'johnny_en' },
  { phrase: 'jonny jonny', weight: 0.95, aliasId: 'johnny_en' },
  { phrase: 'জনি জনি', weight: 1.0, aliasId: 'johnny_bn' },
  { phrase: 'জনী জনী', weight: 0.98, aliasId: 'johnny_bn' },
  { phrase: 'জনি জনী', weight: 0.98, aliasId: 'johnny_bn' },
  { phrase: 'জনী জনি', weight: 0.98, aliasId: 'johnny_bn' },
  // Secondary multi-word phrases checked before single-word forms
  { phrase: 'hey johnny', weight: 1.0, aliasId: 'hey_johnny_en' },
  { phrase: 'hey johny', weight: 0.96, aliasId: 'hey_johnny_en' },
  { phrase: 'hey jonny', weight: 0.96, aliasId: 'hey_johnny_en' },
  { phrase: 'হে জনি', weight: 1.0, aliasId: 'hey_johnny_bn' },
  { phrase: 'হে জনী', weight: 0.98, aliasId: 'hey_johnny_bn' },
  { phrase: 'হেই জনি', weight: 0.96, aliasId: 'hey_johnny_bn' },
  { phrase: 'হেই জনী', weight: 0.95, aliasId: 'hey_johnny_bn' },
  // Primary single-word phrases
  { phrase: 'johnny', weight: 1.0, aliasId: 'johnny_en' },
  { phrase: 'johny', weight: 0.96, aliasId: 'johnny_en' },
  { phrase: 'jonny', weight: 0.95, aliasId: 'johnny_en' },
  { phrase: 'জনি', weight: 1.0, aliasId: 'johnny_bn' },
  { phrase: 'জনী', weight: 0.98, aliasId: 'johnny_bn' },
];

// Strictly reject "Zoni" / "জোনি" and unrelated/confusable words under default Johnny mode
const REJECTED_WORDS_FOR_JOHNNY = new Set([
  'zoni',
  'zony',
  'zonie',
  'zoney',
  'zooni',
  'জোনি',
  'জোনী',
  'জুনি',
  'জুনী',
  'যোনি',
  'ज़ोनी',
  'zone',
  'zones',
  'zoom',
  'zero',
  'soni',
  'sooni',
  'sony',
  'tony',
  'pony',
  'bony',
  'bonny',
  'donny',
  'bonnie',
  'ronnie',
  'connie',
  'lonnie',
  'moni',
  'mini',
  'boni',
  'roni',
  'sunny',
  'honey',
  'money',
  'funny',
  'bunny',
  'john',
  'jon',
  'join',
  'joint',
  'journey',
  'phone',
  'done',
  'gone',
  'none',
  'bone',
  'cone',
  'tone',
  'lone',
]);

const CUSTOM_OPTIONAL_PREFIXES = [
  'hey ',
  'hi ',
  'ok ',
  'okay ',
  'hello ',
  'ওহে ',
  'হেই ',
  'হে ',
  'হ্যালো ',
  'ও ',
  'এই ',
  'অ্যাই ',
  'শোনো ',
  'আরে ',
];

/**
 * Normalizes Unicode (NFC), whitespace, punctuation, and collapses intra-word hyphens
 * so inputs like `"JOHN-NY"` normalize cleanly to `"johnny"`.
 */
export function normalizeWakeText(raw: string): string {
  return String(raw || '')
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/(?<=\p{L})-(?=\p{L})/gu, '')
    .replace(/[,.:;!?।\-_"'()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0)
  );
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

export function evaluateWakeWordCandidate(
  rawTranscript: string,
  recognizerConfidence: number = 0.88,
  config: WakeWordConfig = DEFAULT_WAKE_WORD_CONFIG,
  lastTriggerAtMs: number = 0,
  nowMs: number = Date.now()
): WakeWordMatchResult {
  const clean = normalizeWakeText(rawTranscript);
  if (!clean) {
    return {
      matched: false,
      confidence: 0,
      matchedVariant: '',
      matchedAliasId: '',
      remainingCommand: '',
      rejectedReason: 'empty_transcript',
    };
  }

  if (lastTriggerAtMs > 0 && nowMs - lastTriggerAtMs < config.cooldownMs) {
    return {
      matched: false,
      confidence: 0,
      matchedVariant: '',
      matchedAliasId: '',
      remainingCommand: '',
      rejectedReason: 'cooldown_active',
    };
  }

  const configuredNorm = normalizeWakeText(config.wakePhrase) || 'johnny';
  const isDefaultJohnnyMode =
    configuredNorm === 'johnny' ||
    configuredNorm === 'johnny johnny' ||
    configuredNorm === 'জনি' ||
    configuredNorm === 'জনি জনি' ||
    configuredNorm === 'hey johnny' ||
    configuredNorm === 'হে জনি';

  const safeRecConf =
    recognizerConfidence >= 0.01 && recognizerConfidence <= 1.0 ? recognizerConfidence : 0.85;

  let bestVariant = '';
  let bestAliasId = '';
  let bestScore = 0;
  let remainder = '';

  if (isDefaultJohnnyMode) {
    const enabledSet = new Set<WakeWordAliasId>(
      config.enabledAliases !== undefined
        ? sanitizeWakeWordAliases(config.enabledAliases)
        : DEFAULT_WAKE_WORD_ALIASES
    );
    if (enabledSet.size === 0) {
      return {
        matched: false,
        confidence: 0,
        matchedVariant: '',
        matchedAliasId: '',
        remainingCommand: '',
        rejectedReason: 'all_aliases_disabled',
      };
    }

    const firstToken = clean.split(' ')[0] || '';
    const secondToken = clean.split(' ')[1] || '';
    if (
      REJECTED_WORDS_FOR_JOHNNY.has(firstToken) ||
      ((firstToken === 'hey' || firstToken === 'হে' || firstToken === 'হেই') &&
        REJECTED_WORDS_FOR_JOHNNY.has(secondToken))
    ) {
      return {
        matched: false,
        confidence: 0,
        matchedVariant: '',
        matchedAliasId: '',
        remainingCommand: '',
        rejectedReason: 'rejected_confusable_word',
      };
    }

    // Match directly against enabled Johnny/জনি & Hey Johnny/হে জনি alias variants
    for (const entry of JOHNNY_ALIAS_VARIANTS) {
      if (!enabledSet.has(entry.aliasId)) continue;
      const vNorm = normalizeWakeText(entry.phrase);
      if (!vNorm) continue;

      if (clean === vNorm) {
        const score = Math.min(1, entry.weight * (0.5 + 0.5 * safeRecConf));
        if (score > bestScore) {
          bestScore = score;
          bestVariant = entry.phrase;
          bestAliasId = entry.aliasId;
          remainder = '';
        }
        continue;
      }

      if (clean.startsWith(`${vNorm} `)) {
        const score = Math.min(1, entry.weight * (0.48 + 0.52 * safeRecConf));
        if (score > bestScore) {
          bestScore = score;
          bestVariant = entry.phrase;
          bestAliasId = entry.aliasId;
          remainder = clean.slice(vNorm.length).trim();
        }
        continue;
      }
    }
  } else {
    // Custom wake phrase mode
    let stripped = clean;
    for (const prefix of CUSTOM_OPTIONAL_PREFIXES) {
      if (stripped.startsWith(prefix)) {
        stripped = stripped.slice(prefix.length).trim();
        break;
      }
    }

    if (stripped === configuredNorm) {
      bestScore = Math.min(1, 0.5 + 0.5 * safeRecConf);
      bestVariant = configuredNorm;
      bestAliasId = 'custom';
      remainder = '';
    } else if (stripped.startsWith(`${configuredNorm} `)) {
      bestScore = Math.min(1, 0.48 + 0.52 * safeRecConf);
      bestVariant = configuredNorm;
      bestAliasId = 'custom';
      remainder = stripped.slice(configuredNorm.length).trim();
    } else {
      const words = stripped.split(' ');
      if (
        words.length === 1 &&
        configuredNorm.length >= 4 &&
        /^[a-z]+$/.test(configuredNorm) &&
        /^[a-z]+$/.test(stripped) &&
        stripped[0] === configuredNorm[0] &&
        levenshtein(stripped, configuredNorm) === 1
      ) {
        bestScore = Math.min(1, 0.8 * safeRecConf);
        bestVariant = configuredNorm;
        bestAliasId = 'custom';
        remainder = '';
      }
    }
  }

  if (!bestVariant) {
    return {
      matched: false,
      confidence: 0,
      matchedVariant: '',
      matchedAliasId: '',
      remainingCommand: '',
      rejectedReason: 'wake_phrase_not_present',
    };
  }

  if (bestScore < config.confidenceThreshold) {
    return {
      matched: false,
      confidence: bestScore,
      matchedVariant: bestVariant,
      matchedAliasId: bestAliasId,
      remainingCommand: '',
      rejectedReason: 'below_confidence_threshold',
    };
  }

  return {
    matched: true,
    confidence: bestScore,
    matchedVariant: bestVariant,
    matchedAliasId: bestAliasId,
    remainingCommand: remainder,
    rejectedReason: '',
  };
}

export function stripWakePhraseFromCommand(
  rawText: string,
  wakePhrase: string = DEFAULT_WAKE_WORD_CONFIG.wakePhrase,
  enabledAliases: readonly WakeWordAliasId[] = DEFAULT_WAKE_WORD_ALIASES
): string {
  const res = evaluateWakeWordCandidate(
    rawText,
    1.0,
    { wakePhrase, enabledAliases, confidenceThreshold: 0.5, cooldownMs: 0 },
    0
  );
  return res.matched ? res.remainingCommand : rawText.trim();
}

export function normalizeVoiceLifecycleState(raw: string | undefined | null): VoiceLifecycleState {
  const upper = String(raw || '')
    .trim()
    .toUpperCase() as VoiceLifecycleState;
  return (ALL_VOICE_LIFECYCLE_STATES as readonly string[]).includes(upper) ? upper : 'IDLE';
}

/**
 * Derives the honest unified 13-state VoiceLifecycleState from actual runtime signals.
 * Never returns CONNECTED unless the live WebSocket is truly connected, never claims
 * command mode LISTENING before `commandMicrophoneReady` is true, and never lets a passive
 * foreground WebSocket error mask an actively listening native background wake-word service.
 */
export function deriveVoiceLifecycleState(params: {
  wsStatus: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  assistantState: 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error';
  isLiveActive: boolean;
  isDisconnecting?: boolean;
  wakeWordStatus?: WakeWordStatusSnapshot | null;
}): VoiceLifecycleState {
  const { wsStatus, assistantState, isLiveActive, isDisconnecting, wakeWordStatus } = params;

  if (isDisconnecting) return 'DISCONNECTING';

  if (isLiveActive) {
    if (assistantState === 'error' || wsStatus === 'error') return 'ERROR';
    if (wsStatus === 'reconnecting') return 'RECONNECTING';
    if (wsStatus !== 'connected') {
      return 'CONNECTING';
    }
    if (assistantState === 'speaking') return 'SPEAKING';
    if (assistantState === 'thinking') return 'PROCESSING';
    if (assistantState === 'listening') return 'LISTENING';
    return 'CONNECTED';
  }

  if (wakeWordStatus) {
    const commandMicReady =
      wakeWordStatus.commandMicrophoneReady !== undefined
        ? Boolean(wakeWordStatus.commandMicrophoneReady)
        : Boolean(wakeWordStatus.backgroundCommandMode);

    if (commandMicReady) {
      if (
        wakeWordStatus.voiceState === 'SPEAKING' ||
        wakeWordStatus.voiceState === 'LISTENING' ||
        wakeWordStatus.voiceState === 'PROCESSING' ||
        wakeWordStatus.voiceState === 'RECONNECTING'
      ) {
        return wakeWordStatus.voiceState;
      }
      return 'LISTENING';
    }
    if (
      wakeWordStatus.voiceState === 'WAKE_WORD_DETECTED' ||
      wakeWordStatus.voiceState === 'ACTIVATING' ||
      wakeWordStatus.voiceState === 'SPEAKING' ||
      wakeWordStatus.voiceState === 'CONNECTING' ||
      wakeWordStatus.voiceState === 'CONNECTED'
    ) {
      return wakeWordStatus.voiceState;
    }
    if (wakeWordStatus.wakeWordEnabled && wakeWordStatus.listening) {
      return 'WAKE_WORD_LISTENING';
    }
    if (wakeWordStatus.backgroundServiceRunning && wakeWordStatus.voiceState === 'RECONNECTING') {
      return 'RECONNECTING';
    }
  }

  if (assistantState === 'error' || wsStatus === 'error') return 'ERROR';
  if (wsStatus === 'reconnecting') return 'RECONNECTING';

  if (assistantState === 'connecting' || wsStatus === 'connecting') {
    return 'CONNECTING';
  }

  if (wakeWordStatus) {
    if (wakeWordStatus.voiceState === 'ERROR') {
      return 'ERROR';
    }
    if (!wakeWordStatus.wakeWordEnabled && wsStatus === 'disconnected') {
      return 'DISABLED';
    }
  }

  if (wsStatus === 'connected') return 'CONNECTED';
  return 'IDLE';
}

export type WakeWordSectionBadgeState = VoiceLifecycleState | 'PAUSED' | 'APK ONLY';

/**
 * Derives the dedicated status badge for Settings Section 4:
 * "4. On-Device Wake Word & Background Service (\"Johnny\" / \"জনি\")".
 *
 * Isolates on-device wake-word & foreground service health from foreground Gemini WebSocket
 * errors and never claims active command listening until `commandMicrophoneReady` is true.
 */
export function deriveWakeWordSectionState(params: {
  wakeWordStatus?: WakeWordStatusSnapshot | null;
  isLiveActive: boolean;
  bridgeConnected: boolean;
}): WakeWordSectionBadgeState {
  const { wakeWordStatus, isLiveActive, bridgeConnected } = params;

  if (!wakeWordStatus) {
    return bridgeConnected ? 'IDLE' : 'APK ONLY';
  }

  const commandMicReady =
    wakeWordStatus.commandMicrophoneReady !== undefined
      ? Boolean(wakeWordStatus.commandMicrophoneReady)
      : Boolean(wakeWordStatus.backgroundCommandMode);

  if (commandMicReady) {
    if (
      wakeWordStatus.voiceState === 'SPEAKING' ||
      wakeWordStatus.voiceState === 'LISTENING' ||
      wakeWordStatus.voiceState === 'PROCESSING' ||
      wakeWordStatus.voiceState === 'RECONNECTING'
    ) {
      return wakeWordStatus.voiceState;
    }
    return 'LISTENING';
  }

  if (
    wakeWordStatus.voiceState === 'WAKE_WORD_DETECTED' ||
    wakeWordStatus.voiceState === 'ACTIVATING' ||
    wakeWordStatus.voiceState === 'SPEAKING' ||
    wakeWordStatus.voiceState === 'CONNECTING' ||
    wakeWordStatus.voiceState === 'CONNECTED'
  ) {
    return wakeWordStatus.voiceState;
  }

  if (wakeWordStatus.listening) {
    return 'WAKE_WORD_LISTENING';
  }

  if (isLiveActive) {
    return 'PAUSED';
  }

  if (wakeWordStatus.voiceState === 'RECONNECTING') {
    return 'RECONNECTING';
  }

  if (wakeWordStatus.voiceState === 'ERROR' || Boolean(wakeWordStatus.lastError?.trim())) {
    return 'ERROR';
  }

  if (!wakeWordStatus.wakeWordEnabled && !wakeWordStatus.backgroundServiceRunning) {
    return 'DISABLED';
  }

  return wakeWordStatus.voiceState || 'IDLE';
}

/**
 * Returns a concrete, user-actionable diagnostic message whenever Settings Section 4
 * is in ERROR or RECONNECTING state (never leaves ERROR unexplained).
 */
export function deriveWakeWordErrorReason(params: {
  wakeWordStatus?: WakeWordStatusSnapshot | null;
  sectionState: WakeWordSectionBadgeState;
  bridgeConnected: boolean;
}): string {
  const { wakeWordStatus, sectionState, bridgeConnected } = params;
  const explicitError = wakeWordStatus?.lastError?.trim() || '';
  if (explicitError) return explicitError;

  if (sectionState !== 'ERROR' && sectionState !== 'RECONNECTING') {
    return '';
  }

  if (!bridgeConnected) {
    return 'On-device 24-hour wake word requires the installed ZONI Android APK.';
  }
  if (wakeWordStatus && !wakeWordStatus.micPermissionGranted) {
    return 'Microphone permission (RECORD_AUDIO) is required before on-device wake word can listen.';
  }
  if (sectionState === 'RECONNECTING') {
    return 'Microphone is temporarily busy — ZONI is automatically retrying on-device wake-word capture.';
  }
  return 'Background wake-word service could not initialize microphone capture. Tap Retry Wake Word or check Battery/Microphone permissions.';
}

export type DiagnosticRowTone = 'ok' | 'active' | 'warn' | 'error' | 'muted';

export interface WakeDiagnosticRow {
  id:
    | 'foreground_service'
    | 'wake_microphone'
    | 'acoustic_detection'
    | 'speech_recognition'
    | 'last_transcript'
    | 'wake_word_match'
    | 'assistant_activation'
    | 'greeting'
    | 'gemini_live'
    | 'command_microphone'
    | 'command_execution';
  label: string;
  value: string;
  tone: DiagnosticRowTone;
  detail?: string;
}

function classifyDiagnosticTone(value: string): DiagnosticRowTone {
  const upper = value.toUpperCase();
  if (
    upper.startsWith('ERROR') ||
    upper.startsWith('FAILED') ||
    upper.startsWith('BLOCKED')
  ) {
    return 'error';
  }
  if (
    upper.startsWith('RUNNING') ||
    upper.startsWith('READY') ||
    upper.startsWith('ACTIVE') ||
    upper.startsWith('MATCHED') ||
    upper.startsWith('SUCCESS') ||
    upper.startsWith('PLAYED') ||
    upper.startsWith('CONNECTED')
  ) {
    return 'ok';
  }
  if (
    upper.startsWith('CONNECTING') ||
    upper.startsWith('VERIFYING') ||
    upper.startsWith('PAUSED') ||
    upper.startsWith('RECOVERING') ||
    upper.startsWith('NOT MATCHED')
  ) {
    return 'warn';
  }
  return 'muted';
}

/**
 * Produces the exact 11-row honest diagnostics model for Settings Section 4.
 * NEVER fabricates READY or ACTIVE when the native foreground service or microphone
 * is not actually running and initialized.
 */
export function deriveWakeDiagnosticsPanel(
  wakeWordStatus: WakeWordStatusSnapshot | null | undefined,
  bridgeConnected: boolean
): WakeDiagnosticRow[] {
  if (!wakeWordStatus || !bridgeConnected) {
    const unavailable = !bridgeConnected ? 'STOPPED (APK ONLY)' : 'STOPPED';
    return [
      { id: 'foreground_service', label: 'Foreground Service', value: unavailable, tone: 'muted' },
      { id: 'wake_microphone', label: 'Wake Microphone', value: 'STOPPED', tone: 'muted' },
      { id: 'acoustic_detection', label: 'Acoustic Detection', value: 'STOPPED', tone: 'muted' },
      { id: 'speech_recognition', label: 'Speech Recognition', value: 'STANDBY', tone: 'muted' },
      { id: 'last_transcript', label: 'Last Recognized Transcript', value: '—', tone: 'muted' },
      { id: 'wake_word_match', label: 'Wake Word', value: 'WAITING', tone: 'muted' },
      { id: 'assistant_activation', label: 'Assistant Activation', value: 'STANDBY', tone: 'muted' },
      { id: 'greeting', label: 'Greeting ("হ্যাঁ, বলো।")', value: 'PENDING', tone: 'muted' },
      { id: 'gemini_live', label: 'Gemini Live', value: 'STANDBY', tone: 'muted' },
      { id: 'command_microphone', label: 'Command Microphone', value: 'STANDBY', tone: 'muted' },
      { id: 'command_execution', label: 'Command Execution', value: 'IDLE', tone: 'muted' },
    ];
  }

  const fgRunning = Boolean(wakeWordStatus.backgroundServiceRunning);
  const micPerm = Boolean(wakeWordStatus.micPermissionGranted);
  const commandMicReady = Boolean(wakeWordStatus.commandMicrophoneReady);
  const geminiConnected = Boolean(wakeWordStatus.geminiConnected);
  const lastErr = wakeWordStatus.lastError?.trim() || '';

  const fgValue = fgRunning ? 'RUNNING' : 'STOPPED';

  const rawWakeMic = (wakeWordStatus.wakeMicrophoneStatus || '').trim().toUpperCase();
  const wakeMicValue =
    !micPerm
      ? 'ERROR'
      : rawWakeMic
      ? rawWakeMic === 'READY' && !fgRunning
        ? 'STOPPED'
        : rawWakeMic
      : wakeWordStatus.listening && fgRunning
      ? 'READY'
      : commandMicReady
      ? 'PAUSED'
      : fgRunning && wakeWordStatus.voiceState === 'ERROR'
      ? 'ERROR'
      : 'STOPPED';

  const rawAcoustic = (wakeWordStatus.acousticDetectionStatus || '').trim().toUpperCase();
  const acousticValue =
    !micPerm
      ? 'BLOCKED'
      : rawAcoustic
      ? rawAcoustic === 'ACTIVE' && (!fgRunning || wakeMicValue !== 'READY')
        ? 'STOPPED'
        : rawAcoustic
      : wakeWordStatus.listening && fgRunning
      ? 'ACTIVE'
      : commandMicReady
      ? 'PAUSED'
      : fgRunning && wakeWordStatus.voiceState === 'ERROR'
      ? 'BLOCKED'
      : 'STOPPED';

  const rawSpeechRec = (wakeWordStatus.speechRecognitionStatus || '').trim().toUpperCase();
  const speechRecValue =
    rawSpeechRec || (fgRunning && micPerm ? 'READY' : !micPerm ? 'ERROR' : 'STANDBY');

  const transcript = (wakeWordStatus.lastRecognizedTranscript || '').trim();
  const transcriptValue = transcript ? `"${transcript}"` : '—';

  const rawMatch = (wakeWordStatus.wakeWordMatchStatus || '').trim().toUpperCase();
  const matchValue =
    rawMatch ||
    (wakeWordStatus.lastDetectedAtMs > 0 &&
    (wakeWordStatus.diagnosticStage === 'WAKE_WORD_MATCHED' ||
      wakeWordStatus.diagnosticStage === 'BACKGROUND_ACTIVATION' ||
      commandMicReady)
      ? 'MATCHED'
      : 'WAITING');

  const rawActivation = (wakeWordStatus.assistantActivationStatus || '').trim().toUpperCase();
  const activationValue =
    rawActivation ||
    (commandMicReady ||
    wakeWordStatus.voiceState === 'WAKE_WORD_DETECTED' ||
    wakeWordStatus.voiceState === 'ACTIVATING' ||
    wakeWordStatus.diagnosticStage === 'GREETING_STARTED' ||
    wakeWordStatus.diagnosticStage === 'GREETING_COMPLETED'
      ? 'SUCCESS'
      : wakeWordStatus.voiceState === 'ERROR'
      ? 'FAILED'
      : 'STANDBY');

  const rawGreeting = (wakeWordStatus.greetingStatus || '').trim().toUpperCase();
  const latencyMs =
    typeof wakeWordStatus.wakeToGreetingLatencyMs === 'number' &&
    wakeWordStatus.wakeToGreetingLatencyMs > 0
      ? Math.round(wakeWordStatus.wakeToGreetingLatencyMs)
      : 0;
  const greetingBase =
    rawGreeting ||
    (wakeWordStatus.diagnosticStage === 'GREETING_COMPLETED' || commandMicReady
      ? 'PLAYED'
      : 'PENDING');
  const greetingValue =
    greetingBase === 'PLAYED' && latencyMs > 0 ? `PLAYED (${latencyMs} ms)` : greetingBase;

  const rawGemini = (wakeWordStatus.geminiLiveStatus || '').trim().toUpperCase();
  const geminiValue =
    rawGemini ||
    (geminiConnected
      ? 'CONNECTED'
      : wakeWordStatus.voiceState === 'CONNECTING' ||
        wakeWordStatus.diagnosticStage === 'GEMINI_CONNECTING'
      ? 'CONNECTING'
      : wakeWordStatus.voiceState === 'ERROR' && lastErr.toLowerCase().includes('gemini')
      ? 'ERROR'
      : 'STANDBY');

  const rawCmdMic = (wakeWordStatus.commandMicrophoneStatus || '').trim().toUpperCase();
  const cmdMicValue =
    rawCmdMic === 'READY' && !commandMicReady
      ? 'STANDBY'
      : rawCmdMic || (commandMicReady ? 'READY' : 'STANDBY');

  const rawCmdExec = (wakeWordStatus.commandExecutionStatus || '').trim().toUpperCase();
  const cmdSummary = (wakeWordStatus.lastCommandSummary || '').trim();
  const cmdExecValue = rawCmdExec || 'IDLE';

  return [
    {
      id: 'foreground_service',
      label: 'Foreground Service',
      value: fgValue,
      tone: classifyDiagnosticTone(fgValue),
    },
    {
      id: 'wake_microphone',
      label: 'Wake Microphone',
      value: wakeMicValue,
      tone: classifyDiagnosticTone(wakeMicValue),
      detail: wakeMicValue === 'ERROR' && !micPerm ? 'RECORD_AUDIO permission missing' : undefined,
    },
    {
      id: 'acoustic_detection',
      label: 'Acoustic Detection',
      value: acousticValue,
      tone: classifyDiagnosticTone(acousticValue),
    },
    {
      id: 'speech_recognition',
      label: 'Speech Recognition',
      value: speechRecValue,
      tone: classifyDiagnosticTone(speechRecValue),
    },
    {
      id: 'last_transcript',
      label: 'Last Recognized Transcript',
      value: transcriptValue,
      tone: transcript ? 'active' : 'muted',
    },
    {
      id: 'wake_word_match',
      label: 'Wake Word',
      value: matchValue,
      tone: classifyDiagnosticTone(matchValue),
    },
    {
      id: 'assistant_activation',
      label: 'Assistant Activation',
      value: activationValue,
      tone: classifyDiagnosticTone(activationValue),
    },
    {
      id: 'greeting',
      label: 'Greeting ("হ্যাঁ, বলো।")',
      value: greetingValue,
      tone: classifyDiagnosticTone(greetingBase),
    },
    {
      id: 'gemini_live',
      label: 'Gemini Live',
      value: geminiValue,
      tone: classifyDiagnosticTone(geminiValue),
    },
    {
      id: 'command_microphone',
      label: 'Command Microphone',
      value: cmdMicValue,
      tone: classifyDiagnosticTone(cmdMicValue),
    },
    {
      id: 'command_execution',
      label: 'Command Execution',
      value: cmdExecValue,
      tone: classifyDiagnosticTone(cmdExecValue),
      detail:
        cmdExecValue === 'FAILED' && lastErr
          ? lastErr
          : cmdSummary || undefined,
    },
  ];
}

export type CoreReactorStatusTone =
  | 'idle'
  | 'listening'
  | 'speaking'
  | 'thinking'
  | 'connecting'
  | 'wake_listening'
  | 'reconnecting'
  | 'error';

export interface CoreReactorStatusResult {
  text: string;
  tone: CoreReactorStatusTone;
}

/**
 * Single source of truth for the central Arc Reactor status badge.
 * Keeps web preview honest ("ZONI CORE STANDBY: TAP TO TALK" when no native bridge is active)
 * while synchronizing Android APK display with ZoniForegroundService wake/background states
 * without ever falsely claiming background listening before `commandMicrophoneReady` is true.
 */
export function deriveCoreReactorStatus(params: {
  assistantState: 'idle' | 'listening' | 'speaking' | 'thinking' | 'connecting' | 'error';
  isLiveActive: boolean;
  activeName: string;
  wakeWordStatus?: WakeWordStatusSnapshot | null;
}): CoreReactorStatusResult {
  const { assistantState, isLiveActive, activeName, wakeWordStatus } = params;

  switch (assistantState) {
    case 'listening':
      return { text: `LISTENING TO ${activeName}...`, tone: 'listening' };
    case 'speaking':
      return { text: 'ZONI SPEAKING (VOICE LINK LIVE)', tone: 'speaking' };
    case 'thinking':
      return { text: 'COMPUTING WITH LOVE & INTELLIGENCE...', tone: 'thinking' };
    case 'connecting':
      return { text: 'SYNCHRONIZING GEMINI LIVE PROTOCOLS...', tone: 'connecting' };
    case 'error':
      return { text: 'SYSTEM NOTICE: READY FOR RETRY', tone: 'error' };
    case 'idle':
    default:
      break;
  }

  if (isLiveActive) {
    return { text: 'LIVE VOICE STREAM ARMED', tone: 'idle' };
  }

  if (wakeWordStatus) {
    const commandMicReady =
      wakeWordStatus.commandMicrophoneReady !== undefined
        ? Boolean(wakeWordStatus.commandMicrophoneReady)
        : Boolean(wakeWordStatus.backgroundCommandMode);
    const micPermGranted = wakeWordStatus.micPermissionGranted !== false;
    const stage = (wakeWordStatus.diagnosticStage || '').trim().toUpperCase();

    // 8. Returning to Wake Listening ("ধন্যবাদ জনি" / "ঘুমাও জনি" / "Stop Listening")
    if (wakeWordStatus.backgroundServiceRunning && stage === 'RETURN_TO_WAKE_LISTENING') {
      return { text: 'Returning to Wake Listening', tone: 'reconnecting' };
    }

    // 6. Executing Action
    if (wakeWordStatus.backgroundServiceRunning && stage === 'EXECUTING_ACTION') {
      return { text: 'Executing Action', tone: 'thinking' };
    }

    // 7. Action Completed (only when genuinely succeeded)
    if (
      wakeWordStatus.backgroundServiceRunning &&
      stage === 'ACTION_COMPLETED' &&
      wakeWordStatus.commandExecutionStatus !== 'FAILED'
    ) {
      return { text: 'Action Completed', tone: 'wake_listening' };
    }

    // 3 / 4 / 5. Active Command Mode states (ONLY claim Command Listening when mic is truly ready!)
    if (commandMicReady && micPermGranted) {
      if (wakeWordStatus.voiceState === 'SPEAKING') {
        return { text: 'Assistant Responding', tone: 'speaking' };
      }
      if (wakeWordStatus.voiceState === 'PROCESSING' || stage === 'COMMAND_RECEIVED') {
        return { text: 'Processing Command', tone: 'thinking' };
      }
      if (wakeWordStatus.voiceState === 'RECONNECTING') {
        return { text: 'Command Mode Reconnecting...', tone: 'reconnecting' };
      }
      return { text: 'Command Listening', tone: 'listening' };
    }

    // 3. Greeting / Assistant Responding ("হ্যাঁ, বলো।")
    if (
      stage === 'GREETING_STARTED' ||
      (wakeWordStatus.backgroundServiceRunning && wakeWordStatus.voiceState === 'SPEAKING')
    ) {
      return { text: 'Assistant Responding ("হ্যাঁ, বলো।")', tone: 'speaking' };
    }

    // 2. Johnny Detected
    if (
      wakeWordStatus.backgroundServiceRunning &&
      (wakeWordStatus.voiceState === 'WAKE_WORD_DETECTED' ||
        wakeWordStatus.voiceState === 'ACTIVATING' ||
        stage === 'WAKE_WORD_MATCHED')
    ) {
      return { text: 'Johnny Detected', tone: 'connecting' };
    }

    if (
      wakeWordStatus.backgroundServiceRunning &&
      (wakeWordStatus.voiceState === 'CONNECTING' ||
        wakeWordStatus.voiceState === 'CONNECTED' ||
        stage === 'GEMINI_CONNECTING')
    ) {
      return { text: 'Connecting Gemini Live...', tone: 'connecting' };
    }

    // 1. Wake Word Listening (NEVER shown unless service is running, listening=true, AND mic permission granted)
    if (wakeWordStatus.backgroundServiceRunning && wakeWordStatus.listening && micPermGranted) {
      return { text: 'Wake Word Listening', tone: 'wake_listening' };
    }

    if (
      wakeWordStatus.backgroundServiceRunning &&
      wakeWordStatus.voiceState === 'RECONNECTING'
    ) {
      return { text: 'Wake Microphone Recovering...', tone: 'reconnecting' };
    }

    if (wakeWordStatus.voiceState === 'ERROR' || Boolean(wakeWordStatus.lastError?.trim())) {
      return { text: 'Wake Service Error — Check Settings', tone: 'error' };
    }
  }

  return { text: 'ZONI CORE STANDBY: TAP TO TALK', tone: 'idle' };
}

/**
 * Pure TypeScript mirror of `RollingPcmRingBuffer` in `ZoniWakeWordEngine.kt`.
 * Maintains a rolling 2.0s 16kHz PCM buffer and slices strictly `[preRoll + utterance]`
 * so preceding room conversation does not contaminate wake-word transcription.
 */
export class RollingPcmRingBuffer {
  private readonly buffer: Int16Array;
  private writeIndex = 0;
  private filledSamples = 0;

  constructor(capacitySamples: number = 32000) {
    this.buffer = new Int16Array(Math.max(1600, capacitySamples));
  }

  public clear(): void {
    this.writeIndex = 0;
    this.filledSamples = 0;
  }

  public write(samples: Int16Array, count: number = samples.length): void {
    const safeCount = Math.max(0, Math.min(count, samples.length));
    for (let i = 0; i < safeCount; i++) {
      this.buffer[this.writeIndex] = samples[i];
      this.writeIndex = (this.writeIndex + 1) % this.buffer.length;
      if (this.filledSamples < this.buffer.length) this.filledSamples++;
    }
  }

  public snapshotSamples(maxSamples: number = this.filledSamples): Int16Array {
    const take = Math.max(0, Math.min(maxSamples, this.filledSamples));
    if (take === 0) return new Int16Array(0);
    const out = new Int16Array(take);
    const start = (this.writeIndex - take + this.buffer.length) % this.buffer.length;
    for (let i = 0; i < take; i++) {
      out[i] = this.buffer[(start + i) % this.buffer.length];
    }
    return out;
  }

  public snapshotUtteranceSamples(
    utteranceWithTrailingSamples: number,
    preRollSamples: number = 4800 // 300ms at 16kHz
  ): Int16Array {
    const desired = Math.min(
      this.filledSamples,
      Math.max(0, utteranceWithTrailingSamples) + Math.max(0, preRollSamples)
    );
    return this.snapshotSamples(desired);
  }

  public sizeSamples(): number {
    return this.filledSamples;
  }
}

export interface AcousticWakeGateConfig {
  minUtteranceMs: number;
  maxUtteranceMs: number;
  trailingSilenceMs: number;
  energyMultiplier: number;
  minRmsThreshold: number;
}

export const DEFAULT_ACOUSTIC_WAKE_GATE_CONFIG: AcousticWakeGateConfig = {
  minUtteranceMs: 150,
  maxUtteranceMs: 1450,
  trailingSilenceMs: 220,
  energyMultiplier: 2.15,
  minRmsThreshold: 0.013,
};

export interface AcousticFrameAnalysis {
  rms: number;
  zcr: number;
  isVoiceFrame: boolean;
  candidateReady: boolean;
  utteranceDurationMs: number;
  earlyOnsetDetected: boolean;
  utteranceSpanSamples: number;
}

/**
 * Pure TypeScript mirror of Stage-1 `AcousticWakeGate` in `ZoniWakeWordEngine.kt`.
 */
export class AcousticWakeGate {
  private noiseFloorRms = 0.008;
  private inSpeech = false;
  private speechDurationMs = 0;
  private silenceDurationMs = 0;
  private totalSpanSamples = 0;
  private peakRms = 0;
  private voicedFrames = 0;
  private earlyOnsetFired = false;

  constructor(
    private readonly config: AcousticWakeGateConfig = DEFAULT_ACOUSTIC_WAKE_GATE_CONFIG,
    private readonly sampleRateHz: number = 16000
  ) {}

  public reset(): void {
    this.inSpeech = false;
    this.speechDurationMs = 0;
    this.silenceDurationMs = 0;
    this.totalSpanSamples = 0;
    this.peakRms = 0;
    this.voicedFrames = 0;
    this.earlyOnsetFired = false;
  }

  public processPcm16Frame(samples: Int16Array, count: number = samples.length): AcousticFrameAnalysis {
    if (count <= 0) {
      return {
        rms: 0,
        zcr: 0,
        isVoiceFrame: false,
        candidateReady: false,
        utteranceDurationMs: 0,
        earlyOnsetDetected: false,
        utteranceSpanSamples: 0,
      };
    }

    const frameMs = Math.max(1, Math.floor((count * 1000) / this.sampleRateHz));
    let sumSq = 0;
    let zeroCrossings = 0;
    let prev = samples[0];
    for (let i = 0; i < count; i++) {
      const s = samples[i];
      const norm = s / 32768;
      sumSq += norm * norm;
      if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) {
        zeroCrossings++;
      }
      prev = s;
    }

    const rms = Math.sqrt(sumSq / count);
    const zcr = zeroCrossings / count;
    const speechLikeZcr = zcr >= 0.01 && zcr <= 0.42;
    const dynamicThreshold = Math.max(
      this.config.minRmsThreshold,
      this.noiseFloorRms * this.config.energyMultiplier
    );
    const isVoice = rms >= dynamicThreshold && speechLikeZcr;

    if (!isVoice) {
      this.noiseFloorRms = Math.max(0.003, Math.min(0.08, this.noiseFloorRms * 0.94 + rms * 0.06));
    }

    let candidateReady = false;
    let completedDuration = 0;
    let completedSpanSamples = 0;
    let earlyOnset = false;

    if (isVoice) {
      if (!this.inSpeech) {
        this.inSpeech = true;
        this.speechDurationMs = 0;
        this.silenceDurationMs = 0;
        this.totalSpanSamples = 0;
        this.peakRms = rms;
        this.voicedFrames = 0;
        this.earlyOnsetFired = false;
      }
      this.speechDurationMs += frameMs;
      this.silenceDurationMs = 0;
      this.totalSpanSamples += count;
      this.peakRms = Math.max(this.peakRms, rms);
      this.voicedFrames++;

      if (
        !this.earlyOnsetFired &&
        this.speechDurationMs >= 80 &&
        this.voicedFrames >= 2 &&
        this.peakRms >= dynamicThreshold * 1.1
      ) {
        this.earlyOnsetFired = true;
        earlyOnset = true;
      }
    } else if (this.inSpeech) {
      this.silenceDurationMs += frameMs;
      this.totalSpanSamples += count;
      if (this.silenceDurationMs >= this.config.trailingSilenceMs) {
        const dur = this.speechDurationMs;
        const validDuration =
          dur >= this.config.minUtteranceMs && dur <= this.config.maxUtteranceMs;
        const strongEnough = this.peakRms >= dynamicThreshold * 1.08 && this.voicedFrames >= 3;
        if (validDuration && strongEnough) {
          candidateReady = true;
          completedDuration = dur;
          completedSpanSamples = this.totalSpanSamples;
        }
        this.reset();
      } else if (this.speechDurationMs > this.config.maxUtteranceMs) {
        this.reset();
      }
    }

    return {
      rms,
      zcr,
      isVoiceFrame: isVoice,
      candidateReady,
      utteranceDurationMs: completedDuration,
      earlyOnsetDetected: earlyOnset,
      utteranceSpanSamples: completedSpanSamples,
    };
  }
}

const ACTIVE_CONVERSATION_STATES = new Set<VoiceLifecycleState>([
  'WAKE_WORD_DETECTED',
  'ACTIVATING',
  'CONNECTING',
  'CONNECTED',
  'LISTENING',
  'PROCESSING',
  'SPEAKING',
]);

export function shouldAcceptWakeTrigger(
  currentState: VoiceLifecycleState,
  lastAcceptedAtMs: number,
  nowMs: number = Date.now(),
  cooldownMs: number = 2800
): boolean {
  if (ACTIVE_CONVERSATION_STATES.has(currentState)) return false;
  if (lastAcceptedAtMs > 0 && nowMs - lastAcceptedAtMs < cooldownMs) return false;
  return true;
}

export function computeMicRecoveryBackoffMs(consecutiveFailures: number): number {
  const step = Math.max(1, Math.min(5, Math.floor(consecutiveFailures)));
  switch (step) {
    case 1:
      return 600;
    case 2:
      return 1200;
    case 3:
      return 2500;
    case 4:
      return 4500;
    default:
      return 6000;
  }
}

