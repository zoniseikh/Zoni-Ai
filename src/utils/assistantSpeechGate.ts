/**
 * Zoni AI — AssistantSpeechGate & AudioStreamEndGuard (TypeScript)
 *
 * Single source of truth for real-time half-duplex microphone gating and turn-taking,
 * mirrored 1:1 by `AssistantSpeechGate.kt` on native Android.
 *
 * State machine:
 *   IDLE -> SPEAKING -> DRAINING -> SETTLING -> IDLE
 *
 * Guarantees:
 * - While state !== 'IDLE' (when halfDuplexEnabled is ON, the default):
 *   * ZERO microphone frames are forwarded to Gemini (not even silence frames).
 *   * No transcription, VAD, voice barge-in, wake-word, or command capture runs.
 *   * The no-speech timer is paused until state returns to IDLE.
 * - Server `turnComplete` moves SPEAKING -> DRAINING (never straight to IDLE);
 *   real audio playback drain moves DRAINING -> SETTLING; after `settleDurationMs`
 *   (default 250ms, configurable 150-400ms) the gate returns to IDLE.
 * - Watchdog reopens the mic after `(receivedAudioDurationMs + 2000ms)` if
 *   `turnComplete` never arrives or playback stalls, and immediately on disconnect.
 * - Physical interrupts (HUD STOP button, notification STOP, keyboard shortcut)
 *   flush playback and reset the gate straight to IDLE.
 */

export type SpeechGateState = 'IDLE' | 'SPEAKING' | 'DRAINING' | 'SETTLING';

export type ResponseSpeedPreset = 'fast' | 'balanced' | 'careful';

export type SpeechGateSource =
  | 'gemini_live'
  | 'local_tts'
  | 'greeting'
  | 'notice'
  | 'stop_ack'
  | 'action_result'
  | 'chime'
  | 'unknown';

export const MIN_SILENCE_DURATION_MS = 200;
export const MAX_SILENCE_DURATION_MS = 1200;
export const MIN_ECHO_SETTLE_MS = 150;
export const MAX_ECHO_SETTLE_MS = 400;
export const DEFAULT_ECHO_SETTLE_MS = 250;
export const DEFAULT_WATCHDOG_PADDING_MS = 2000;
export const DEFAULT_POST_REOPEN_ECHO_GUARD_MS = 300;
export const DEFAULT_PREFIX_PADDING_MS = 100;

export const RESPONSE_SPEED_SILENCE_MS: Record<ResponseSpeedPreset, number> = {
  fast: 200,
  balanced: 300,
  careful: 500,
};

export function normalizeResponseSpeedPreset(raw: unknown): ResponseSpeedPreset {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'fast' || val === 'balanced' || val === 'careful') {
    return val;
  }
  return 'balanced';
}

export function getSilenceDurationForResponseSpeed(preset: ResponseSpeedPreset): number {
  return clampSilenceDurationMs(RESPONSE_SPEED_SILENCE_MS[preset] ?? 300);
}

export function clampSilenceDurationMs(ms: number): number {
  if (!Number.isFinite(ms)) return RESPONSE_SPEED_SILENCE_MS.balanced;
  return Math.max(MIN_SILENCE_DURATION_MS, Math.min(MAX_SILENCE_DURATION_MS, Math.round(ms)));
}

export function clampEchoSettleMs(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_ECHO_SETTLE_MS;
  return Math.max(MIN_ECHO_SETTLE_MS, Math.min(MAX_ECHO_SETTLE_MS, Math.round(ms)));
}

export interface AssistantSpeechGateConfig {
  halfDuplexEnabled: boolean;
  responseSpeed: ResponseSpeedPreset;
  settleDurationMs: number;
  watchdogPaddingMs: number;
  postReopenEchoGuardMs: number;
}

export const DEFAULT_SPEECH_GATE_CONFIG: AssistantSpeechGateConfig = {
  halfDuplexEnabled: true,
  responseSpeed: 'balanced',
  settleDurationMs: DEFAULT_ECHO_SETTLE_MS,
  watchdogPaddingMs: DEFAULT_WATCHDOG_PADDING_MS,
  postReopenEchoGuardMs: DEFAULT_POST_REOPEN_ECHO_GUARD_MS,
};

