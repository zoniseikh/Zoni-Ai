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
  | 'GREETING'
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
  'GREETING',
  'CONNECTING',
  'CONNECTED',
  'LISTENING',
  'PROCESSING',
  'SPEAKING',
  'DISCONNECTING',
  'RECONNECTING',
  'ERROR',
] as const;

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
  | 'TTS_PLAYBACK_COMPLETED'
  | 'RETURN_TO_WAKE_LISTENING'
  | 'RECONNECTING'
  | 'ERROR';

export interface WakeWordConfig {
  wakePhrase: string;
  confidenceThreshold: number;
  cooldownMs: number;
}

export const DEFAULT_WAKE_WORD_CONFIG: WakeWordConfig = {
  wakePhrase: 'Johnny',
  confidenceThreshold: 0.72,
  cooldownMs: 2500,
};

export interface WakeWordMatchResult {
  matched: boolean;
  confidence: number;
  matchedVariant: string;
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
  activeDetectorPhrase?: string;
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
  geminiLiveStatus?: string;
  commandMicrophoneStatus?: string;
  commandExecutionStatus?: string;
  lastCommandSummary?: string;
}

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

// Strictly reject unrelated confusable words that must NEVER trigger Johnny / Zoni
const REJECTED_WORDS_FOR_JOHNNY = new Set([
  'zone',
  'zones',
  'zoom',
  'zero',
  'soni',
  'sooni',
  'sony',
  'sonny',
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
  'january',
  'phone',
  'done',
  'gone',
  'none',
  'bone',
  'cone',
  'tone',
  'lone',
]);

// Built-in hands-free wake word family (Primary Johnny, Alternative Zoni, Phonetic & Bengali variants)
const DEFAULT_FAMILY_ROOTS = [
  // Primary: Hey Johnny / Johnny + Bengali/Hindi
  'johnny',
  'জনি',
  'জনী',
  'जॉनी',
  // Alternative: Hey Zoni / Zoni + Bengali/Hindi
  'zoni',
  'জোনি',
  'জোনী',
  'ज़ोनी',
  'जोनी',
  // Phonetic variations: Joni, Johny, Jonny, Zony, Zonie
  'joni',
  'johny',
  'jonny',
  'zony',
  'zonie',
];

const DEFAULT_FAMILY_CONFIG_SET = new Set([
  'johnny',
  'hey johnny',
  'zoni',
  'hey zoni',
  'joni',
  'hey joni',
  'johny',
  'hey johny',
  'jonny',
  'hey jonny',
  'zony',
  'hey zony',
  'zonie',
  'hey zonie',
  'জনি',
  'হে জনি',
  'হেই জনি',
  'জনী',
  'জোনি',
  'হে জোনি',
  'হেই জোনি',
  'জোনী',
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
  'हे ',
  'हाय ',
  'हेलो ',
  'अरे ',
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
      remainingCommand: '',
      rejectedReason: 'empty_transcript',
    };
  }

  if (lastTriggerAtMs > 0 && nowMs - lastTriggerAtMs < config.cooldownMs) {
    return {
      matched: false,
      confidence: 0,
      matchedVariant: '',
      remainingCommand: '',
      rejectedReason: 'cooldown_active',
    };
  }

  const configuredNorm = normalizeWakeText(config.wakePhrase) || 'johnny';
  const isDefaultFamily = DEFAULT_FAMILY_CONFIG_SET.has(configuredNorm);
  const safeRecConf =
    recognizerConfidence >= 0.01 && recognizerConfidence <= 1.0 ? recognizerConfidence : 0.85;

  if (isDefaultFamily) {
    const tokens = clean.split(' ');
    const firstToken = tokens[0] || '';
    const secondToken = tokens[1] || '';
    if (
      REJECTED_WORDS_FOR_JOHNNY.has(firstToken) ||
      ((firstToken === 'hey' ||
        firstToken === 'hi' ||
        firstToken === 'ok' ||
        firstToken === 'hello' ||
        firstToken === 'হে' ||
        firstToken === 'হেই') &&
        REJECTED_WORDS_FOR_JOHNNY.has(secondToken))
    ) {
      return {
        matched: false,
        confidence: 0,
        matchedVariant: '',
        remainingCommand: '',
        rejectedReason: 'rejected_confusable_word',
      };
    }
  }

  const targetRoots = isDefaultFamily
    ? Array.from(new Set([configuredNorm, ...DEFAULT_FAMILY_ROOTS]))
    : [configuredNorm];

  let candidate = clean;
  const matchesExactRootPrefix = targetRoots.some(
    (root) => candidate === root || candidate.startsWith(`${root} `)
  );
  if (!matchesExactRootPrefix) {
    for (const prefix of CUSTOM_OPTIONAL_PREFIXES) {
      if (!configuredNorm.startsWith(prefix) && candidate.startsWith(prefix)) {
        candidate = candidate.slice(prefix.length).trim();
        break;
      }
    }
  }

  let bestVariant = '';
  let bestScore = 0;
  let remainder = '';

  for (const root of targetRoots) {
    const repeatedRoot = `${root} ${root}`;
    let score = 0;
    let rem = '';
    if (candidate === repeatedRoot) {
      score = Math.min(1, 0.5 + 0.5 * safeRecConf);
      rem = '';
    } else if (candidate.startsWith(`${repeatedRoot} `)) {
      score = Math.min(1, 0.48 + 0.52 * safeRecConf);
      rem = candidate.slice(repeatedRoot.length).trim();
    } else if (candidate === root) {
      score = Math.min(1, 0.5 + 0.5 * safeRecConf);
      rem = '';
    } else if (candidate.startsWith(`${root} `)) {
      score = Math.min(1, 0.48 + 0.52 * safeRecConf);
      rem = candidate.slice(root.length).trim();
    } else {
      continue;
    }

    if (score > bestScore) {
      bestScore = score;
      bestVariant = root;
      remainder = rem;
    }
  }

  if (!bestVariant) {
    const words = candidate.split(' ');
    if (
      words.length === 1 &&
      /^[a-z]+$/.test(candidate) &&
      !(isDefaultFamily && REJECTED_WORDS_FOR_JOHNNY.has(candidate))
    ) {
      const fuzzyTargets = isDefaultFamily ? ['johnny', 'zoni'] : [configuredNorm];
      for (const target of fuzzyTargets) {
        if (
          target.length >= 4 &&
          /^[a-z]+$/.test(target) &&
          candidate[0] === target[0] &&
          levenshtein(candidate, target) === 1
        ) {
          bestScore = Math.min(1, 0.8 * safeRecConf);
          bestVariant = target;
          remainder = '';
          break;
        }
      }
    }
  }

  if (!bestVariant) {
    return {
      matched: false,
      confidence: 0,
      matchedVariant: '',
      remainingCommand: '',
      rejectedReason: 'wake_phrase_not_present',
    };
  }

  if (bestScore < config.confidenceThreshold) {
    return {
      matched: false,
      confidence: bestScore,
      matchedVariant: bestVariant,
      remainingCommand: '',
      rejectedReason: 'below_confidence_threshold',
    };
  }

  return {
    matched: true,
    confidence: bestScore,
    matchedVariant: bestVariant,
    remainingCommand: remainder,
    rejectedReason: '',
  };
}

