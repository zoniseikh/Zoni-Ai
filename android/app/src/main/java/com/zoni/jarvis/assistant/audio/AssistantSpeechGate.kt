package com.zoni.jarvis.assistant.audio

/**
 * Zoni AI — AssistantSpeechGate & AudioStreamEndGuard (Kotlin / Native Android)
 *
 * Single source of truth for real-time half-duplex microphone gating and turn-taking,
 * matching `src/utils/assistantSpeechGate.ts` 1:1.
 *
 * State machine:
 *   IDLE -> SPEAKING -> DRAINING -> SETTLING -> IDLE
 *
 * Guarantees:
 * - While state != IDLE (when halfDuplexEnabled is ON, default true):
 *   * ZERO microphone frames are forwarded to Gemini (not even silence frames).
 *   * No transcription, VAD, voice barge-in, wake-word, or command capture runs.
 *   * No-speech timer is paused until state returns to IDLE.
 * - Server turnComplete moves SPEAKING -> DRAINING (never straight to IDLE);
 *   real AudioTrack playbackHeadPosition drain moves DRAINING -> SETTLING;
 *   after settleDurationMs (default 250ms, configurable 150-400ms) the gate returns to IDLE.
 * - Watchdog reopens the mic after (receivedAudioDurationMs + 2000ms) if turnComplete
 *   never arrives or playback stalls, and immediately on disconnect.
 * - Physical interrupts (notification STOP button, HUD STOP) flush playback and reset
 *   the gate straight to IDLE.
 */

enum class SpeechGateState {
    IDLE,
    SPEAKING,
    DRAINING,
    SETTLING
}

enum class ResponseSpeedPreset(val id: String, val silenceDurationMs: Int) {
    FAST("fast", 200),
    BALANCED("balanced", 300),
    CAREFUL("careful", 500);

    companion object {
        const val MIN_SILENCE_MS = 200
        const val MAX_SILENCE_MS = 1200

        fun fromId(raw: String?): ResponseSpeedPreset {
            return when (raw?.trim()?.lowercase()) {
                "fast" -> FAST
                "careful" -> CAREFUL
                else -> BALANCED
            }
        }

        fun clampSilenceDurationMs(ms: Int): Int = ms.coerceIn(MIN_SILENCE_MS, MAX_SILENCE_MS)
    }
}

enum class SpeechGateSource {
    GEMINI_LIVE,
    LOCAL_TTS,
    GREETING,
    NOTICE,
    STOP_ACK,
    ACTION_RESULT,
    CHIME,
    UNKNOWN
}

data class AssistantSpeechGateConfig(
    val halfDuplexEnabled: Boolean = true,
    val responseSpeed: ResponseSpeedPreset = ResponseSpeedPreset.BALANCED,
    val settleDurationMs: Long = DEFAULT_ECHO_SETTLE_MS,
    val watchdogPaddingMs: Long = DEFAULT_WATCHDOG_PADDING_MS,
    val postReopenEchoGuardMs: Long = DEFAULT_POST_REOPEN_ECHO_GUARD_MS
) {
    companion object {
        const val MIN_ECHO_SETTLE_MS = 150L
        const val MAX_ECHO_SETTLE_MS = 400L
        const val DEFAULT_ECHO_SETTLE_MS = 250L
        const val DEFAULT_WATCHDOG_PADDING_MS = 2000L
        const val DEFAULT_POST_REOPEN_ECHO_GUARD_MS = 300L
        const val DEFAULT_PREFIX_PADDING_MS = 100

        fun clampSettleDurationMs(ms: Long): Long = ms.coerceIn(MIN_ECHO_SETTLE_MS, MAX_ECHO_SETTLE_MS)
    }
}

data class AssistantSpeechGateDiagnostics(
    val state: SpeechGateState,
    val halfDuplexEnabled: Boolean,
    val responseSpeed: ResponseSpeedPreset,
    val silenceDurationMs: Int,
    val settleDurationMs: Long,
    val activeSource: SpeechGateSource?,
    val sentFrames: Long,
    val droppedFrames: Long,
    val droppedFramesWhileSpeaking: Long,
    val receivedAudioDurationMs: Long,
    val watchdogDeadlineMs: Long,
    val settleDeadlineMs: Long,
    val watchdogRecoveries: Int,
    val physicalInterrupts: Int,
    val isNoSpeechTimerPaused: Boolean,
    val canAcceptVoiceBargeIn: Boolean,
    val inPostReopenEchoGuard: Boolean,
    val audioFocusTransientPaused: Boolean
)

