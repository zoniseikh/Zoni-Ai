package com.zoni.jarvis.assistant

import com.zoni.jarvis.assistant.audio.AssistantSpeechGate
import com.zoni.jarvis.assistant.audio.AssistantSpeechGateConfig
import com.zoni.jarvis.assistant.audio.AudioStreamEndGuard
import com.zoni.jarvis.assistant.audio.NearFieldVoiceGate
import com.zoni.jarvis.assistant.audio.ResponseSpeedPreset
import com.zoni.jarvis.assistant.audio.SpeechGateSource
import com.zoni.jarvis.assistant.audio.SpeechGateState
import com.zoni.jarvis.assistant.audio.VoiceLatencyTracker
import com.zoni.jarvis.assistant.audio.VoicePipelineStage
import com.zoni.jarvis.assistant.audio.estimatePcm16Base64DurationMs
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin

class AssistantSpeechGateTest {

    private fun makePcm16Sine(samples: Int, amp: Double): ByteArray {
        val out = ByteArray(samples * 2)
        for (i in 0 until samples) {
            val s = (sin(2.0 * PI * 440.0 * i / 16000.0) * amp * Short.MAX_VALUE)
                .toInt()
                .coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt())
            out[i * 2] = (s and 0xFF).toByte()
            out[i * 2 + 1] = ((s shr 8) and 0xFF).toByte()
        }
        return out
    }

    @Test
    fun halfDuplexLifecycleWaitsForRealDrainAndSettleBeforeReopeningMic() {
        var now = 10_000L
        val transitions = mutableListOf<String>()
        var paused = 0
        var reopened = 0

        val gate = AssistantSpeechGate(
            initialConfig = AssistantSpeechGateConfig(
                halfDuplexEnabled = true,
                responseSpeed = ResponseSpeedPreset.BALANCED,
                settleDurationMs = 250L
            ),
            onStateChange = { prev, next, _ -> transitions.add("${prev.name}->${next.name}") },
            onMicPausedForSpeech = { paused += 1 },
            onMicReopened = { reopened += 1 },
            nowClock = { now }
        )

        assertEquals(SpeechGateState.IDLE, gate.getState())
        assertFalse(gate.isNoSpeechTimerPaused())
        assertTrue(gate.evaluateMicFrame())
        assertEquals(1L, gate.getDiagnostics().sentFrames)

        // First audio chunk moves IDLE -> SPEAKING and blocks every mic frame
        gate.onAssistantAudioChunk(400.0, SpeechGateSource.GEMINI_LIVE)
        assertEquals(SpeechGateState.SPEAKING, gate.getState())
        assertEquals(1, paused)
        assertTrue(gate.isNoSpeechTimerPaused())

        repeat(5) {
            now += 30L
            assertFalse(gate.evaluateMicFrame())
        }
        assertEquals(1L, gate.getDiagnostics().sentFrames)
        assertEquals(5L, gate.getDiagnostics().droppedFramesWhileSpeaking)

        // Server turnComplete must NOT reopen mic; enters DRAINING
        gate.onServerTurnComplete()
        assertEquals(SpeechGateState.DRAINING, gate.getState())
        assertFalse(gate.evaluateMicFrame())
        assertTrue(gate.isNoSpeechTimerPaused())

        // Real AudioTrack playbackHeadPosition drain enters SETTLING for 250ms
        now += 200L
        gate.onPlaybackDrained()
        assertEquals(SpeechGateState.SETTLING, gate.getState())
        assertFalse(gate.evaluateMicFrame())

        // Still closed at 249ms
        now += 249L
        assertFalse(gate.evaluateMicFrame())
        assertEquals(SpeechGateState.SETTLING, gate.getState())

        // Reopens cleanly at 250ms
        now += 1L
        assertTrue(gate.evaluateMicFrame())
        assertEquals(SpeechGateState.IDLE, gate.getState())
        assertEquals(1, reopened)
        assertFalse(gate.isNoSpeechTimerPaused())

        // 300ms post-reopen echo guard remains active as second line of defense
        assertTrue(gate.isInPostReopenEchoGuard())
        now += 300L
        assertFalse(gate.isInPostReopenEchoGuard())

        assertEquals(
            listOf("IDLE->SPEAKING", "SPEAKING->DRAINING", "DRAINING->SETTLING", "SETTLING->IDLE"),
            transitions
        )
    }

    @Test
    fun watchdogRecoversWhenTurnCompleteNeverArrives() {
        var now = 50_000L
        var recoveries = 0
        val gate = AssistantSpeechGate(
            initialConfig = AssistantSpeechGateConfig(watchdogPaddingMs = 2000L),
            onWatchdogTriggered = { recoveries += 1 },
            nowClock = { now }
        )

        gate.onAssistantAudioChunk(1200.0, SpeechGateSource.GEMINI_LIVE)
        assertEquals(SpeechGateState.SPEAKING, gate.getState())

        now += 3199L
        assertFalse(gate.evaluateMicFrame())

        now += 1L
        assertTrue(gate.evaluateMicFrame())
        assertEquals(SpeechGateState.IDLE, gate.getState())
        assertEquals(1, recoveries)
        assertEquals(1, gate.getDiagnostics().watchdogRecoveries)
    }

    @Test
    fun disconnectPhysicalInterruptAndTransientAudioFocusNeverDeadlockGate() {
        var now = 2000L
        val gate = AssistantSpeechGate(nowClock = { now })

        // Disconnect resets straight to IDLE
        gate.onAssistantOutputStarted(SpeechGateSource.GEMINI_LIVE, 500.0)
        assertEquals(SpeechGateState.SPEAKING, gate.getState())
        gate.onSocketDisconnected()
        assertEquals(SpeechGateState.IDLE, gate.getState())
        assertTrue(gate.evaluateMicFrame())

        // Physical notification STOP resets straight to IDLE
        gate.onAssistantAudioChunk(600.0, SpeechGateSource.GEMINI_LIVE)
        gate.onServerTurnComplete()
        assertEquals(SpeechGateState.DRAINING, gate.getState())
        gate.onPhysicalInterrupt("notification_stop")
        assertEquals(SpeechGateState.IDLE, gate.getState())
        assertEquals(1, gate.getDiagnostics().physicalInterrupts)

        // Transient audio focus loss pauses cleanly without deadlocking
        gate.onAssistantAudioChunk(900.0, SpeechGateSource.GEMINI_LIVE)
        gate.onAudioFocusLostTransient()
        assertEquals(SpeechGateState.IDLE, gate.getState())
        assertTrue(gate.getDiagnostics().audioFocusTransientPaused)
        gate.onAudioFocusRegained()
        assertFalse(gate.getDiagnostics().audioFocusTransientPaused)
    }

    @Test
    fun halfDuplexDisablesVoiceBargeInAndGatesLocalSpeechAndChimes() {
        var now = 8000L
        val gate = AssistantSpeechGate(
            initialConfig = AssistantSpeechGateConfig(halfDuplexEnabled = true, settleDurationMs = 200L),
            nowClock = { now }
        )
        assertFalse(gate.canAcceptVoiceBargeIn())

        val nearField = NearFieldVoiceGate(allowBargeIn = false)
        val loudFrame = makePcm16Sine(480, 0.5)
        repeat(10) {
            val d = nearField.processPcm16LeFrame(loudFrame, loudFrame.size, 30L, isAssistantSpeaking = true)
            assertFalse(d.shouldInterruptAssistant)
            assertFalse(d.shouldTransmitCurrentFrame)
        }

        // Local TTS + activation chime share the exact same gate
        gate.onLocalSpeechStarted(SpeechGateSource.GREETING, 500L)
        gate.onLocalSpeechStarted(SpeechGateSource.CHIME, 120L)
        assertFalse(gate.evaluateMicFrame())
        gate.onLocalSpeechFinished("chime_done")
        assertEquals(SpeechGateState.SPEAKING, gate.getState())
        gate.onLocalSpeechFinished("greeting_done")
        assertEquals(SpeechGateState.SETTLING, gate.getState())
        now += 200L
        assertTrue(gate.evaluateMicFrame())
        assertEquals(SpeechGateState.IDLE, gate.getState())
    }

    @Test
    fun audioStreamEndGuardFiresOnceStrictlyAfterSpeechFrames() {
        val guard = AudioStreamEndGuard()
        assertFalse(guard.tryConsumeAudioStreamEnd())

        guard.onSpeechFrameSent()
        guard.onSpeechFrameSent()
        assertTrue(guard.hasPendingSpeechAudio())
        assertTrue(guard.tryConsumeAudioStreamEnd())
        assertFalse(guard.hasPendingSpeechAudio())
        assertFalse(guard.tryConsumeAudioStreamEnd())

        guard.onSpeechFrameSent()
        guard.resetTurn()
        assertFalse(guard.tryConsumeAudioStreamEnd())
    }

    @Test
    fun speedPresetsClampingAndLatencyPercentilesAreAccurate() {
        assertEquals(200, ResponseSpeedPreset.FAST.silenceDurationMs)
        assertEquals(300, ResponseSpeedPreset.BALANCED.silenceDurationMs)
        assertEquals(500, ResponseSpeedPreset.CAREFUL.silenceDurationMs)
        assertEquals(200, ResponseSpeedPreset.clampSilenceDurationMs(100))
        assertEquals(150L, AssistantSpeechGateConfig.clampSettleDurationMs(50L))
        assertEquals(400L, AssistantSpeechGateConfig.clampSettleDurationMs(900L))

        val oneSecB64 = "A".repeat(64000)
        val estMs = estimatePcm16Base64DurationMs(oneSecB64, 24000)
        assertTrue(estMs in 990.0..1010.0)

        var ns = 1_000_000_000L
        val tracker = VoiceLatencyTracker(maxHistory = 20, nanoClock = { ns })
        val samples = listOf(420L, 610L, 530L, 880L, 1450L)
        for (eosMs in samples) {
            tracker.beginTurn()
            tracker.recordStageDurationMs(VoicePipelineStage.SPEECH_ENDPOINT_DETECTION, 300.0)
            tracker.markStageStart(VoicePipelineStage.EOS_TO_FIRST_AUDIO)
            tracker.markStageStart(VoicePipelineStage.NETWORK_TO_FIRST_BYTE)
            ns += (eosMs - 20L) * 1_000_000L
            tracker.markStageEnd(VoicePipelineStage.NETWORK_TO_FIRST_BYTE)
            tracker.markStageStart(VoicePipelineStage.PLAYBACK_START)
            ns += 20L * 1_000_000L
            tracker.markStageEnd(VoicePipelineStage.PLAYBACK_START)
            tracker.markStageEnd(VoicePipelineStage.EOS_TO_FIRST_AUDIO)
            tracker.finishTurn(executedLocally = false)
        }

        assertEquals(610.0, tracker.getMedianEosToFirstAudioMs(), 0.5)
        assertTrue(tracker.getP95EosToFirstAudioMs() in 1300.0..1450.0)
        val summary = JSONObject(tracker.getSummaryJson())
        assertEquals(5, summary.getInt("eosToFirstAudioSampleCount"))
        assertEquals(610.0, summary.getDouble("medianEosToFirstAudioMs"), 0.5)
    }
}
