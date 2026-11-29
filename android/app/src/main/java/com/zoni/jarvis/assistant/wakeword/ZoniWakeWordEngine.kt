package com.zoni.jarvis.assistant.wakeword

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import androidx.core.content.ContextCompat
import com.zoni.jarvis.assistant.audio.SpeakerVerificationConfig
import com.zoni.jarvis.assistant.audio.SpeakerVerificationEngine
import com.zoni.jarvis.assistant.audio.SpeakerVoiceprint
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.text.Normalizer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Unified 13-state voice lifecycle shared across Android service, React frontend, and backend.
 */
enum class VoiceLifecycleState {
    DISABLED,
    IDLE,
    WAKE_WORD_LISTENING,
    WAKE_WORD_DETECTED,
    ACTIVATING,
    CONNECTING,
    CONNECTED,
    LISTENING,
    PROCESSING,
    SPEAKING,
    DISCONNECTING,
    RECONNECTING,
    ERROR;

    companion object {
        fun fromString(raw: String?): VoiceLifecycleState {
            val clean = raw?.trim()?.uppercase() ?: return IDLE
            return entries.firstOrNull { it.name == clean } ?: IDLE
        }
    }
}

/**
 * Standardized diagnostic stages logged under tag `ZONI_WAKE_DIAGNOSTIC`
 * and surfaced directly in Settings Section 4.
 */
enum class WakeDiagnosticStage {
    IDLE,
    WAKE_SERVICE_RUNNING,
    MICROPHONE_READY,
    ACOUSTIC_LISTENING,
    ACOUSTIC_CANDIDATE,
    SPEECH_RECOGNITION,
    TRANSCRIPT_RECEIVED,
    WAKE_WORD_MATCHED,
    WAKE_WORD_REJECTED,
    WAKE_EVENT_EMITTED,
    BACKGROUND_ACTIVATION,
    GREETING_STARTED,
    GREETING_COMPLETED,
    GEMINI_CONNECTING,
    GEMINI_CONNECTED,
    COMMAND_MICROPHONE_READY,
    COMMAND_RECEIVED,
    EXECUTING_ACTION,
    ACTION_COMPLETED,
    COMMAND_PROCESSED,
    RETURN_TO_WAKE_LISTENING,
    RECONNECTING,
    ERROR
}

object WakeDiagnosticLogger {
    const val TAG = "ZONI_WAKE_DIAGNOSTIC"

    fun log(stage: WakeDiagnosticStage, detail: String = "", isError: Boolean = false) {
        val ts = System.currentTimeMillis()
        val msg = if (detail.isBlank()) {
            "ts=$ts stage=${stage.name}"
        } else {
            "ts=$ts stage=${stage.name} $detail"
        }
        try {
            if (isError || stage == WakeDiagnosticStage.ERROR) {
                Log.w(TAG, msg)
            } else {
                Log.i(TAG, msg)
            }
        } catch (_: Throwable) {
            // Safe no-op in pure JVM unit tests where android.util.Log is stubbed/unavailable
        }
    }
}

object WakeWordAliasIds {
    const val JOHNNY_EN = "johnny_en"
    const val JOHNNY_BN = "johnny_bn"
    const val HEY_JOHNNY_EN = "hey_johnny_en"
    const val HEY_JOHNNY_BN = "hey_johnny_bn"

    val ALL_DEFAULT_LIST: List<String> = listOf(
        JOHNNY_EN,
        JOHNNY_BN,
        HEY_JOHNNY_EN,
        HEY_JOHNNY_BN
    )

    val ALL_DEFAULT_SET: Set<String> = ALL_DEFAULT_LIST.toSet()

    fun sanitize(raw: Collection<String>?): Set<String> {
        if (raw == null) return ALL_DEFAULT_SET
        val filtered = raw.map { it.trim().lowercase() }.filter { it in ALL_DEFAULT_SET }.toSet()
        return filtered
    }
}

data class WakeWordConfig(
    val wakePhrase: String = DEFAULT_WAKE_PHRASE,
    val enabledAliases: Set<String> = WakeWordAliasIds.ALL_DEFAULT_SET,
    val confidenceThreshold: Float = 0.72f,
    val cooldownMs: Long = 2500L,
    val minUtteranceMs: Long = 150L,
    val maxUtteranceMs: Long = 1450L,
    val trailingSilenceMs: Long = 220L,
    val energyMultiplier: Float = 2.15f,
    val minRmsThreshold: Float = 0.013f,
    val preRollMs: Long = 300L
) {
    companion object {
        const val DEFAULT_WAKE_PHRASE = "Johnny"
    }
}

data class WakeWordMatchResult(
    val matched: Boolean,
    val confidence: Float,
    val matchedVariant: String = "",
    val matchedAliasId: String = "",
    val remainingCommand: String = "",
    val rejectedReason: String = ""
)

data class WakeWordDetectionEvent(
    val wakePhrase: String,
    val matchedVariant: String,
    val confidence: Float,
    val remainingCommand: String,
    val detectedAtMs: Long = System.currentTimeMillis(),
    val verificationLatencyMs: Double = 0.0,
    val recognitionMode: String = "on_device_offline",
    val speakerSimilarity: Float = -1f,
    val handledInBackgroundService: Boolean = false,
    val matchedAliasId: String = ""
)

data class WakeWordStatusSnapshot(
    val wakeWordEnabled: Boolean = false,
    val backgroundServiceRunning: Boolean = false,
    val listening: Boolean = false,
    val wakePhrase: String = WakeWordConfig.DEFAULT_WAKE_PHRASE,
    val enabledAliases: List<String> = WakeWordAliasIds.ALL_DEFAULT_LIST,
    val activeDetectorPhrase: String = "",
    val activeDetectorAliases: List<String> = emptyList(),
    val voiceState: VoiceLifecycleState = VoiceLifecycleState.DISABLED,
    val diagnosticStage: String = WakeDiagnosticStage.IDLE.name,
    val commandMicrophoneReady: Boolean = false,
    val geminiConnected: Boolean = false,
    val micPermissionGranted: Boolean = false,
    val notificationPermissionGranted: Boolean = true,
    val detectorEngine: String = "on_device_two_stage_acoustic_gate",
    val recognitionMode: String = "on_device_offline",
    val lastDetectedAtMs: Long = 0L,
    val lastConfidence: Float = 0f,
    val lastVerificationLatencyMs: Double = 0.0,
    val lastError: String = "",
    val backgroundCommandMode: Boolean = false,
    val wakeMicrophoneStatus: String = "STOPPED",
    val acousticDetectionStatus: String = "STOPPED",
    val speechRecognitionStatus: String = "STANDBY",
    val lastRecognizedTranscript: String = "",
    val wakeWordMatchStatus: String = "WAITING",
    val assistantActivationStatus: String = "STANDBY",
    val greetingStatus: String = "PENDING",
    val wakeToGreetingLatencyMs: Double = 0.0,
    val geminiLiveStatus: String = "STANDBY",
    val commandMicrophoneStatus: String = "STANDBY",
    val commandExecutionStatus: String = "IDLE",
    val lastCommandSummary: String = ""
) {
    fun toJson(): String = JSONObject()
        .put("wakeWordEnabled", wakeWordEnabled)
        .put("backgroundServiceRunning", backgroundServiceRunning)
        .put("listening", listening)
        .put("wakePhrase", wakePhrase)
        .put("enabledAliases", org.json.JSONArray(enabledAliases))
        .put("activeDetectorPhrase", activeDetectorPhrase)
        .put("activeDetectorAliases", org.json.JSONArray(activeDetectorAliases))
        .put("voiceState", voiceState.name)
        .put("diagnosticStage", diagnosticStage)
        .put("commandMicrophoneReady", commandMicrophoneReady)
        .put("geminiConnected", geminiConnected)
        .put("micPermissionGranted", micPermissionGranted)
        .put("notificationPermissionGranted", notificationPermissionGranted)
        .put("detectorEngine", detectorEngine)
        .put("recognitionMode", recognitionMode)
        .put("lastDetectedAtMs", lastDetectedAtMs)
        .put("lastConfidence", lastConfidence.toDouble())
        .put("lastVerificationLatencyMs", lastVerificationLatencyMs)
        .put("lastError", lastError)
        .put("backgroundCommandMode", backgroundCommandMode)
        .put("wakeMicrophoneStatus", wakeMicrophoneStatus)
        .put("acousticDetectionStatus", acousticDetectionStatus)
        .put("speechRecognitionStatus", speechRecognitionStatus)
        .put("lastRecognizedTranscript", lastRecognizedTranscript)
        .put("wakeWordMatchStatus", wakeWordMatchStatus)
        .put("assistantActivationStatus", assistantActivationStatus)
        .put("greetingStatus", greetingStatus)
        .put("wakeToGreetingLatencyMs", wakeToGreetingLatencyMs)
        .put("geminiLiveStatus", geminiLiveStatus)
        .put("commandMicrophoneStatus", commandMicrophoneStatus)
        .put("commandExecutionStatus", commandExecutionStatus)
        .put("lastCommandSummary", lastCommandSummary)
        .toString()
}