export interface AssistantSpeechGateDiagnostics {
  state: SpeechGateState;
  halfDuplexEnabled: boolean;
  responseSpeed: ResponseSpeedPreset;
  silenceDurationMs: number;
  settleDurationMs: number;
  activeSource: SpeechGateSource | null;
  sentFrames: number;
  droppedFrames: number;
  droppedFramesWhileSpeaking: number;
  receivedAudioDurationMs: number;
  watchdogDeadlineMs: number;
  settleDeadlineMs: number;
  watchdogRecoveries: number;
  physicalInterrupts: number;
  isNoSpeechTimerPaused: boolean;
  canAcceptVoiceBargeIn: boolean;
  inPostReopenEchoGuard: boolean;
  audioFocusTransientPaused: boolean;
}

export interface AssistantSpeechGateCallbacks {
  onStateChange?: (prev: SpeechGateState, next: SpeechGateState, reason: string) => void;
  onMicPausedForSpeech?: (reason: string) => void;
  onMicReopened?: (reason: string) => void;
  onWatchdogTriggered?: (elapsedMs: number) => void;
}

export class AssistantSpeechGate {
  private state: SpeechGateState = 'IDLE';
  private config: AssistantSpeechGateConfig;
  private activeSource: SpeechGateSource | null = null;
  private speechStartedAtMs = 0;
  private receivedAudioDurationMs = 0;
  private watchdogDeadlineMs = 0;
  private settleDeadlineMs = 0;
  private micReopenedAtMs = 0;
  private sentFrames = 0;
  private droppedFrames = 0;
  private droppedFramesWhileSpeaking = 0;
  private watchdogRecoveries = 0;
  private physicalInterrupts = 0;
  private audioFocusTransientPaused = false;
  private activeLocalSpeechDepth = 0;

  constructor(
    initialConfig: Partial<AssistantSpeechGateConfig> = {},
    private readonly callbacks: AssistantSpeechGateCallbacks = {},
    private readonly nowClock: () => number = () => Date.now()
  ) {
    this.config = {
      halfDuplexEnabled:
        initialConfig.halfDuplexEnabled ?? DEFAULT_SPEECH_GATE_CONFIG.halfDuplexEnabled,
      responseSpeed: normalizeResponseSpeedPreset(
        initialConfig.responseSpeed ?? DEFAULT_SPEECH_GATE_CONFIG.responseSpeed
      ),
      settleDurationMs: clampEchoSettleMs(
        initialConfig.settleDurationMs ?? DEFAULT_SPEECH_GATE_CONFIG.settleDurationMs
      ),
      watchdogPaddingMs: Math.max(
        500,
        Math.round(
          initialConfig.watchdogPaddingMs ?? DEFAULT_SPEECH_GATE_CONFIG.watchdogPaddingMs
        )
      ),
      postReopenEchoGuardMs: Math.max(
        0,
        Math.round(
          initialConfig.postReopenEchoGuardMs ??
            DEFAULT_SPEECH_GATE_CONFIG.postReopenEchoGuardMs
        )
      ),
    };
  }

  public getState(): SpeechGateState {
    this.evaluateTimers();
    return this.state;
  }