class AssistantSpeechGate(
    initialConfig: AssistantSpeechGateConfig = AssistantSpeechGateConfig(),
    private val onStateChange: ((prev: SpeechGateState, next: SpeechGateState, reason: String) -> Unit)? = null,
    private val onMicPausedForSpeech: ((reason: String) -> Unit)? = null,
    private val onMicReopened: ((reason: String) -> Unit)? = null,
    private val onWatchdogTriggered: ((elapsedMs: Long) -> Unit)? = null,
    private val nowClock: () -> Long = { System.currentTimeMillis() }
) {
    private val lock = Any()

    private var state: SpeechGateState = SpeechGateState.IDLE
    private var config: AssistantSpeechGateConfig = initialConfig.copy(
        settleDurationMs = AssistantSpeechGateConfig.clampSettleDurationMs(initialConfig.settleDurationMs),
        watchdogPaddingMs = initialConfig.watchdogPaddingMs.coerceAtLeast(500L),
        postReopenEchoGuardMs = initialConfig.postReopenEchoGuardMs.coerceAtLeast(0L)
    )

    private var activeSource: SpeechGateSource? = null
    private var speechStartedAtMs: Long = 0L
    private var receivedAudioDurationMs: Double = 0.0
    private var watchdogDeadlineMs: Long = 0L
    private var settleDeadlineMs: Long = 0L
    private var micReopenedAtMs: Long = 0L
    private var sentFrames: Long = 0L
    private var droppedFrames: Long = 0L
    private var droppedFramesWhileSpeaking: Long = 0L
    private var watchdogRecoveries: Int = 0
    private var physicalInterrupts: Int = 0
    private var audioFocusTransientPaused: Boolean = false
    private var activeLocalSpeechDepth: Int = 0

    fun getState(): SpeechGateState = synchronized(lock) {
        evaluateTimersLocked(nowClock())
        state
    }

    fun getConfig(): AssistantSpeechGateConfig = synchronized(lock) { config }

    fun updateConfig(
        halfDuplexEnabled: Boolean? = null,
        responseSpeed: ResponseSpeedPreset? = null,
        settleDurationMs: Long? = null,
        watchdogPaddingMs: Long? = null,
        postReopenEchoGuardMs: Long? = null
    ): AssistantSpeechGateConfig = synchronized(lock) {
        config = config.copy(
            halfDuplexEnabled = halfDuplexEnabled ?: config.halfDuplexEnabled,
            responseSpeed = responseSpeed ?: config.responseSpeed,
            settleDurationMs = settleDurationMs?.let {
                AssistantSpeechGateConfig.clampSettleDurationMs(it)
            } ?: config.settleDurationMs,
            watchdogPaddingMs = watchdogPaddingMs?.coerceAtLeast(500L) ?: config.watchdogPaddingMs,
            postReopenEchoGuardMs = postReopenEchoGuardMs?.coerceAtLeast(0L) ?: config.postReopenEchoGuardMs
        )
        config
    }

    fun getSilenceDurationMs(): Int = synchronized(lock) {
        ResponseSpeedPreset.clampSilenceDurationMs(config.responseSpeed.silenceDurationMs)
    }

    private fun refreshWatchdogLocked(nowMs: Long) {
        if (speechStartedAtMs <= 0L) {
            speechStartedAtMs = nowMs
        }
        val fromStart = speechStartedAtMs + receivedAudioDurationMs.toLong() + config.watchdogPaddingMs
        val fromNow = nowMs + config.watchdogPaddingMs
        watchdogDeadlineMs = maxOf(fromStart, fromNow)
    }

    private data class PendingNotification(
        val prev: SpeechGateState,
        val next: SpeechGateState,
        val reason: String,
        val pausedMic: Boolean,
        val reopenedMic: Boolean,
        val watchdogElapsedMs: Long? = null
    )

    private fun dispatch(note: PendingNotification?) {
        if (note == null) return
        if (note.watchdogElapsedMs != null) {
            onWatchdogTriggered?.invoke(note.watchdogElapsedMs)
        }
        if (note.pausedMic) {
            onMicPausedForSpeech?.invoke(note.reason)
        }
        onStateChange?.invoke(note.prev, note.next, note.reason)
        if (note.reopenedMic) {
            onMicReopened?.invoke(note.reason)
        }
    }

    private fun transitionLocked(
        next: SpeechGateState,
        reason: String,
        nowMs: Long,
        watchdogElapsedMs: Long? = null
    ): PendingNotification? {
        val prev = state
        if (prev == next) return null
        state = next
        val pausedMic = prev == SpeechGateState.IDLE && next != SpeechGateState.IDLE
        val reopenedMic = prev != SpeechGateState.IDLE && next == SpeechGateState.IDLE
        if (reopenedMic) {
            activeSource = null
            receivedAudioDurationMs = 0.0
            watchdogDeadlineMs = 0L
            settleDeadlineMs = 0L
            speechStartedAtMs = 0L
            activeLocalSpeechDepth = 0
            micReopenedAtMs = nowMs
        }
        return PendingNotification(prev, next, reason, pausedMic, reopenedMic, watchdogElapsedMs)
    }

    fun onAssistantOutputStarted(
        source: SpeechGateSource,
        audioDurationMs: Long
    ) = onAssistantOutputStarted(source, audioDurationMs.toDouble())

    fun onAssistantOutputStarted(
        source: SpeechGateSource = SpeechGateSource.GEMINI_LIVE,
        audioDurationMs: Double = 0.0
    ) {
        val note = synchronized(lock) {
            val now = nowClock()
            activeSource = source
            settleDeadlineMs = 0L
            val safeDur = audioDurationMs.coerceAtLeast(0.0)
            if (state == SpeechGateState.IDLE || state == SpeechGateState.SETTLING) {
                speechStartedAtMs = now
                receivedAudioDurationMs = safeDur
            } else {
                receivedAudioDurationMs += safeDur
            }
            refreshWatchdogLocked(now)
            transitionLocked(SpeechGateState.SPEAKING, "output_started:${source.name.lowercase()}", now)
        }
        dispatch(note)
    }

    fun onAssistantAudioChunk(
        durationMs: Double,
        source: SpeechGateSource = SpeechGateSource.GEMINI_LIVE
    ) {
        val note = synchronized(lock) {
            val now = nowClock()
            val safeDur = durationMs.coerceAtLeast(0.0)
            if (state != SpeechGateState.SPEAKING) {
                activeSource = source
                settleDeadlineMs = 0L
                if (state == SpeechGateState.IDLE || state == SpeechGateState.SETTLING) {
                    speechStartedAtMs = now
                    receivedAudioDurationMs = safeDur
                } else {
                    receivedAudioDurationMs += safeDur
                }
                refreshWatchdogLocked(now)
                transitionLocked(SpeechGateState.SPEAKING, "output_started:${source.name.lowercase()}", now)
            } else {
                receivedAudioDurationMs += safeDur
                refreshWatchdogLocked(now)
                null
            }
        }
        dispatch(note)
    }

    fun onServerTurnComplete() {
        val note = synchronized(lock) {
            val now = nowClock()
            if (state == SpeechGateState.SPEAKING) {
                val totalBudget = speechStartedAtMs + receivedAudioDurationMs.toLong() + config.watchdogPaddingMs
                watchdogDeadlineMs = maxOf(totalBudget, now + config.watchdogPaddingMs)
                transitionLocked(SpeechGateState.DRAINING, "server_turn_complete", now)
            } else {
                null
            }
        }
        dispatch(note)
    }

    fun onPlaybackDrained() {
        val note = synchronized(lock) {
            val now = nowClock()
            if ((state == SpeechGateState.DRAINING || state == SpeechGateState.SPEAKING) &&
                activeLocalSpeechDepth == 0
            ) {
                settleDeadlineMs = now + config.settleDurationMs
                watchdogDeadlineMs = 0L
                transitionLocked(SpeechGateState.SETTLING, "playback_drained", now)
            } else {
                null
            }
        }
        dispatch(note)
    }

    fun onLocalSpeechStarted(
        source: SpeechGateSource,
        estimatedDurationMs: Long
    ) = onLocalSpeechStarted(source, estimatedDurationMs.toDouble())

    fun onLocalSpeechStarted(
        source: SpeechGateSource = SpeechGateSource.LOCAL_TTS,
        estimatedDurationMs: Double = 1500.0
    ) {
        val note = synchronized(lock) {
            val now = nowClock()
            activeLocalSpeechDepth += 1
            activeSource = source
            settleDeadlineMs = 0L
            val safeDur = estimatedDurationMs.coerceAtLeast(0.0)
            if (state == SpeechGateState.IDLE || state == SpeechGateState.SETTLING) {
                speechStartedAtMs = now
                receivedAudioDurationMs = safeDur
            } else {
                receivedAudioDurationMs += safeDur
            }
            refreshWatchdogLocked(now)
            transitionLocked(SpeechGateState.SPEAKING, "local_speech_started:${source.name.lowercase()}", now)
        }
        dispatch(note)
    }

    fun onLocalSpeechFinished(reason: String = "local_speech_finished") {
        val notes = mutableListOf<PendingNotification>()
        synchronized(lock) {
            val now = nowClock()
            if (activeLocalSpeechDepth > 0) {
                activeLocalSpeechDepth -= 1
            }
            if (activeLocalSpeechDepth > 0 || state == SpeechGateState.IDLE) return
            if (state == SpeechGateState.SPEAKING) {
                transitionLocked(SpeechGateState.DRAINING, "$reason:draining", now)?.let { notes.add(it) }
            }
            if (state == SpeechGateState.DRAINING) {
                settleDeadlineMs = now + config.settleDurationMs
                watchdogDeadlineMs = 0L
                transitionLocked(SpeechGateState.SETTLING, reason, now)?.let { notes.add(it) }
            }
        }
        notes.forEach { dispatch(it) }
    }

    fun onPhysicalInterrupt(reason: String = "physical_interrupt") {
        val note = synchronized(lock) {
            val now = nowClock()
            physicalInterrupts += 1
            audioFocusTransientPaused = false
            activeLocalSpeechDepth = 0
            if (state != SpeechGateState.IDLE) {
                transitionLocked(SpeechGateState.IDLE, reason, now)
            } else {
                micReopenedAtMs = now
                null
            }
        }
        dispatch(note)
    }

    fun onSocketDisconnected() {
        val note = synchronized(lock) {
            val now = nowClock()
            audioFocusTransientPaused = false
            activeLocalSpeechDepth = 0
            if (state != SpeechGateState.IDLE) {
                transitionLocked(SpeechGateState.IDLE, "socket_disconnected", now)
            } else {
                null
            }
        }
        dispatch(note)
    }

    fun onAudioFocusLostTransient() {
        val note = synchronized(lock) {
            val now = nowClock()
            audioFocusTransientPaused = true
            activeLocalSpeechDepth = 0
            if (state != SpeechGateState.IDLE) {
                transitionLocked(SpeechGateState.IDLE, "audio_focus_lost_transient", now)
            } else {
                null
            }
        }
        dispatch(note)
    }

    fun onAudioFocusRegained() {
        synchronized(lock) {
            audioFocusTransientPaused = false
        }
    }

    private fun evaluateTimersLocked(nowMs: Long): PendingNotification? {
        if (state == SpeechGateState.SETTLING && settleDeadlineMs > 0L && nowMs >= settleDeadlineMs) {
            return transitionLocked(SpeechGateState.IDLE, "settle_complete", nowMs)
        }
        if ((state == SpeechGateState.SPEAKING || state == SpeechGateState.DRAINING) &&
            watchdogDeadlineMs > 0L &&
            nowMs >= watchdogDeadlineMs
        ) {
            val elapsed = if (speechStartedAtMs > 0L) (nowMs - speechStartedAtMs).coerceAtLeast(0L) else 0L
            watchdogRecoveries += 1
            return transitionLocked(SpeechGateState.IDLE, "watchdog_timeout", nowMs, watchdogElapsedMs = elapsed)
        }
        return null
    }

    fun evaluateTimers(nowMs: Long = nowClock()): SpeechGateState {
        var note: PendingNotification?
        val current = synchronized(lock) {
            note = evaluateTimersLocked(nowMs)
            state
        }
        dispatch(note)
        return current
    }

    fun canCaptureMic(nowMs: Long = nowClock()): Boolean {
        var note: PendingNotification?
        val allowed = synchronized(lock) {
            note = evaluateTimersLocked(nowMs)
            if (!config.halfDuplexEnabled) true else state == SpeechGateState.IDLE
        }
        dispatch(note)
        return allowed
    }

    fun evaluateMicFrame(nowMs: Long = nowClock()): Boolean {
        var note: PendingNotification?
        val allowed = synchronized(lock) {
            note = evaluateTimersLocked(nowMs)
            val ok = if (!config.halfDuplexEnabled) true else state == SpeechGateState.IDLE
            if (ok) {
                sentFrames += 1L
            } else {
                droppedFrames += 1L
                droppedFramesWhileSpeaking += 1L
            }
            ok
        }
        dispatch(note)
        return allowed
    }

    fun canAcceptVoiceBargeIn(): Boolean = synchronized(lock) { !config.halfDuplexEnabled }

    fun isNoSpeechTimerPaused(nowMs: Long = nowClock()): Boolean {
        var note: PendingNotification?
        val paused = synchronized(lock) {
            note = evaluateTimersLocked(nowMs)
            state != SpeechGateState.IDLE
        }
        dispatch(note)
        return paused
    }

    fun isInPostReopenEchoGuard(nowMs: Long = nowClock()): Boolean {
        var note: PendingNotification?
        val inGuard = synchronized(lock) {
            note = evaluateTimersLocked(nowMs)
            when {
                state == SpeechGateState.SETTLING -> true
                state == SpeechGateState.IDLE && micReopenedAtMs > 0L ->
                    (nowMs - micReopenedAtMs) < config.postReopenEchoGuardMs
                else -> false
            }
        }
        dispatch(note)
        return inGuard
    }

    fun resetFrameCounters() = synchronized(lock) {
        sentFrames = 0L
        droppedFrames = 0L
        droppedFramesWhileSpeaking = 0L
    }

    fun getDiagnostics(nowMs: Long = nowClock()): AssistantSpeechGateDiagnostics {
        var note: PendingNotification?
        val snap = synchronized(lock) {
            note = evaluateTimersLocked(nowMs)
            val inGuard = when {
                state == SpeechGateState.SETTLING -> true
                state == SpeechGateState.IDLE && micReopenedAtMs > 0L ->
                    (nowMs - micReopenedAtMs) < config.postReopenEchoGuardMs
                else -> false
            }
            AssistantSpeechGateDiagnostics(
                state = state,
                halfDuplexEnabled = config.halfDuplexEnabled,
                responseSpeed = config.responseSpeed,
                silenceDurationMs = ResponseSpeedPreset.clampSilenceDurationMs(config.responseSpeed.silenceDurationMs),
                settleDurationMs = config.settleDurationMs,
                activeSource = activeSource,
                sentFrames = sentFrames,
                droppedFrames = droppedFrames,
                droppedFramesWhileSpeaking = droppedFramesWhileSpeaking,
                receivedAudioDurationMs = receivedAudioDurationMs.toLong(),
                watchdogDeadlineMs = watchdogDeadlineMs,
                settleDeadlineMs = settleDeadlineMs,
                watchdogRecoveries = watchdogRecoveries,
                physicalInterrupts = physicalInterrupts,
                isNoSpeechTimerPaused = state != SpeechGateState.IDLE,
                canAcceptVoiceBargeIn = !config.halfDuplexEnabled,
                inPostReopenEchoGuard = inGuard,
                audioFocusTransientPaused = audioFocusTransientPaused
            )
        }
        dispatch(note)
        return snap
    }

    companion object {
        fun estimatePcm16BytesDurationMs(byteCount: Int, sampleRateHz: Int = 24000): Double {
            if (byteCount <= 0 || sampleRateHz <= 0) return 0.0
            val samples = byteCount / 2.0
            return (samples / sampleRateHz.toDouble()) * 1000.0
        }
    }
}