/**
 * Pure JVM-testable JARVIS-style wake-phrase matcher supporting the default dual wake phrases:
 * - Primary: "Johnny" (`johnny_en`), "জনি" (`johnny_bn`)
 * - Secondary: "Hey Johnny" (`hey_johnny_en`), "হে জনি" (`hey_johnny_bn`)
 *
 * Strictly distinguishes "Johnny" from "Zoni" and unrelated/confusable words, supports
 * individual alias toggles, NFC Unicode + intra-word hyphen normalization ("JOHN-NY" -> "johnny"),
 * confidence thresholds, cooldown deduplication, and wake-phrase stripping.
 */
object WakeWordMatcher {

    private data class AliasVariant(
        val phrase: String,
        val weight: Float,
        val aliasId: String
    )

    private val JOHNNY_ALIAS_VARIANTS: List<AliasVariant> = listOf(
        // Repeated multi-word phrases checked first so "Johnny, Johnny" / "জনি জনি" never leak into remainingCommand
        AliasVariant("johnny johnny", 1.00f, WakeWordAliasIds.JOHNNY_EN),
        AliasVariant("johny johny", 0.96f, WakeWordAliasIds.JOHNNY_EN),
        AliasVariant("jonny jonny", 0.96f, WakeWordAliasIds.JOHNNY_EN),
        AliasVariant("জনি জনি", 1.00f, WakeWordAliasIds.JOHNNY_BN),
        AliasVariant("জনী জনী", 0.98f, WakeWordAliasIds.JOHNNY_BN),
        AliasVariant("জনি জনী", 0.98f, WakeWordAliasIds.JOHNNY_BN),
        AliasVariant("জনী জনি", 0.98f, WakeWordAliasIds.JOHNNY_BN),
        // Secondary multi-word phrases checked before single-word so "Hey Johnny" / "হে জনি" match cleanly
        AliasVariant("hey johnny", 1.00f, WakeWordAliasIds.HEY_JOHNNY_EN),
        AliasVariant("hey johny", 0.96f, WakeWordAliasIds.HEY_JOHNNY_EN),
        AliasVariant("hey jonny", 0.96f, WakeWordAliasIds.HEY_JOHNNY_EN),
        AliasVariant("হে জনি", 1.00f, WakeWordAliasIds.HEY_JOHNNY_BN),
        AliasVariant("হে জনী", 0.98f, WakeWordAliasIds.HEY_JOHNNY_BN),
        AliasVariant("হেই জনি", 0.96f, WakeWordAliasIds.HEY_JOHNNY_BN),
        AliasVariant("হেই জনী", 0.95f, WakeWordAliasIds.HEY_JOHNNY_BN),
        // Primary single-word phrases
        AliasVariant("johnny", 1.00f, WakeWordAliasIds.JOHNNY_EN),
        AliasVariant("johny", 0.95f, WakeWordAliasIds.JOHNNY_EN),
        AliasVariant("jonny", 0.95f, WakeWordAliasIds.JOHNNY_EN),
        AliasVariant("জনি", 1.00f, WakeWordAliasIds.JOHNNY_BN),
        AliasVariant("জনী", 0.98f, WakeWordAliasIds.JOHNNY_BN)
    )

    private val DEFAULT_JOHNNY_PHRASES = setOf(
        "johnny", "johny", "jonny", "johnny johnny",
        "জনি", "জনী", "জনি জনি", "জনী জনী",
        "hey johnny", "হে জনি", "হে জনী"
    )

    // Similar-sounding unrelated words (including "zoni") that must NEVER falsely trigger "Johnny"
    private val REJECTED_SIMILAR_WORDS = setOf(
        "zoni", "zony", "zonie", "zoney", "zooni", "জোনি", "জোনী",
        "zone", "zones", "zoom", "zero",
        "soni", "sooni", "sony", "sonny",
        "tony", "pony", "bony", "bonny", "donny", "bonnie", "ronnie",
        "moni", "mini", "boni", "roni", "sunny",
        "honey", "money", "funny", "bunny", "phone",
        "done", "gone", "none", "bone", "cone", "tone", "lone",
        "journey", "january", "join", "joint"
    )