  public getConfig(): AssistantSpeechGateConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<AssistantSpeechGateConfig>): AssistantSpeechGateConfig {
    this.config = {
      ...this.config,
      ...(patch.halfDuplexEnabled !== undefined
        ? { halfDuplexEnabled: Boolean(patch.halfDuplexEnabled) }
        : {}),
      ...(patch.responseSpeed !== undefined
        ? { responseSpeed: normalizeResponseSpeedPreset(patch.responseSpeed) }
        : {}),
      ...(patch.settleDurationMs !== undefined
        ? { settleDurationMs: clampEchoSettleMs(patch.settleDurationMs) }
        : {}),
      ...(patch.watchdogPaddingMs !== undefined
        ? { watchdogPaddingMs: Math.max(500, Math.round(patch.watchdogPaddingMs)) }
        : {}),
      ...(patch.postReopenEchoGuardMs !== undefined
        ? { postReopenEchoGuardMs: Math.max(0, Math.round(patch.postReopenEchoGuardMs)) }
        : {}),
    };
    return this.getConfig();
  }

  public getSilenceDurationMs(): number {
    return getSilenceDurationForResponseSpeed(this.config.responseSpeed);
  }

  private transitionTo(next: SpeechGateState, reason: string, nowMs: number): void {
    const prev = this.state;
    if (prev === next) return;
    this.state = next;
    if (prev === 'IDLE' && next !== 'IDLE') {
      this.callbacks.onMicPausedForSpeech?.(reason);
    }
    this.callbacks.onStateChange?.(prev, next, reason);
    if (prev !== 'IDLE' && next === 'IDLE') {
      this.activeSource = null;
      this.receivedAudioDurationMs = 0;
      this.watchdogDeadlineMs = 0;
      this.settleDeadlineMs = 0;
      this.speechStartedAtMs = 0;
      this.activeLocalSpeechDepth = 0;
      this.micReopenedAtMs = nowMs;
      this.callbacks.onMicReopened?.(reason);
    }
  }

  private refreshWatchdog(nowMs: number): void {
    if (this.speechStartedAtMs <= 0) {
      this.speechStartedAtMs = nowMs;
    }
    // Watchdog fires after (receivedAudioDurationMs + 2000ms) from speech start,
    // or at least (now + 2000ms) while chunks are still actively arriving.
    const fromStart =
      this.speechStartedAtMs + this.receivedAudioDurationMs + this.config.watchdogPaddingMs;
    const fromNow = nowMs + this.config.watchdogPaddingMs;
    this.watchdogDeadlineMs = Math.max(fromStart, fromNow);
  }

  /**
   * Called when the first Gemini Live output audio chunk OR output transcription arrives.
   * Transitions IDLE / SETTLING / DRAINING -> SPEAKING.
   */
  public onAssistantOutputStarted(
    source: SpeechGateSource = 'gemini_live',
    audioDurationMs: number = 0
  ): void {
    const now = this.nowClock();
    this.activeSource = source;
    this.settleDeadlineMs = 0;
    const safeDur = Math.max(0, Number.isFinite(audioDurationMs) ? audioDurationMs : 0);
    if (this.state === 'IDLE' || this.state === 'SETTLING') {
      this.speechStartedAtMs = now;
      this.receivedAudioDurationMs = safeDur;
    } else {
      this.receivedAudioDurationMs += safeDur;
    }
    this.refreshWatchdog(now);
    this.transitionTo('SPEAKING', `output_started:${source}`, now);
  }

  /**
   * Called for each streamed Gemini Live output audio chunk with its real PCM duration in ms.
   */
  public onAssistantAudioChunk(durationMs: number, source: SpeechGateSource = 'gemini_live'): void {
    const now = this.nowClock();
    const safeDur = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    if (this.state !== 'SPEAKING') {
      this.onAssistantOutputStarted(source, safeDur);
      return;
    }
    this.receivedAudioDurationMs += safeDur;
    this.refreshWatchdog(now);
  }

  /**
   * Called when server sends `turnComplete`.
   * NEVER reopens the mic immediately — transitions SPEAKING -> DRAINING and waits
   * for real playback drain (`onPlaybackDrained`).
   */
  public onServerTurnComplete(): void {
    const now = this.nowClock();
    if (this.state === 'IDLE') return;
    if (this.state === 'SPEAKING') {
      // Tighten watchdog so stalled AudioTrack / AudioContext still recovers safely
      // within receivedAudioDurationMs + watchdogPaddingMs from speech start.
      const totalBudget =
        this.speechStartedAtMs + this.receivedAudioDurationMs + this.config.watchdogPaddingMs;
      this.watchdogDeadlineMs = Math.max(totalBudget, now + this.config.watchdogPaddingMs);
      this.transitionTo('DRAINING', 'server_turn_complete', now);
    }
  }

  /**
   * Called ONLY when the audio output queue has truly finished playing
   * (Web Audio last scheduled AudioBufferSourceNode `onended`, or Android AudioTrack
   * `playbackHeadPosition >= framesWritten`).
   * Transitions DRAINING -> SETTLING for `settleDurationMs` (default 250ms).
   */
  public onPlaybackDrained(): void {
    const now = this.nowClock();
    if (this.state !== 'DRAINING' && this.state !== 'SPEAKING') return;
    if (this.activeLocalSpeechDepth > 0) return;
    this.settleDeadlineMs = now + this.config.settleDurationMs;
    this.watchdogDeadlineMs = 0;
    this.transitionTo('SETTLING', 'playback_drained', now);
  }

  /**
   * Gates all local speech & chimes (wake greeting, notices, stop ack, spoken action results,
   * activation chime) through the exact same state machine.
   */
  public onLocalSpeechStarted(
    source: SpeechGateSource = 'local_tts',
    estimatedDurationMs: number = 1500
  ): void {
    const now = this.nowClock();
    this.activeLocalSpeechDepth += 1;
    this.activeSource = source;
    this.settleDeadlineMs = 0;
    const safeDur = Math.max(0, Number.isFinite(estimatedDurationMs) ? estimatedDurationMs : 0);
    if (this.state === 'IDLE' || this.state === 'SETTLING') {
      this.speechStartedAtMs = now;
      this.receivedAudioDurationMs = safeDur;
    } else {
      this.receivedAudioDurationMs += safeDur;
    }
    this.refreshWatchdog(now);
    this.transitionTo('SPEAKING', `local_speech_started:${source}`, now);
  }

  /**
   * Called when local TTS utterance or chime finishes playing.
   * Transitions SPEAKING -> DRAINING -> SETTLING so the room echo tail dies out.
   */
  public onLocalSpeechFinished(reason: string = 'local_speech_finished'): void {
    const now = this.nowClock();
    if (this.activeLocalSpeechDepth > 0) {
      this.activeLocalSpeechDepth -= 1;
    }
    if (this.activeLocalSpeechDepth > 0) return;
    if (this.state === 'IDLE') return;
    if (this.state === 'SPEAKING') {
      this.transitionTo('DRAINING', `${reason}:draining`, now);
    }
    if (this.state === 'DRAINING') {
      this.settleDeadlineMs = now + this.config.settleDurationMs;
      this.watchdogDeadlineMs = 0;
      this.transitionTo('SETTLING', reason, now);
    }
  }

  /**
   * Physical / non-voice interrupt (HUD STOP button, Android notification STOP, keyboard shortcut).
   * Flushes playback and immediately reopens the mic (state -> IDLE).
   */
  public onPhysicalInterrupt(reason: string = 'physical_interrupt'): void {
    const now = this.nowClock();
    this.physicalInterrupts += 1;
    this.audioFocusTransientPaused = false;
    this.activeLocalSpeechDepth = 0;
    if (this.state !== 'IDLE') {
      this.transitionTo('IDLE', reason, now);
    } else {
      this.micReopenedAtMs = now;
    }
  }

  /**
   * WebSocket disconnected: immediately reopen gate to IDLE so Zoni never gets stuck deaf.
   */
  public onSocketDisconnected(): void {
    const now = this.nowClock();
    this.audioFocusTransientPaused = false;
    this.activeLocalSpeechDepth = 0;
    if (this.state !== 'IDLE') {
      this.transitionTo('IDLE', 'socket_disconnected', now);
    }
  }

  /**
   * Transient audio focus loss (e.g., phone notification chime or brief system duck):
   * pauses playback cleanly and leaves the gate consistent without deadlocking.
   */
  public onAudioFocusLostTransient(): void {
    const now = this.nowClock();
    this.audioFocusTransientPaused = true;
    this.activeLocalSpeechDepth = 0;
    if (this.state !== 'IDLE') {
      this.transitionTo('IDLE', 'audio_focus_lost_transient', now);
    }
  }

  public onAudioFocusRegained(): void {
    this.audioFocusTransientPaused = false;
  }

  /**
   * Advances settle & watchdog timers against `nowMs` (or clock).
   * Safe to call on every audio frame AND from a periodic timer.
   */
  public evaluateTimers(nowMs: number = this.nowClock()): SpeechGateState {
    if (this.state === 'SETTLING' && this.settleDeadlineMs > 0 && nowMs >= this.settleDeadlineMs) {
      this.transitionTo('IDLE', 'settle_complete', nowMs);
      return this.state;
    }

    if (
      (this.state === 'SPEAKING' || this.state === 'DRAINING') &&
      this.watchdogDeadlineMs > 0 &&
      nowMs >= this.watchdogDeadlineMs
    ) {
      const elapsed = this.speechStartedAtMs > 0 ? Math.max(0, nowMs - this.speechStartedAtMs) : 0;
      this.watchdogRecoveries += 1;
      this.callbacks.onWatchdogTriggered?.(elapsed);
      this.transitionTo('IDLE', 'watchdog_timeout', nowMs);
      return this.state;
    }

    return this.state;
  }

  /**
   * True ONLY when microphone capture & forwarding to Gemini is allowed.
   * When `halfDuplexEnabled` is ON (default), returns true ONLY in `IDLE`.
   */
  public canCaptureMic(nowMs: number = this.nowClock()): boolean {
    this.evaluateTimers(nowMs);
    if (!this.config.halfDuplexEnabled) return true;
    return this.state === 'IDLE';
  }

  /**
   * Evaluates one incoming microphone frame and updates `sentFrames` / `droppedFrames`.
   * While gated, caller MUST drop the frame and forward ZERO audio bytes.
   */
  public evaluateMicFrame(nowMs: number = this.nowClock()): boolean {
    const allowed = this.canCaptureMic(nowMs);
    if (allowed) {
      this.sentFrames += 1;
    } else {
      this.droppedFrames += 1;
      this.droppedFramesWhileSpeaking += 1;
    }
    return allowed;
  }

  /**
   * Voice barge-in is strictly disabled while half-duplex mode is ON.
   */
  public canAcceptVoiceBargeIn(): boolean {
    return !this.config.halfDuplexEnabled;
  }

  /**
   * No-speech idle timer must pause whenever Zoni is speaking, draining, or settling.
   */
  public isNoSpeechTimerPaused(nowMs: number = this.nowClock()): boolean {
    this.evaluateTimers(nowMs);
    return this.state !== 'IDLE';
  }

  /**
   * Second line of defense: returns true during SETTLING and for the first
   * `postReopenEchoGuardMs` (default 300ms) after returning to IDLE.
   */
  public isInPostReopenEchoGuard(nowMs: number = this.nowClock()): boolean {
    this.evaluateTimers(nowMs);
    if (this.state === 'SETTLING') return true;
    if (this.state === 'IDLE' && this.micReopenedAtMs > 0) {
      return nowMs - this.micReopenedAtMs < this.config.postReopenEchoGuardMs;
    }
    return false;
  }

  public resetFrameCounters(): void {
    this.sentFrames = 0;
    this.droppedFrames = 0;
    this.droppedFramesWhileSpeaking = 0;
  }

  public getDiagnostics(nowMs: number = this.nowClock()): AssistantSpeechGateDiagnostics {
    this.evaluateTimers(nowMs);
    return {
      state: this.state,
      halfDuplexEnabled: this.config.halfDuplexEnabled,
      responseSpeed: this.config.responseSpeed,
      silenceDurationMs: this.getSilenceDurationMs(),
      settleDurationMs: this.config.settleDurationMs,
      activeSource: this.activeSource,
      sentFrames: this.sentFrames,
      droppedFrames: this.droppedFrames,
      droppedFramesWhileSpeaking: this.droppedFramesWhileSpeaking,
      receivedAudioDurationMs: Math.round(this.receivedAudioDurationMs),
      watchdogDeadlineMs: this.watchdogDeadlineMs,
      settleDeadlineMs: this.settleDeadlineMs,
      watchdogRecoveries: this.watchdogRecoveries,
      physicalInterrupts: this.physicalInterrupts,
      isNoSpeechTimerPaused: this.state !== 'IDLE',
      canAcceptVoiceBargeIn: !this.config.halfDuplexEnabled,
      inPostReopenEchoGuard: this.isInPostReopenEchoGuard(nowMs),
      audioFocusTransientPaused: this.audioFocusTransientPaused,
    };
  }
}