export function stripWakePhraseFromCommand(
  rawText: string,
  wakePhrase: string = DEFAULT_WAKE_WORD_CONFIG.wakePhrase
): string {
  const res = evaluateWakeWordCandidate(
    rawText,
    1.0,
    { wakePhrase, confidenceThreshold: 0.5, cooldownMs: 0 },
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
      wakeWordStatus.voiceState === 'GREETING' ||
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
    wakeWordStatus.voiceState === 'GREETING' ||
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
 * Produces the exact 10-row honest diagnostics model for Settings Section 4.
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
    wakeWordStatus.voiceState === 'ACTIVATING'
      ? 'SUCCESS'
      : wakeWordStatus.voiceState === 'ERROR'
      ? 'FAILED'
      : 'STANDBY');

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

    // Assistant Responding (only when actively speaking)
    if (wakeWordStatus.backgroundServiceRunning && wakeWordStatus.voiceState === 'SPEAKING') {
      return { text: 'Assistant Responding', tone: 'speaking' };
    }

    // Wake Word Detected / Activating / Greeting
    if (
      wakeWordStatus.backgroundServiceRunning &&
      (wakeWordStatus.voiceState === 'WAKE_WORD_DETECTED' ||
        wakeWordStatus.voiceState === 'ACTIVATING' ||
        wakeWordStatus.voiceState === 'GREETING' ||
        stage === 'WAKE_WORD_MATCHED' ||
        stage === 'GREETING_STARTED')
    ) {
      return {
        text: wakeWordStatus.voiceState === 'GREETING' ? 'Johnny Activated!' : 'Wake Word Detected',
        tone: 'connecting',
      };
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
  'GREETING',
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
      return 400;
    case 2:
      return 800;
    case 3:
      return 1600;
    case 4:
      return 3200;
    default:
      return 6000;
  }
}

export interface HandsFreeStatusDisplay {
  label: string;
  tone: 'ok' | 'active' | 'warn' | 'error' | 'muted';
}

/**
 * Produces the exact real-time human-readable status strings for the
 * "Hands-Free Wake Word ('Hey Johnny')" setting control.
 */
export function deriveHandsFreeStatusLabel(params: {
  wakeWordStatus?: WakeWordStatusSnapshot | null;
  sectionState: WakeWordSectionBadgeState;
  bridgeConnected: boolean;
}): HandsFreeStatusDisplay {
  const { wakeWordStatus, sectionState, bridgeConnected } = params;

  if (!bridgeConnected) {
    return {
      label: 'Android APK required for background wake word',
      tone: 'muted',
    };
  }

  if (wakeWordStatus && !wakeWordStatus.micPermissionGranted) {
    return {
      label: 'Microphone permission required',
      tone: 'error',
    };
  }

  switch (sectionState) {
    case 'WAKE_WORD_LISTENING':
      return { label: "Listening for 'Hey Johnny'...", tone: 'ok' };
    case 'WAKE_WORD_DETECTED':
    case 'ACTIVATING':
    case 'GREETING':
      return { label: 'Johnny Activated!', tone: 'active' };
    case 'LISTENING':
    case 'CONNECTED':
      return { label: "I'm listening...", tone: 'active' };
    case 'PROCESSING':
    case 'CONNECTING':
      return { label: 'Thinking...', tone: 'active' };
    case 'SPEAKING':
      return { label: 'Speaking...', tone: 'active' };
    case 'RECONNECTING':
      return { label: 'Reconnecting microphone...', tone: 'warn' };
    case 'PAUSED':
      return { label: 'Paused during active voice link', tone: 'warn' };
    case 'ERROR':
      return {
        label: wakeWordStatus?.lastError?.trim() || 'Microphone permission required',
        tone: 'error',
      };
    default:
      return { label: 'Hands-Free Wake Word Off', tone: 'muted' };
  }
}