/**
 * Guarantees `audioStreamEnd` is sent at most once per user speech turn and strictly
 * in order AFTER at least one speech audio frame has been sent.
 */
class AudioStreamEndGuard {
    private val lock = Any()
    private var hasSentSpeechAudioInTurn = false
    private var sentAudioStreamEndInTurn = false

    fun onSpeechFrameSent() = synchronized(lock) {
        hasSentSpeechAudioInTurn = true
        sentAudioStreamEndInTurn = false
    }

    fun tryConsumeAudioStreamEnd(): Boolean = synchronized(lock) {
        if (!hasSentSpeechAudioInTurn || sentAudioStreamEndInTurn) {
            false
        } else {
            sentAudioStreamEndInTurn = true
            hasSentSpeechAudioInTurn = false
            true
        }
    }

    fun hasPendingSpeechAudio(): Boolean = synchronized(lock) {
        hasSentSpeechAudioInTurn && !sentAudioStreamEndInTurn
    }

    fun resetTurn() = synchronized(lock) {
        hasSentSpeechAudioInTurn = false
        sentAudioStreamEndInTurn = false
    }
}

/**
 * Estimates duration in milliseconds of a base64-encoded PCM16 mono chunk.
 */
fun estimatePcm16Base64DurationMs(base64Pcm: String, sampleRateHz: Int = 24000): Double {
    if (base64Pcm.isBlank() || sampleRateHz <= 0) return 0.0
    val approxBytes = (base64Pcm.length * 3) / 4
    return AssistantSpeechGate.estimatePcm16BytesDurationMs(approxBytes, sampleRateHz)
}