/**
 * Guarantees `audioStreamEnd` is sent at most once per user speech turn and strictly
 * in order AFTER at least one user speech audio frame has been sent.
 */
export class AudioStreamEndGuard {
  private hasSentSpeechAudioInTurn = false;
  private sentAudioStreamEndInTurn = false;

  public onSpeechFrameSent(): void {
    this.hasSentSpeechAudioInTurn = true;
    this.sentAudioStreamEndInTurn = false;
  }

  public tryConsumeAudioStreamEnd(): boolean {
    if (!this.hasSentSpeechAudioInTurn || this.sentAudioStreamEndInTurn) {
      return false;
    }
    this.sentAudioStreamEndInTurn = true;
    this.hasSentSpeechAudioInTurn = false;
    return true;
  }

  public hasPendingSpeechAudio(): boolean {
    return this.hasSentSpeechAudioInTurn && !this.sentAudioStreamEndInTurn;
  }

  public resetTurn(): void {
    this.hasSentSpeechAudioInTurn = false;
    this.sentAudioStreamEndInTurn = false;
  }
}

/**
 * Estimates duration in milliseconds of a base64-encoded PCM16 mono chunk.
 */
export function estimatePcm16Base64DurationMs(
  base64Pcm: string,
  sampleRateHz: number = 24000
): number {
  if (!base64Pcm || sampleRateHz <= 0) return 0;
  const approxBytes = Math.floor((base64Pcm.length * 3) / 4);
  const samples = approxBytes / 2;
  return (samples / sampleRateHz) * 1000;
}