    fun normalizeText(raw: String): String {
        val nfc = Normalizer.normalize(raw, Normalizer.Form.NFC)
        return nfc.trim()
            .lowercase()
            // Collapse intra-word hyphens (e.g., "JOHN-NY" -> "johnny") before splitting punctuation
            .replace(Regex("(?<=\\p{L})-(?=\\p{L})"), "")
            .replace(Regex("[,.:;!?।\\-_\"'()]+"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    fun isDefaultJohnnyConfig(wakePhrase: String): Boolean {
        val norm = normalizeText(wakePhrase)
        return norm.isEmpty() || norm in DEFAULT_JOHNNY_PHRASES
    }

    /**
     * Evaluates a local recognition candidate against the configured wake phrase and enabled aliases.
     * Applies strict prefix/exact matching, confidence thresholds, false-positive word rejection,
     * and duplicate-trigger cooldown.
     */
    fun evaluateCandidate(
        rawTranscript: String,
        recognizerConfidence: Float = 0.88f,
        config: WakeWordConfig = WakeWordConfig(),
        lastTriggerAtMs: Long = 0L,
        nowMs: Long = System.currentTimeMillis()
    ): WakeWordMatchResult {
        val clean = normalizeText(rawTranscript)
        if (clean.isEmpty()) {
            return WakeWordMatchResult(matched = false, confidence = 0f, rejectedReason = "empty_transcript")
        }

        if (lastTriggerAtMs > 0L && (nowMs - lastTriggerAtMs) < config.cooldownMs) {
            return WakeWordMatchResult(matched = false, confidence = 0f, rejectedReason = "cooldown_active")
        }

        val configuredNorm = normalizeText(config.wakePhrase).ifBlank { "johnny" }
        val useDefaultJohnny = isDefaultJohnnyConfig(configuredNorm)

        val candidates: List<AliasVariant> = if (useDefaultJohnny) {
            if (config.enabledAliases.isEmpty()) {
                return WakeWordMatchResult(
                    matched = false,
                    confidence = 0f,
                    rejectedReason = "all_aliases_disabled"
                )
            }
            JOHNNY_ALIAS_VARIANTS.filter { it.aliasId in config.enabledAliases }
        } else {
            listOf(AliasVariant(configuredNorm, 1.0f, "custom"))
        }

        val firstToken = clean.substringBefore(" ")
        if (useDefaultJohnny && firstToken in REJECTED_SIMILAR_WORDS) {
            return WakeWordMatchResult(
                matched = false,
                confidence = 0f,
                rejectedReason = "wake_phrase_not_present"
            )
        }

        val safeRecConf = if (recognizerConfidence in 0.01f..1.0f) recognizerConfidence else 0.85f

        var bestVariant = ""
        var bestAliasId = ""
        var bestScore = 0f
        var remainder = ""

        for (candidate in candidates) {
            val vNorm = normalizeText(candidate.phrase)
            if (vNorm.isEmpty()) continue

            // Exact wake phrase match (e.g., "Johnny", "JOHN-NY", "জনি", "Hey Johnny", "হে জনি")
            if (clean == vNorm) {
                val score = min(1f, candidate.weight * (0.5f + 0.5f * safeRecConf))
                if (score > bestScore || (score == bestScore && vNorm.length > bestVariant.length)) {
                    bestScore = score
                    bestVariant = candidate.phrase
                    bestAliasId = candidate.aliasId
                    remainder = ""
                }
                continue
            }

            // Wake phrase at start followed by command (e.g., "Hey Johnny open YouTube", "জনি ইউটিউব খোলো")
            if (clean.startsWith("$vNorm ")) {
                val score = min(1f, candidate.weight * (0.48f + 0.52f * safeRecConf))
                if (score > bestScore || (score == bestScore && vNorm.length > bestVariant.length)) {
                    bestScore = score
                    bestVariant = candidate.phrase
                    bestAliasId = candidate.aliasId
                    remainder = clean.removePrefix(vNorm).trim()
                }
            }
        }

        if (bestVariant.isEmpty()) {
            return WakeWordMatchResult(
                matched = false,
                confidence = 0f,
                rejectedReason = "wake_phrase_not_present"
            )
        }

        if (bestScore < config.confidenceThreshold) {
            return WakeWordMatchResult(
                matched = false,
                confidence = bestScore,
                matchedVariant = bestVariant,
                matchedAliasId = bestAliasId,
                rejectedReason = "below_confidence_threshold"
            )
        }

        return WakeWordMatchResult(
            matched = true,
            confidence = bestScore,
            matchedVariant = bestVariant,
            matchedAliasId = bestAliasId,
            remainingCommand = remainder
        )
    }

    /**
     * Strips the wake phrase prefix so the wake phrase alone is NEVER sent as a user command.
     */
    fun stripWakePhrase(
        rawText: String,
        wakePhrase: String = WakeWordConfig.DEFAULT_WAKE_PHRASE,
        enabledAliases: Set<String> = WakeWordAliasIds.ALL_DEFAULT_SET
    ): String {
        val result = evaluateCandidate(
            rawTranscript = rawText,
            recognizerConfidence = 1.0f,
            config = WakeWordConfig(
                wakePhrase = wakePhrase,
                enabledAliases = enabledAliases,
                confidenceThreshold = 0.5f,
                cooldownMs = 0L
            )
        )
        return if (result.matched) result.remainingCommand else rawText.trim()
    }
}

/**
 * Pure JVM-testable rolling 16-bit PCM pre-roll ring buffer.
 * Keeps the most recent ~2.0 seconds of local microphone audio and supports utterance-aligned
 * slicing (`utteranceSamples + 300ms pre-roll`) so preceding background chatter is trimmed off
 * while the opening syllable of "Zoni" / "জোনি" is always preserved cleanly.
 */
class RollingPcmRingBuffer(
    private val capacitySamples: Int = 32000 // 2.0s at 16kHz
) {
    private val buffer = ShortArray(capacitySamples.coerceAtLeast(1600))
    private var writeIndex = 0
    private var filledSamples = 0

    @Synchronized
    fun clear() {
        writeIndex = 0
        filledSamples = 0
    }

    @Synchronized
    fun write(samples: ShortArray, count: Int = samples.size) {
        val safeCount = count.coerceIn(0, samples.size)
        for (i in 0 until safeCount) {
            buffer[writeIndex] = samples[i]
            writeIndex = (writeIndex + 1) % buffer.size
            if (filledSamples < buffer.size) filledSamples++
        }
    }

    @Synchronized
    fun snapshotSamples(maxSamples: Int = filledSamples): ShortArray {
        val take = maxSamples.coerceIn(0, filledSamples)
        if (take == 0) return ShortArray(0)
        val out = ShortArray(take)
        val start = (writeIndex - take + buffer.size) % buffer.size
        for (i in 0 until take) {
            out[i] = buffer[(start + i) % buffer.size]
        }
        return out
    }

    @Synchronized
    fun snapshotUtteranceSamples(
        utteranceWithTrailingSamples: Int,
        preRollSamples: Int = 4800 // 300ms at 16kHz
    ): ShortArray {
        val desired = (utteranceWithTrailingSamples.coerceAtLeast(0) + preRollSamples.coerceAtLeast(0))
            .coerceAtMost(filledSamples)
        return snapshotSamples(desired)
    }

    @Synchronized
    fun snapshotUtterancePcm16LeBytes(
        utteranceWithTrailingSamples: Int,
        preRollSamples: Int = 4800, // 300ms pre-roll
        trailingSilenceSamples: Int = 2880 // 180ms clean end-of-audio silence
    ): ByteArray {
        val samples = snapshotUtteranceSamples(utteranceWithTrailingSamples, preRollSamples)
        return shortsToPcm16LeBytes(samples, trailingSilenceSamples)
    }

    @Synchronized
    fun snapshotPcm16LeBytes(trailingSilenceSamples: Int = 4000): ByteArray {
        val samples = snapshotSamples()
        return shortsToPcm16LeBytes(samples, trailingSilenceSamples)
    }

    @Synchronized
    fun sizeSamples(): Int = filledSamples

    private fun shortsToPcm16LeBytes(samples: ShortArray, trailingSilenceSamples: Int): ByteArray {
        val totalSamples = samples.size + trailingSilenceSamples.coerceAtLeast(0)
        val bytes = ByteArray(totalSamples * 2)
        for (i in samples.indices) {
            val s = samples[i].toInt()
            bytes[i * 2] = (s and 0xFF).toByte()
            bytes[i * 2 + 1] = ((s shr 8) and 0xFF).toByte()
        }
        return bytes
    }
}

/**
 * Pure JVM-testable Stage-1 On-Device Acoustic Voice Activity & Wake-Length Gate.
 *
 * Inspects 16kHz 16-bit mono PCM frames locally without sending a single byte over the network:
 * - Tracks an adaptive ambient noise floor (handles fan/room noise).
 * - Checks voice-band Zero-Crossing Rate (ZCR) to filter impulsive clicks/knocks.
 * - Tuned for both clear and soft/distant wake calls ("Zoni" / "জোনি", min RMS 0.013f, 150ms–1450ms).
 * - Reports exact `utteranceSpanSamples` so Stage-2 pipes ONLY `[300ms pre-roll + utterance]`
 *   instead of unrelated preceding room speech.
 */
class AcousticWakeGate(
    private val config: WakeWordConfig = WakeWordConfig(),
    private val sampleRateHz: Int = 16000
) {
    private var noiseFloorRms: Float = 0.008f
    private var inSpeech: Boolean = false
    private var speechDurationMs: Long = 0L
    private var silenceDurationMs: Long = 0L
    private var totalSpanSamples: Int = 0
    private var peakRms: Float = 0f
    private var voicedFrames: Int = 0
    private var earlyOnsetFired: Boolean = false

    data class FrameAnalysis(
        val rms: Float,
        val zcr: Float,
        val isVoiceFrame: Boolean,
        val candidateReady: Boolean,
        val utteranceDurationMs: Long,
        val earlyOnsetDetected: Boolean = false,
        val utteranceSpanSamples: Int = 0
    )

    fun reset() {
        inSpeech = false
        speechDurationMs = 0L
        silenceDurationMs = 0L
        totalSpanSamples = 0
        peakRms = 0f
        voicedFrames = 0
        earlyOnsetFired = false
    }

    fun processPcm16Frame(samples: ShortArray, count: Int = samples.size): FrameAnalysis {
        if (count <= 0) {
            return FrameAnalysis(0f, 0f, false, false, 0L, false, 0)
        }
        val frameMs = max(1L, (count * 1000L) / sampleRateHz)

        var sumSq = 0.0
        var zeroCrossings = 0
        var prev = samples[0].toInt()
        for (i in 0 until count) {
            val s = samples[i].toInt()
            val norm = s / 32768.0
            sumSq += norm * norm
            if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) {
                zeroCrossings++
            }
            prev = s
        }
        val rms = sqrt(sumSq / count).toFloat()
        val zcr = zeroCrossings.toFloat() / count.toFloat()

        // Human vowel/consonant ZCR at 16kHz typically falls within 0.010..0.42
        val speechLikeZcr = zcr in 0.010f..0.42f
        val dynamicThreshold = max(config.minRmsThreshold, noiseFloorRms * config.energyMultiplier)
        val isVoice = rms >= dynamicThreshold && speechLikeZcr

        if (!isVoice) {
            // Smoothly adapt ambient noise floor during non-speech (clamped so soft wake words still pass)
            noiseFloorRms = (noiseFloorRms * 0.94f) + (rms * 0.06f)
            noiseFloorRms = noiseFloorRms.coerceIn(0.003f, 0.08f)
        }

        var candidateReady = false
        var completedDuration = 0L
        var completedSpanSamples = 0
        var earlyOnset = false

        if (isVoice) {
            if (!inSpeech) {
                inSpeech = true
                speechDurationMs = 0L
                silenceDurationMs = 0L
                totalSpanSamples = 0
                peakRms = rms
                voicedFrames = 0
                earlyOnsetFired = false
            }
            speechDurationMs += frameMs
            silenceDurationMs = 0L
            totalSpanSamples += count
            peakRms = max(peakRms, rms)
            voicedFrames++

            if (!earlyOnsetFired && speechDurationMs >= 80L && voicedFrames >= 2 && peakRms >= dynamicThreshold * 1.10f) {
                earlyOnsetFired = true
                earlyOnset = true
            }
        } else if (inSpeech) {
            silenceDurationMs += frameMs
            totalSpanSamples += count
            if (silenceDurationMs >= config.trailingSilenceMs) {
                val dur = speechDurationMs
                val validDuration = dur in config.minUtteranceMs..config.maxUtteranceMs
                val strongEnough = peakRms >= dynamicThreshold * 1.08f && voicedFrames >= 3
                if (validDuration && strongEnough) {
                    candidateReady = true
                    completedDuration = dur
                    completedSpanSamples = totalSpanSamples
                }
                reset()
            } else if (speechDurationMs > config.maxUtteranceMs) {
                // Continuous monologue — ignore until silence resets
                reset()
            }
        }

        return FrameAnalysis(
            rms = rms,
            zcr = zcr,
            isVoiceFrame = isVoice,
            candidateReady = candidateReady,
            utteranceDurationMs = completedDuration,
            earlyOnsetDetected = earlyOnset,
            utteranceSpanSamples = completedSpanSamples
        )
    }
}

/**
 * Pluggable backend interface so an external neural keyword model (.tflite/.ppn) can be attached
 * cleanly without altering ZoniForegroundService or UI callers.
 */
interface WakeWordDetectorBackend {
    val engineName: String
    fun start(config: WakeWordConfig, onDetected: (WakeWordDetectionEvent) -> Unit, onError: (String) -> Unit): Boolean
    fun pauseForConversation()
    fun resumeAfterConversation()
    fun stop()
}

/**
 * Pure JVM-testable guard for preventing duplicate wake-word activations and computing bounded
 * exponential recovery backoff after microphone preemption or AudioRecord errors.
 */
object WakeWordLifecycleGuard {
    private val ACTIVE_CONVERSATION_STATES = setOf(
        VoiceLifecycleState.WAKE_WORD_DETECTED,
        VoiceLifecycleState.ACTIVATING,
        VoiceLifecycleState.CONNECTING,
        VoiceLifecycleState.CONNECTED,
        VoiceLifecycleState.LISTENING,
        VoiceLifecycleState.PROCESSING,
        VoiceLifecycleState.SPEAKING
    )

    fun isConversationOrActivationInProgress(state: VoiceLifecycleState): Boolean =
        state in ACTIVE_CONVERSATION_STATES

    fun shouldAcceptWakeTrigger(
        currentState: VoiceLifecycleState,
        lastAcceptedAtMs: Long,
        nowMs: Long = System.currentTimeMillis(),
        cooldownMs: Long = 2800L
    ): Boolean {
        if (isConversationOrActivationInProgress(currentState)) return false
        if (lastAcceptedAtMs > 0L && (nowMs - lastAcceptedAtMs) < cooldownMs) return false
        return true
    }

    fun computeMicRecoveryBackoffMs(consecutiveFailures: Int): Long {
        val step = consecutiveFailures.coerceIn(1, 5)
        return when (step) {
            1 -> 600L
            2 -> 1200L
            3 -> 2500L
            4 -> 4500L
            else -> 6000L
        }
    }

    fun isTelecomAudioModeBusy(audioMode: Int): Boolean {
        return audioMode == AudioManager.MODE_IN_CALL ||
            audioMode == AudioManager.MODE_IN_COMMUNICATION ||
            audioMode == AudioManager.MODE_RINGTONE
    }
}

/**
 * Production Two-Stage ZONI Wake-Word Engine:
 *
 * Stage 1 (Always-on Local Acoustic Gate):
 *   Reads 16kHz 16-bit mono PCM locally via `AudioRecord` (zero remote network upload).
 *   Filters ambient silence, steady noise, clicks, and long continuous monologues while
 *   catching soft/distant "Zoni" / "জোনি" calls into an utterance-aligned rolling pre-roll buffer.
 *
 * Stage 2 (Persistent Low-Latency Wake-Phrase Verification):
 *   Reuses a single persistent `SpeechRecognizer` instance (eliminating 200–500ms create/destroy IPC
 *   overhead on every trigger). Prefers Android on-device recognition (`createOnDeviceSpeechRecognizer`
 *   + `EXTRA_PREFER_OFFLINE = true`) and honestly reports `recognitionMode` (`on_device_offline` vs
 *   `system_speech_service_online_fallback`) if the device lacks an installed offline language pack.
 *   On Android 13+, pipes ONLY `[300ms pre-roll + exact wake utterance]` via `EXTRA_AUDIO_SOURCE`.
 *   Optionally checks enrolled local speaker voiceprint with guaranteed safe fallback on uncertain scores.
 */
class ZoniWakeWordEngine(
    private val context: Context,
    private val speakerProfileProvider: (() -> Pair<SpeakerVoiceprint?, SpeakerVerificationConfig>)? = null
) : WakeWordDetectorBackend {

    override val engineName: String = "on_device_two_stage_acoustic_gate"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var config: WakeWordConfig = WakeWordConfig()

    val activeConfig: WakeWordConfig
        get() = config

    val isDetectorActive: Boolean
        get() = isRunning && !isPausedForConversation

    @Volatile
    private var isRunning: Boolean = false

    @Volatile
    private var isPausedForConversation: Boolean = false

    @Volatile
    private var isVerifyingPhrase: Boolean = false

    @Volatile
    private var lastTriggerAtMs: Long = 0L

    @Volatile
    private var offlineLanguagePackUnavailable: Boolean = false

    @Volatile
    private var audioSourcePipeUnsupported: Boolean = false

    @Volatile
    var currentRecognitionMode: String = MODE_ON_DEVICE_OFFLINE
        private set

    @Volatile
    var wakeMicrophoneStatus: String = "STOPPED"
        private set

    @Volatile
    var acousticDetectionStatus: String = "STOPPED"
        private set

    @Volatile
    var speechRecognitionStatus: String = "STANDBY"
        private set

    @Volatile
    var lastRecognizedTranscript: String = ""
        private set

    @Volatile
    var wakeWordMatchStatus: String = "WAITING"
        private set

    private var captureJob: Job? = null
    private var audioRecord: AudioRecord? = null
    private var speechRecognizer: SpeechRecognizer? = null
    private var speechRecognizerIsOnDevice: Boolean = false
    private var activeAudioPipeRead: ParcelFileDescriptor? = null
    private val preRollBuffer = RollingPcmRingBuffer(capacitySamples = PRE_ROLL_SAMPLES)
    private var onDetectedCallback: ((WakeWordDetectionEvent) -> Unit)? = null
    private var onErrorCallback: ((String) -> Unit)? = null
    private var onStateChangedCallback: ((listening: Boolean, recovering: Boolean, detail: String) -> Unit)? = null
    private var onDiagnosticStageCallback: ((stage: WakeDiagnosticStage, detail: String) -> Unit)? = null
    private var onTelemetryChangedCallback: (() -> Unit)? = null

    private val _isListening = MutableStateFlow(false)
    val isListening: StateFlow<Boolean> = _isListening.asStateFlow()

    fun setStateChangeListener(
        listener: ((listening: Boolean, recovering: Boolean, detail: String) -> Unit)?
    ) {
        onStateChangedCallback = listener
    }

    fun setDiagnosticStageListener(
        listener: ((stage: WakeDiagnosticStage, detail: String) -> Unit)?
    ) {
        onDiagnosticStageCallback = listener
    }

    fun setTelemetryListener(listener: (() -> Unit)?) {
        onTelemetryChangedCallback = listener
    }

    private fun notifyTelemetryChanged() {
        onTelemetryChangedCallback?.invoke()
    }

    private fun emitDiagnostic(stage: WakeDiagnosticStage, detail: String = "", isError: Boolean = false) {
        WakeDiagnosticLogger.log(stage, detail, isError)
        onDiagnosticStageCallback?.invoke(stage, detail)
    }

    override fun start(
        config: WakeWordConfig,
        onDetected: (WakeWordDetectionEvent) -> Unit,
        onError: (String) -> Unit
    ): Boolean {
        val hasMic = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasMic) {
            val err = "Microphone permission (RECORD_AUDIO) is required for wake-word listening."
            wakeMicrophoneStatus = "ERROR"
            acousticDetectionStatus = "BLOCKED"
            notifyTelemetryChanged()
            emitDiagnostic(WakeDiagnosticStage.ERROR, "reason=record_audio_permission_missing", isError = true)
            onError(err)
            return false
        }

        stop()
        this.config = config
        this.onDetectedCallback = onDetected
        this.onErrorCallback = onError
        this.isRunning = true
        this.isPausedForConversation = false
        this.isVerifyingPhrase = false
        this.offlineLanguagePackUnavailable = false
        this.wakeWordMatchStatus = "WAITING"

        // Warm up the reusable SpeechRecognizer on main thread so first wake trigger has minimal latency
        mainHandler.post {
            if (isRunning && !isPausedForConversation) {
                val sr = getOrCreatePersistentRecognizer(forceSystemFallback = false)
                speechRecognitionStatus = if (sr != null) "READY" else "ERROR"
                notifyTelemetryChanged()
            }
        }

        return startAcousticGateLoop()
    }

    override fun pauseForConversation() {
        isPausedForConversation = true
        _isListening.value = false
        wakeMicrophoneStatus = "PAUSED"
        acousticDetectionStatus = "PAUSED"
        recoveryJob?.cancel()
        recoveryJob = null
        stopAcousticRecorderOnly()
        destroyVerifierOnMain()
        notifyTelemetryChanged()
    }

    override fun resumeAfterConversation() {
        if (!isRunning) return
        isPausedForConversation = false
        isVerifyingPhrase = false
        consecutiveRecoveryAttempts = 0
        wakeWordMatchStatus = "WAITING"
        startAcousticGateLoop()
    }

    override fun stop() {
        isRunning = false
        isPausedForConversation = false
        isVerifyingPhrase = false
        _isListening.value = false
        wakeMicrophoneStatus = "STOPPED"
        acousticDetectionStatus = "STOPPED"
        speechRecognitionStatus = "STANDBY"
        recoveryJob?.cancel()
        recoveryJob = null
        stopAcousticRecorderOnly()
        destroyVerifierOnMain()
        onDetectedCallback = null
        onErrorCallback = null
    }

    private val audioManager: AudioManager? by lazy {
        context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    }

    @Volatile
    private var consecutiveRecoveryAttempts: Int = 0

    private var recoveryJob: Job? = null

    private fun isPhoneCallActive(): Boolean {
        val mode = try {
            audioManager?.mode ?: AudioManager.MODE_NORMAL
        } catch (_: Exception) {
            AudioManager.MODE_NORMAL
        }
        return WakeWordLifecycleGuard.isTelecomAudioModeBusy(mode)
    }

    private fun scheduleMicRecovery(reason: String): Boolean {
        if (!isRunning || isPausedForConversation || isVerifyingPhrase) return false
        recoveryJob?.cancel()
        val attempt = (++consecutiveRecoveryAttempts).coerceAtMost(MAX_MIC_RECOVERY_ATTEMPTS + 1)
        if (attempt > MAX_MIC_RECOVERY_ATTEMPTS) {
            wakeMicrophoneStatus = "ERROR"
            acousticDetectionStatus = "BLOCKED"
            notifyTelemetryChanged()
            emitDiagnostic(
                WakeDiagnosticStage.ERROR,
                "reason=mic_recovery_exhausted attempts=$MAX_MIC_RECOVERY_ATTEMPTS",
                isError = true
            )
            Log.w(TAG, "Wake-word mic recovery exhausted after $MAX_MIC_RECOVERY_ATTEMPTS attempts: $reason")
            _isListening.value = false
            onStateChangedCallback?.invoke(false, false, reason)
            onErrorCallback?.invoke(reason)
            return false
        }
        val backoffMs = WakeWordLifecycleGuard.computeMicRecoveryBackoffMs(attempt)
        wakeMicrophoneStatus = "ERROR"
        acousticDetectionStatus = "BLOCKED"
        notifyTelemetryChanged()
        emitDiagnostic(
            WakeDiagnosticStage.RECONNECTING,
            "attempt=$attempt backoffMs=$backoffMs"
        )
        Log.i(TAG, "Scheduling wake-word mic recovery #$attempt in ${backoffMs}ms ($reason)")
        _isListening.value = false
        onStateChangedCallback?.invoke(false, true, reason)
        recoveryJob = scope.launch {
            delay(backoffMs)
            if (isRunning && !isPausedForConversation && !isVerifyingPhrase) {
                startAcousticGateLoop()
            }
        }
        return true
    }

    @SuppressLint("MissingPermission")
    private fun createBestAudioRecord(bufferBytes: Int): Triple<AudioRecord?, Int, String> {
        val sources = intArrayOf(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            MediaRecorder.AudioSource.MIC,
            MediaRecorder.AudioSource.DEFAULT
        )
        var lastReason = "Microphone hardware is busy or preempted by another app."
        for (source in sources) {
            val candidate = try {
                AudioRecord(
                    source,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferBytes
                )
            } catch (e: Exception) {
                lastReason = "AudioRecord source=$source failed: ${e.message ?: e.javaClass.simpleName}"
                Log.w(TAG, lastReason)
                null
            }
            if (candidate != null) {
                if (candidate.state == AudioRecord.STATE_INITIALIZED) {
                    if (source != MediaRecorder.AudioSource.VOICE_RECOGNITION) {
                        Log.i(TAG, "Wake-word AudioRecord initialized via fallback AudioSource=$source")
                    }
                    return Triple(candidate, source, "")
                }
                lastReason = "AudioRecord source=$source not initialized (hardware busy or restricted)."
                try {
                    candidate.release()
                } catch (_: Exception) {
                }
            }
        }
        return Triple(null, -1, lastReason)
    }

    @SuppressLint("MissingPermission")
    private fun startAcousticGateLoop(): Boolean {
        if (!isRunning || isPausedForConversation) return false
        isVerifyingPhrase = false
        recoveryJob?.cancel()
        recoveryJob = null
        stopAcousticRecorderOnly()

        if (isPhoneCallActive()) {
            _isListening.value = false
            wakeMicrophoneStatus = "PAUSED"
            acousticDetectionStatus = "BLOCKED"
            notifyTelemetryChanged()
            emitDiagnostic(WakeDiagnosticStage.RECONNECTING, "reason=phone_call_active")
            onStateChangedCallback?.invoke(false, true, "Paused during active phone call — will resume automatically.")
            recoveryJob = scope.launch {
                while (isActive && isRunning && !isPausedForConversation && isPhoneCallActive()) {
                    delay(1500L)
                }
                if (isRunning && !isPausedForConversation && !isVerifyingPhrase) {
                    consecutiveRecoveryAttempts = 0
                    startAcousticGateLoop()
                }
            }
            return true
        }

        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuf <= 0) {
            val err = "AudioRecord buffer initialization failed on this device (minBuf=$minBuf)."
            wakeMicrophoneStatus = "ERROR"
            acousticDetectionStatus = "BLOCKED"
            notifyTelemetryChanged()
            emitDiagnostic(WakeDiagnosticStage.ERROR, "reason=audio_record_min_buffer_invalid minBuf=$minBuf", isError = true)
            onStateChangedCallback?.invoke(false, false, err)
            onErrorCallback?.invoke(err)
            return false
        }

        val bufferBytes = max(minBuf * 2, FRAME_SAMPLES * 4)
        val (recorder, selectedSource, initError) = createBestAudioRecord(bufferBytes)
        if (recorder == null) {
            return scheduleMicRecovery(initError.ifBlank { "Microphone hardware is busy or preempted by another app." })
        }

        audioRecord = recorder
        return try {
            recorder.startRecording()
            consecutiveRecoveryAttempts = 0
            _isListening.value = true
            wakeMicrophoneStatus = "READY"
            acousticDetectionStatus = "ACTIVE"
            notifyTelemetryChanged()
            emitDiagnostic(
                WakeDiagnosticStage.MICROPHONE_READY,
                "source=$selectedSource sampleRate=$SAMPLE_RATE phrase=${config.wakePhrase} aliases=${config.enabledAliases.size}"
            )
            emitDiagnostic(
                WakeDiagnosticStage.ACOUSTIC_LISTENING,
                "phrase=${config.wakePhrase} aliases=${config.enabledAliases.sorted().joinToString(",")}"
            )
            onStateChangedCallback?.invoke(true, false, "")
            preRollBuffer.clear()
            val gate = AcousticWakeGate(config = config, sampleRateHz = SAMPLE_RATE)
            val supportsAudioSourcePipe = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                !audioSourcePipeUnsupported

            captureJob = scope.launch {
                val frame = ShortArray(FRAME_SAMPLES)
                var consecutiveReadErrors = 0
                var frameCounter = 0
                while (isActive && isRunning && !isPausedForConversation && !isVerifyingPhrase) {
                    if ((++frameCounter % 15) == 0 && isPhoneCallActive()) {
                        Log.i(TAG, "Phone/VoIP call detected; yielding wake-word microphone cleanly.")
                        _isListening.value = false
                        stopAcousticRecorderOnly()
                        startAcousticGateLoop()
                        break
                    }

                    val read = try {
                        recorder.read(frame, 0, frame.size)
                    } catch (_: Exception) {
                        AudioRecord.ERROR_INVALID_OPERATION
                    }
                    if (read <= 0) {
                        consecutiveReadErrors++
                        val isDead = read == AudioRecord.ERROR_DEAD_OBJECT ||
                            consecutiveReadErrors >= MAX_CONSECUTIVE_READ_ERRORS
                        if (isDead) {
                            Log.w(TAG, "AudioRecord interrupted (read=$read, errors=$consecutiveReadErrors); recovering.")
                            _isListening.value = false
                            stopAcousticRecorderOnly()
                            scheduleMicRecovery("Microphone stream interrupted; attempting automatic recovery.")
                            break
                        }
                        delay(80L)
                        continue
                    }
                    consecutiveReadErrors = 0
                    preRollBuffer.write(frame, read)
                    val analysis = gate.processPcm16Frame(frame, read)

                    // Android 13+ (when pipe supported): wait for full wake-sized burst, then slice ONLY [300ms pre-roll + utterance]
                    // Android 8–12 (or OEM pipe fallback): hand off quickly on early onset (~80ms) to pre-warmed SpeechRecognizer
                    val shouldVerify = if (supportsAudioSourcePipe) {
                        analysis.candidateReady
                    } else {
                        analysis.earlyOnsetDetected
                    }

                    if (shouldVerify) {
                        val now = System.currentTimeMillis()
                        if (now - lastTriggerAtMs >= config.cooldownMs) {
                            val preRollSamples = ((config.preRollMs * SAMPLE_RATE) / 1000L).toInt()
                            val capturedSamples = if (supportsAudioSourcePipe && analysis.utteranceSpanSamples > 0) {
                                preRollBuffer.snapshotUtteranceSamples(
                                    utteranceWithTrailingSamples = analysis.utteranceSpanSamples,
                                    preRollSamples = preRollSamples
                                )
                            } else {
                                preRollBuffer.snapshotSamples()
                            }

                            // Optional opt-in local speaker verification (guaranteed safe fallback on uncertain scores)
                            var speakerScore = -1f
                            val profilePair = speakerProfileProvider?.invoke()
                            if (profilePair != null) {
                                val (profile, spkCfg) = profilePair
                                if (spkCfg.enabled && profile != null && capturedSamples.isNotEmpty()) {
                                    val spkRes = SpeakerVerificationEngine.verifyUtterance(
                                        samples = capturedSamples,
                                        profile = profile,
                                        config = spkCfg
                                    )
                                    speakerScore = spkRes.similarityScore
                                    if (!spkRes.shouldAllowCommand) {
                                        emitDiagnostic(
                                            WakeDiagnosticStage.WAKE_WORD_REJECTED,
                                            "reason=speaker_verification_strict_reject"
                                        )
                                        continue
                                    }
                                }
                            }

                            emitDiagnostic(
                                WakeDiagnosticStage.ACOUSTIC_CANDIDATE,
                                "pipe=$supportsAudioSourcePipe spanSamples=${analysis.utteranceSpanSamples}"
                            )

                            isVerifyingPhrase = true
                            val capturedPcmBytes = if (supportsAudioSourcePipe) {
                                preRollBuffer.snapshotUtterancePcm16LeBytes(
                                    utteranceWithTrailingSamples = analysis.utteranceSpanSamples.coerceAtLeast(FRAME_SAMPLES * 6),
                                    preRollSamples = preRollSamples,
                                    trailingSilenceSamples = 2880
                                )
                            } else {
                                null
                            }
                            stopAcousticRecorderOnly()
                            val localeOrder = buildVerificationLocaleOrder(config)
                            triggerBoundedVerification(
                                preRollPcmBytes = capturedPcmBytes,
                                speakerSimilarity = speakerScore,
                                allowOnlineFallback = offlineLanguagePackUnavailable,
                                localeOrder = localeOrder,
                                localeIndex = 0
                            )
                            break
                        }
                    }
                }
            }
            true
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start AudioRecord recording", e)
            stopAcousticRecorderOnly()
            scheduleMicRecovery("Microphone capture interrupted: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    private fun buildVerificationLocaleOrder(cfg: WakeWordConfig): List<String> {
        val hasBengaliChar = cfg.wakePhrase.any { it in '\u0980'..'\u09FF' }
        val isJohnnyDefault = WakeWordMatcher.isDefaultJohnnyConfig(cfg.wakePhrase)
        if (!isJohnnyDefault) {
            return if (hasBengaliChar) listOf("bn-BD", "en-US") else listOf("en-US", "bn-BD")
        }
        val enEnabled = WakeWordAliasIds.JOHNNY_EN in cfg.enabledAliases ||
            WakeWordAliasIds.HEY_JOHNNY_EN in cfg.enabledAliases
        val bnEnabled = WakeWordAliasIds.JOHNNY_BN in cfg.enabledAliases ||
            WakeWordAliasIds.HEY_JOHNNY_BN in cfg.enabledAliases
        return when {
            enEnabled && bnEnabled -> if (hasBengaliChar) listOf("bn-BD", "en-US") else listOf("en-US", "bn-BD")
            enEnabled -> listOf("en-US")
            bnEnabled -> listOf("bn-BD")
            else -> if (hasBengaliChar) listOf("bn-BD", "en-US") else listOf("en-US", "bn-BD")
        }
    }

    private fun stopAcousticRecorderOnly() {
        captureJob?.cancel()
        captureJob = null
        val rec = audioRecord
        audioRecord = null
        if (rec != null) {
            try { rec.stop() } catch (_: Exception) {}
            try { rec.release() } catch (_: Exception) {}
        }
    }

    private fun triggerBoundedVerification(
        preRollPcmBytes: ByteArray? = null,
        speakerSimilarity: Float = -1f,
        allowOnlineFallback: Boolean = false,
        localeOrder: List<String> = buildVerificationLocaleOrder(config),
        localeIndex: Int = 0
    ) {
        val activeLocale = localeOrder.getOrElse(localeIndex) { "en-US" }
        val verifyStartNs = System.nanoTime()
        mainHandler.post {
            if (!isRunning || isPausedForConversation) {
                isVerifyingPhrase = false
                return@post
            }

            val recognizer = getOrCreatePersistentRecognizer(forceSystemFallback = allowOnlineFallback)
            if (recognizer == null) {
                isVerifyingPhrase = false
                speechRecognitionStatus = "ERROR"
                notifyTelemetryChanged()
                emitDiagnostic(WakeDiagnosticStage.ERROR, "reason=speech_recognizer_unavailable", isError = true)
                onErrorCallback?.invoke("SpeechRecognizer is unavailable on this Android device.")
                scope.launch {
                    delay(1200L)
                    if (isRunning && !isPausedForConversation) startAcousticGateLoop()
                }
                return@post
            }
            speechRecognitionStatus = "READY"
            notifyTelemetryChanged()

            val useOfflinePreference = speechRecognizerIsOnDevice && !allowOnlineFallback
            currentRecognitionMode = if (useOfflinePreference) {
                MODE_ON_DEVICE_OFFLINE
            } else {
                MODE_SYSTEM_ONLINE_FALLBACK
            }

            val useAudioPipe = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                !audioSourcePipeUnsupported &&
                preRollPcmBytes != null &&
                preRollPcmBytes.isNotEmpty()

            emitDiagnostic(
                WakeDiagnosticStage.SPEECH_RECOGNITION,
                "locale=$activeLocale mode=$currentRecognitionMode pipe=$useAudioPipe pass=${localeIndex + 1}/${localeOrder.size}"
            )

            val timeoutMs = if (useAudioPipe) VERIFY_PIPE_WINDOW_MS else VERIFY_LIVE_WINDOW_MS
            val timeoutRunnable = Runnable {
                if (isVerifyingPhrase) {
                    cancelVerifierSessionOnly()
                    if (preRollPcmBytes != null &&
                        !audioSourcePipeUnsupported &&
                        localeIndex + 1 < localeOrder.size &&
                        isRunning &&
                        !isPausedForConversation
                    ) {
                        triggerBoundedVerification(
                            preRollPcmBytes = preRollPcmBytes,
                            speakerSimilarity = speakerSimilarity,
                            allowOnlineFallback = allowOnlineFallback,
                            localeOrder = localeOrder,
                            localeIndex = localeIndex + 1
                        )
                        return@Runnable
                    }
                    emitDiagnostic(WakeDiagnosticStage.WAKE_WORD_REJECTED, "reason=verification_timeout locale=$activeLocale")
                    isVerifyingPhrase = false
                    if (isRunning && !isPausedForConversation) {
                        startAcousticGateLoop()
                    }
                }
            }
            mainHandler.postDelayed(timeoutRunnable, timeoutMs)

            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) = Unit
                override fun onBeginningOfSpeech() = Unit
                override fun onRmsChanged(rmsdB: Float) = Unit
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() = Unit

                override fun onResults(results: Bundle?) {
                    mainHandler.removeCallbacks(timeoutRunnable)
                    val elapsedMs = ((System.nanoTime() - verifyStartNs).coerceAtLeast(0L)) / 1_000_000.0
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                    val scores = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                    emitDiagnostic(
                        WakeDiagnosticStage.TRANSCRIPT_RECEIVED,
                        "candidateCount=${matches.size} locale=$activeLocale elapsedMs=${elapsedMs.toInt()}"
                    )
                    handleVerificationCandidates(
                        matches = matches,
                        scores = scores,
                        elapsedMs = elapsedMs,
                        speakerSimilarity = speakerSimilarity,
                        preRollPcmBytes = preRollPcmBytes,
                        allowOnlineFallback = allowOnlineFallback,
                        localeOrder = localeOrder,
                        localeIndex = localeIndex
                    )
                }

                override fun onPartialResults(partialResults: Bundle?) {
                    val partials = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                    val firstPartial = partials.firstOrNull()?.trim().orEmpty()
                    if (firstPartial.isNotEmpty()) {
                        lastRecognizedTranscript = firstPartial
                        speechRecognitionStatus = "READY"
                    }
                    for (candidate in partials) {
                        val res = WakeWordMatcher.evaluateCandidate(
                            rawTranscript = candidate,
                            recognizerConfidence = 0.85f,
                            config = config,
                            lastTriggerAtMs = lastTriggerAtMs
                        )
                        if (res.matched) {
                            mainHandler.removeCallbacks(timeoutRunnable)
                            lastRecognizedTranscript = candidate.trim()
                            wakeWordMatchStatus = "MATCHED"
                            notifyTelemetryChanged()
                            val elapsedMs = ((System.nanoTime() - verifyStartNs).coerceAtLeast(0L)) / 1_000_000.0
                            handleMatchedWakeWord(res, elapsedMs, speakerSimilarity)
                            return
                        }
                    }
                }

                override fun onError(error: Int) {
                    mainHandler.removeCallbacks(timeoutRunnable)
                    // Detect OEM devices where EXTRA_AUDIO_SOURCE pipe fails with ERROR_AUDIO / ERROR_CLIENT
                    if (useAudioPipe &&
                        (error == SpeechRecognizer.ERROR_AUDIO || error == SpeechRecognizer.ERROR_CLIENT)
                    ) {
                        audioSourcePipeUnsupported = true
                        emitDiagnostic(
                            WakeDiagnosticStage.RECONNECTING,
                            "reason=audio_source_pipe_fallback code=$error"
                        )
                        destroyVerifierOnMain()
                        isVerifyingPhrase = false
                        if (isRunning && !isPausedForConversation) {
                            scope.launch {
                                delay(120L)
                                if (isRunning && !isPausedForConversation) startAcousticGateLoop()
                            }
                        }
                        return
                    }

                    // If offline language pack is missing (API 31+ ERROR_LANGUAGE_NOT_SUPPORTED=12 or UNAVAILABLE=13),
                    // honestly switch to system SpeechRecognizer fallback once instead of silently failing forever.
                    val isOfflinePackMissing = error == 12 || error == 13 || error == SpeechRecognizer.ERROR_SERVER
                    if (useOfflinePreference && isOfflinePackMissing && !offlineLanguagePackUnavailable) {
                        Log.w(TAG, "Offline speech pack unavailable (code=$error, locale=$activeLocale); switching to system SpeechRecognizer fallback.")
                        emitDiagnostic(
                            WakeDiagnosticStage.RECONNECTING,
                            "reason=offline_pack_unavailable code=$error locale=$activeLocale"
                        )
                        offlineLanguagePackUnavailable = true
                        destroyVerifierOnMain()
                        if (preRollPcmBytes != null && !audioSourcePipeUnsupported && isRunning && !isPausedForConversation) {
                            triggerBoundedVerification(
                                preRollPcmBytes = preRollPcmBytes,
                                speakerSimilarity = speakerSimilarity,
                                allowOnlineFallback = true,
                                localeOrder = localeOrder,
                                localeIndex = localeIndex
                            )
                            return
                        }
                    }

                    // Bilingual alternate-locale pass on the same captured PCM buffer when primary locale had NO_MATCH
                    if ((error == SpeechRecognizer.ERROR_NO_MATCH || error == 12 || error == 13) &&
                        preRollPcmBytes != null &&
                        !audioSourcePipeUnsupported &&
                        localeIndex + 1 < localeOrder.size &&
                        isRunning &&
                        !isPausedForConversation
                    ) {
                        cancelVerifierSessionOnly()
                        triggerBoundedVerification(
                            preRollPcmBytes = preRollPcmBytes,
                            speakerSimilarity = speakerSimilarity,
                            allowOnlineFallback = allowOnlineFallback,
                            localeOrder = localeOrder,
                            localeIndex = localeIndex + 1
                        )
                        return
                    }

                    val fatalRecognizerError = error == SpeechRecognizer.ERROR_CLIENT ||
                        error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY ||
                        error == SpeechRecognizer.ERROR_AUDIO
                    if (fatalRecognizerError) {
                        speechRecognitionStatus = "ERROR"
                        destroyVerifierOnMain()
                    } else {
                        cancelVerifierSessionOnly()
                    }
                    wakeWordMatchStatus = "NOT_MATCHED"
                    notifyTelemetryChanged()
                    emitDiagnostic(
                        WakeDiagnosticStage.WAKE_WORD_REJECTED,
                        "reason=recognizer_error_$error locale=$activeLocale"
                    )
                    isVerifyingPhrase = false
                    if (isRunning && !isPausedForConversation) {
                        scope.launch {
                            delay(180L)
                            if (isRunning && !isPausedForConversation) startAcousticGateLoop()
                        }
                    }
                }

                override fun onEvent(eventType: Int, params: Bundle?) = Unit
            })

            var writePipeEnd: ParcelFileDescriptor? = null
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, useOfflinePreference)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, activeLocale)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, activeLocale)
                putExtra(RecognizerIntent.EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE, false)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 500L)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 420L)

                if (useAudioPipe && preRollPcmBytes != null) {
                    try {
                        val pipe = ParcelFileDescriptor.createPipe()
                        activeAudioPipeRead = pipe[0]
                        writePipeEnd = pipe[1]
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, SAMPLE_RATE)
                    } catch (pipeErr: Exception) {
                        Log.w(TAG, "EXTRA_AUDIO_SOURCE pipe unavailable, falling back to live mic verify: ${pipeErr.message}")
                        audioSourcePipeUnsupported = true
                        closeActiveAudioPipe()
                    }
                }
            }

            try {
                recognizer.startListening(intent)
                val pipeWriter = writePipeEnd
                if (pipeWriter != null && preRollPcmBytes != null) {
                    scope.launch {
                        try {
                            ParcelFileDescriptor.AutoCloseOutputStream(pipeWriter).use { out ->
                                out.write(preRollPcmBytes)
                                out.flush()
                            }
                        } catch (_: Exception) {
                            try { pipeWriter.close() } catch (_: Exception) {}
                        }
                    }
                }
            } catch (e: Exception) {
                try { writePipeEnd?.close() } catch (_: Exception) {}
                mainHandler.removeCallbacks(timeoutRunnable)
                Log.w(TAG, "Verifier startListening failed: ${e.message}")
                speechRecognitionStatus = "ERROR"
                notifyTelemetryChanged()
                emitDiagnostic(WakeDiagnosticStage.ERROR, "reason=verifier_start_failed", isError = true)
                destroyVerifierOnMain()
                isVerifyingPhrase = false
                if (isRunning && !isPausedForConversation) {
                    scope.launch {
                        delay(300L)
                        if (isRunning && !isPausedForConversation) startAcousticGateLoop()
                    }
                }
            }
        }
    }

    private fun handleVerificationCandidates(
        matches: List<String>,
        scores: FloatArray?,
        elapsedMs: Double,
        speakerSimilarity: Float,
        preRollPcmBytes: ByteArray?,
        allowOnlineFallback: Boolean,
        localeOrder: List<String>,
        localeIndex: Int
    ) {
        var matchedResult: WakeWordMatchResult? = null
        var firstRejectReason = "no_match"
        matches.forEachIndexed { idx, transcript ->
            val conf = scores?.getOrNull(idx)?.takeIf { it > 0f } ?: 0.85f
            val eval = WakeWordMatcher.evaluateCandidate(
                rawTranscript = transcript,
                recognizerConfidence = conf,
                config = config,
                lastTriggerAtMs = lastTriggerAtMs
            )
            if (eval.matched && (matchedResult == null || eval.confidence > matchedResult!!.confidence)) {
                matchedResult = eval
            } else if (!eval.matched && firstRejectReason == "no_match" && eval.rejectedReason.isNotBlank()) {
                firstRejectReason = eval.rejectedReason
            }
        }

        val topTranscript = matches.firstOrNull()?.trim().orEmpty()
        if (topTranscript.isNotEmpty()) {
            lastRecognizedTranscript = topTranscript
            speechRecognitionStatus = "READY"
        }

        val winner = matchedResult
        if (winner != null) {
            wakeWordMatchStatus = "MATCHED"
            notifyTelemetryChanged()
            handleMatchedWakeWord(winner, elapsedMs, speakerSimilarity)
        } else {
            cancelVerifierSessionOnly()
            // Retry alternate language (e.g. bn-BD after en-US) once on the same captured PCM buffer
            if (preRollPcmBytes != null &&
                !audioSourcePipeUnsupported &&
                localeIndex + 1 < localeOrder.size &&
                isRunning &&
                !isPausedForConversation
            ) {
                triggerBoundedVerification(
                    preRollPcmBytes = preRollPcmBytes,
                    speakerSimilarity = speakerSimilarity,
                    allowOnlineFallback = allowOnlineFallback,
                    localeOrder = localeOrder,
                    localeIndex = localeIndex + 1
                )
                return
            }

            wakeWordMatchStatus = "NOT_MATCHED"
            notifyTelemetryChanged()
            emitDiagnostic(
                WakeDiagnosticStage.WAKE_WORD_REJECTED,
                "reason=$firstRejectReason candidateCount=${matches.size}"
            )
            isVerifyingPhrase = false
            if (isRunning && !isPausedForConversation) {
                scope.launch {
                    delay(120L)
                    if (isRunning && !isPausedForConversation) startAcousticGateLoop()
                }
            }
        }
    }

    private fun handleMatchedWakeWord(
        match: WakeWordMatchResult,
        verificationLatencyMs: Double,
        speakerSimilarity: Float
    ) {
        val now = System.currentTimeMillis()
        lastTriggerAtMs = now
        isPausedForConversation = true
        isVerifyingPhrase = false
        _isListening.value = false
        wakeMicrophoneStatus = "PAUSED"
        acousticDetectionStatus = "PAUSED"
        wakeWordMatchStatus = "MATCHED"
        stopAcousticRecorderOnly()
        destroyVerifierOnMain()
        notifyTelemetryChanged()

        emitDiagnostic(
            WakeDiagnosticStage.WAKE_WORD_MATCHED,
            "alias=${match.matchedAliasId.ifBlank { "custom" }} conf=${String.format(java.util.Locale.US, "%.2f", match.confidence)} mode=$currentRecognitionMode latencyMs=${verificationLatencyMs.toInt()}"
        )

        val event = WakeWordDetectionEvent(
            wakePhrase = config.wakePhrase,
            matchedVariant = match.matchedVariant,
            confidence = match.confidence,
            remainingCommand = match.remainingCommand,
            detectedAtMs = now,
            verificationLatencyMs = verificationLatencyMs,
            recognitionMode = currentRecognitionMode,
            speakerSimilarity = speakerSimilarity,
            matchedAliasId = match.matchedAliasId
        )
        emitDiagnostic(
            WakeDiagnosticStage.WAKE_EVENT_EMITTED,
            "alias=${event.matchedAliasId.ifBlank { "custom" }} hasCommand=${event.remainingCommand.isNotBlank()}"
        )
        onDetectedCallback?.invoke(event)
    }

    private fun getOrCreatePersistentRecognizer(forceSystemFallback: Boolean): SpeechRecognizer? {
        val existing = speechRecognizer
        if (existing != null && (!forceSystemFallback || !speechRecognizerIsOnDevice)) {
            return existing
        }
        if (existing != null) {
            try { existing.cancel() } catch (_: Exception) {}
            try { existing.destroy() } catch (_: Exception) {}
            speechRecognizer = null
        }
        return try {
            if (!forceSystemFallback &&
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
            ) {
                speechRecognizerIsOnDevice = true
                currentRecognitionMode = MODE_ON_DEVICE_OFFLINE
                SpeechRecognizer.createOnDeviceSpeechRecognizer(context).also { speechRecognizer = it }
            } else if (SpeechRecognizer.isRecognitionAvailable(context)) {
                speechRecognizerIsOnDevice = false
                currentRecognitionMode = MODE_SYSTEM_ONLINE_FALLBACK
                SpeechRecognizer.createSpeechRecognizer(context).also { speechRecognizer = it }
            } else {
                null
            }
        } catch (e: Exception) {
            Log.w(TAG, "Could not instantiate SpeechRecognizer: ${e.message}")
            null
        }
    }

    private fun closeActiveAudioPipe() {
        val readEnd = activeAudioPipeRead
        activeAudioPipeRead = null
        if (readEnd != null) {
            try { readEnd.close() } catch (_: Exception) {}
        }
    }

    private fun cancelVerifierSessionOnly() {
        closeActiveAudioPipe()
        mainHandler.post {
            try {
                speechRecognizer?.cancel()
            } catch (_: Exception) {
            }
        }
    }

    private fun destroyVerifierOnMain() {
        closeActiveAudioPipe()
        val cleanup = Runnable {
            val sr = speechRecognizer
            speechRecognizer = null
            speechRecognizerIsOnDevice = false
            if (sr != null) {
                try { sr.cancel() } catch (_: Exception) {}
                try { sr.destroy() } catch (_: Exception) {}
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            cleanup.run()
        } else {
            mainHandler.post(cleanup)
        }
    }

    companion object {
        private const val TAG = "ZoniWakeWordEngine"
        private const val SAMPLE_RATE = 16000
        // 40ms frames at 16kHz = 640 samples
        private const val FRAME_SAMPLES = 640
        // 2.0s rolling pre-roll buffer at 16kHz
        private const val PRE_ROLL_SAMPLES = 32000
        private const val VERIFY_PIPE_WINDOW_MS = 1800L
        private const val VERIFY_LIVE_WINDOW_MS = 2300L
        private const val MAX_CONSECUTIVE_READ_ERRORS = 6
        private const val MAX_MIC_RECOVERY_ATTEMPTS = 5
        const val MODE_ON_DEVICE_OFFLINE = "on_device_offline"
        const val MODE_SYSTEM_ONLINE_FALLBACK = "system_speech_service_online_fallback"
    }
}
