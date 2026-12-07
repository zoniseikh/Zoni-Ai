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
 * Unified 14-state voice lifecycle shared across Android service, React frontend, and backend.
 */
enum class VoiceLifecycleState {
    DISABLED,
    IDLE,
    WAKE_WORD_LISTENING,
    WAKE_WORD_DETECTED,
    ACTIVATING,
    GREETING,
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
    TTS_PLAYBACK_COMPLETED,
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

data class WakeWordConfig(
    val wakePhrase: String = DEFAULT_WAKE_PHRASE,
    val confidenceThreshold: Float = 0.72f,
    val cooldownMs: Long = 2500L,
    val minUtteranceMs: Long = 100L,
    val maxUtteranceMs: Long = 1600L,
    val trailingSilenceMs: Long = 200L,
    val energyMultiplier: Float = 1.85f,
    val minRmsThreshold: Float = 0.008f,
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
    val handledInBackgroundService: Boolean = false
)

data class WakeWordStatusSnapshot(
    val wakeWordEnabled: Boolean = false,
    val backgroundServiceRunning: Boolean = false,
    val listening: Boolean = false,
    val wakePhrase: String = WakeWordConfig.DEFAULT_WAKE_PHRASE,
    val activeDetectorPhrase: String = "",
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
        .put("activeDetectorPhrase", activeDetectorPhrase)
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
        .put("geminiLiveStatus", geminiLiveStatus)
        .put("commandMicrophoneStatus", commandMicrophoneStatus)
        .put("commandExecutionStatus", commandExecutionStatus)
        .put("lastCommandSummary", lastCommandSummary)
        .toString()
}

/**
 * Pure JVM-testable wake-phrase matcher for the user's configured wake phrase.
 * Supports NFC Unicode + intra-word hyphen normalization ("JOHN-NY" -> "johnny"),
 * confidence thresholds, confusable-word rejection, cooldown deduplication,
 * and wake-phrase stripping.
 */
object WakeWordMatcher {

    // Similar-sounding unrelated words that must NEVER falsely trigger Johnny / Zoni
    private val REJECTED_SIMILAR_WORDS = setOf(
        "zone", "zones", "zoom", "zero",
        "soni", "sooni", "sony", "sonny",
        "tony", "pony", "bony", "bonny", "donny", "bonnie", "ronnie", "connie", "lonnie",
        "moni", "mini", "boni", "roni", "sunny",
        "honey", "money", "funny", "bunny", "phone",
        "done", "gone", "none", "bone", "cone", "tone", "lone",
        "john", "jon", "journey", "january", "join", "joint"
    )

    // Default hands-free wake family (Primary Johnny, Alternative Zoni, Phonetic & Bengali variants)
    private val DEFAULT_FAMILY_ROOTS = listOf(
        // Primary: Hey Johnny / Johnny + Bengali
        "johnny", "জনি", "জনী", "जॉनी",
        // Alternative: Hey Zoni / Zoni + Bengali
        "zoni", "জোনি", "জোনী", "ज़ोनी", "जोनी",
        // Phonetic variations: Joni, Johny, Jonny, Zony, Zonie
        "joni", "johny", "jonny", "zony", "zonie"
    )

    private val DEFAULT_FAMILY_CONFIG_SET = setOf(
        "johnny", "hey johnny",
        "zoni", "hey zoni",
        "joni", "hey joni",
        "johny", "hey johny",
        "jonny", "hey jonny",
        "zony", "hey zony",
        "zonie", "hey zonie",
        "জনি", "হে জনি", "হেই জনি", "জনী",
        "জোনি", "হে জোনি", "হেই জোনি", "জোনী"
    )

    private val OPTIONAL_PREFIXES = listOf(
        "hey ", "hi ", "ok ", "okay ", "hello ",
        "ওহে ", "হেই ", "হে ", "হ্যালো ", "ও ", "এই ", "অ্যাই ", "শোনো ", "আরে ",
        "हे ", "हाय ", "हेलो ", "अरे "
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

    private fun levenshtein(a: String, b: String): Int {
        val dp = Array(a.length + 1) { IntArray(b.length + 1) }
        for (i in 0..a.length) dp[i][0] = i
        for (j in 0..b.length) dp[0][j] = j
        for (i in 1..a.length) {
            for (j in 1..b.length) {
                val cost = if (a[i - 1] == b[j - 1]) 0 else 1
                dp[i][j] = min(min(dp[i - 1][j] + 1, dp[i][j - 1] + 1), dp[i - 1][j - 1] + cost)
            }
        }
        return dp[a.length][b.length]
    }

    /**
     * Evaluates a local recognition candidate against the active wake phrase(s).
     * When configured to the default Johnny/Zoni family, accepts Primary ("Hey Johnny", "Johnny",
     * "জনি"), Alternative ("Hey Zoni", "Zoni", "জোনি"), and Phonetic variants ("Hey Joni",
     * "Joni", "Hey Johny", "Johny", "Hey Zony", "Zony") independently while strictly rejecting
     * unrelated confusable words ("zone", "sony", "tony", "honey", "money", "journey", etc.).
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
        val isDefaultFamily = configuredNorm in DEFAULT_FAMILY_CONFIG_SET
        val safeRecConf = if (recognizerConfidence in 0.01f..1.0f) recognizerConfidence else 0.85f

        if (isDefaultFamily) {
            val tokens = clean.split(" ")
            val firstToken = tokens.getOrNull(0).orEmpty()
            val secondToken = tokens.getOrNull(1).orEmpty()
            if (firstToken in REJECTED_SIMILAR_WORDS ||
                ((firstToken == "hey" || firstToken == "hi" || firstToken == "ok" ||
                    firstToken == "hello" || firstToken == "হে" || firstToken == "হেই") &&
                    secondToken in REJECTED_SIMILAR_WORDS)
            ) {
                return WakeWordMatchResult(
                    matched = false,
                    confidence = 0f,
                    rejectedReason = "wake_phrase_not_present"
                )
            }
        }

        val targetRoots = if (isDefaultFamily) {
            val roots = linkedSetOf<String>()
            roots.add(configuredNorm)
            DEFAULT_FAMILY_ROOTS.forEach { roots.add(it) }
            roots.toList()
        } else {
            listOf(configuredNorm)
        }

        var candidate = clean
        val matchesExactConfiguredPrefix = targetRoots.any { root ->
            candidate == root || candidate.startsWith("$root ")
        }
        if (!matchesExactConfiguredPrefix) {
            for (prefix in OPTIONAL_PREFIXES) {
                if (!configuredNorm.startsWith(prefix) && candidate.startsWith(prefix)) {
                    candidate = candidate.removePrefix(prefix).trim()
                    break
                }
            }
        }

        var bestVariant = ""
        var bestScore = 0f
        var remainder = ""

        for (root in targetRoots) {
            val repeatedRoot = "$root $root"
            val score: Float
            val rem: String
            when {
                candidate == repeatedRoot -> {
                    score = min(1f, 0.5f + 0.5f * safeRecConf)
                    rem = ""
                }
                candidate.startsWith("$repeatedRoot ") -> {
                    score = min(1f, 0.48f + 0.52f * safeRecConf)
                    rem = candidate.removePrefix(repeatedRoot).trim()
                }
                candidate == root -> {
                    score = min(1f, 0.5f + 0.5f * safeRecConf)
                    rem = ""
                }
                candidate.startsWith("$root ") -> {
                    score = min(1f, 0.48f + 0.52f * safeRecConf)
                    rem = candidate.removePrefix(root).trim()
                }
                else -> continue
            }
            if (score > bestScore) {
                bestScore = score
                bestVariant = root
                remainder = rem
            }
        }

        if (bestVariant.isEmpty()) {
            val words = candidate.split(" ")
            val asciiOnly = Regex("^[a-z]+$")
            if (words.size == 1 &&
                asciiOnly.matches(candidate) &&
                !(isDefaultFamily && candidate in REJECTED_SIMILAR_WORDS)
            ) {
                val fuzzyTargets = if (isDefaultFamily) listOf("johnny", "zoni") else listOf(configuredNorm)
                for (target in fuzzyTargets) {
                    if (target.length >= 4 &&
                        asciiOnly.matches(target) &&
                        candidate[0] == target[0] &&
                        levenshtein(candidate, target) == 1
                    ) {
                        bestScore = min(1f, 0.8f * safeRecConf)
                        bestVariant = target
                        remainder = ""
                        break
                    }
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
                rejectedReason = "below_confidence_threshold"
            )
        }

        return WakeWordMatchResult(
            matched = true,
            confidence = bestScore,
            matchedVariant = bestVariant,
            remainingCommand = remainder
        )
    }

    /**
     * Strips the wake phrase prefix so the wake phrase alone is NEVER sent as a user command.
     */
    fun stripWakePhrase(
        rawText: String,
        wakePhrase: String = WakeWordConfig.DEFAULT_WAKE_PHRASE
    ): String {
        val result = evaluateCandidate(
            rawTranscript = rawText,
            recognizerConfidence = 1.0f,
            config = WakeWordConfig(
                wakePhrase = wakePhrase,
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
            noiseFloorRms = noiseFloorRms.coerceIn(0.002f, 0.05f)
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

            if (!earlyOnsetFired && speechDurationMs >= 80L && voicedFrames >= 2 && peakRms >= dynamicThreshold * 1.05f) {
                earlyOnsetFired = true
                earlyOnset = true
            }
        } else if (inSpeech) {
            silenceDurationMs += frameMs
            totalSpanSamples += count
            if (silenceDurationMs >= config.trailingSilenceMs) {
                val dur = speechDurationMs
                val validDuration = dur in config.minUtteranceMs..config.maxUtteranceMs
                val strongEnough = peakRms >= dynamicThreshold * 1.05f && voicedFrames >= 2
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

enum class WakeListeningMode {
    TWO_STAGE_AUDIO_PIPE,
    CONTINUOUS_SPEECH_RECOGNIZER
}

/**
 * Pure JVM-testable strategy selector and single-word confidence calibrator for Android wake listening.
 *
 * Why Direct Continuous SpeechRecognizer is preferred on real Android devices for bilingual "Johnny" / "জনি":
 * - Holding AudioRecord and handing off to live SpeechRecognizer adds 250–500ms IPC startup latency,
 *   which misses single-word utterances ("জনি" lasts ~280–450ms).
 * - EXTRA_AUDIO_SOURCE pipes are frequently unsupported or silently ignored on OEM Android 13–15
 *   SpeechRecognizers (especially when Bengali offline packs are not pre-installed).
 * - Direct Continuous SpeechRecognizer streams partial results in real time so a single "জনি" or "Johnny"
 *   activates immediately on the very first utterance.
 */
object WakeListeningStrategyPolicy {
    fun selectMode(
        sdkInt: Int,
        onDeviceRecognizerAvailable: Boolean,
        audioSourcePipeUnsupported: Boolean,
        offlineLanguagePackUnavailable: Boolean,
        preferDirectContinuous: Boolean = true
    ): WakeListeningMode {
        if (preferDirectContinuous) {
            return WakeListeningMode.CONTINUOUS_SPEECH_RECOGNIZER
        }
        val pipeEligible = sdkInt >= 33 &&
            onDeviceRecognizerAvailable &&
            !audioSourcePipeUnsupported &&
            !offlineLanguagePackUnavailable
        return if (pipeEligible) {
            WakeListeningMode.TWO_STAGE_AUDIO_PIPE
        } else {
            WakeListeningMode.CONTINUOUS_SPEECH_RECOGNIZER
        }
    }

    /**
     * Calibrates Android SpeechRecognizer single-word confidence scores:
     * - Missing/zero/NaN scores fall back to 0.85f (standard Android OEM behavior).
     * - Genuinely low confidence (< 0.40f) is preserved so uncertain noise is still rejected.
     * - Rank-0 isolated single-word results in 0.40f..0.52f (common for short 1-word Bengali/English
     *   utterances without sentence context) are lifted to 0.52f so exact "Johnny" / "জনি" is not dropped.
     */
    fun calibrateRecognizerConfidence(rawScore: Float?, candidateRank: Int): Float {
        if (rawScore == null || rawScore.isNaN() || rawScore <= 0f) return 0.85f
        val clamped = rawScore.coerceIn(0.01f, 1.0f)
        return if (candidateRank == 0 && clamped in 0.40f..0.52f) 0.52f else clamped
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
        VoiceLifecycleState.GREETING,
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
            1 -> 400L
            2 -> 800L
            3 -> 1600L
            4 -> 3200L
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
 * Production ZONI Wake-Word Engine ("Johnny" / "জনি" / "Hey Johnny" / "হে জনি"):
 *
 * 1. Real Microphone Hardware Verification:
 *    Probes `AudioRecord` at 16kHz mono PCM (`VOICE_RECOGNITION` -> `MIC` -> `DEFAULT`) to verify
 *    `STATE_INITIALIZED`, `RECORDSTATE_RECORDING`, and live PCM frame capture before arming.
 *
 * 2. Direct Continuous SpeechRecognizer Wake Mode (Default for single-utterance bilingual reliability):
 *    Streams real-time partial & final results without a 250–500ms AudioRecord->SpeechRecognizer
 *    handoff gap, so saying "জনি" or "Johnny" ONCE activates immediately.
 *    Prioritizes `bn-BD` when Bengali aliases are enabled (captures both "জনি" and "Johnny" in one pass),
 *    applies `EXTRA_BIASING_STRINGS` on Android 13+, calibrates single-word confidence scores,
 *    auto-falls back from on-device to system SpeechRecognizer if offline packs are missing,
 *    and includes an 18s watchdog against OEM recognizer stalls.
 *
 * 3. Two-Stage Acoustic Gate + Pipe Mode (Retained & hardened as optional fallback):
 *    Chunked `EXTRA_AUDIO_SOURCE` pipe writes, delayed Pass-2 retry (no ERROR_RECOGNIZER_BUSY),
 *    and automatic switchover to Direct Continuous mode if OEM pipe fails.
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
    private var activeListeningMode: WakeListeningMode = WakeListeningMode.CONTINUOUS_SPEECH_RECOGNIZER

    @Volatile
    private var continuousLocaleIndex: Int = 0

    @Volatile
    private var consecutiveContinuousErrors: Int = 0

    @Volatile
    private var consecutivePipeFailures: Int = 0

    @Volatile
    var verifiedHardwareFrames: Int = 0
        private set

    @Volatile
    var lastMeasuredRms: Float = 0f
        private set

    @Volatile
    private var lastRmsDb: Float = 0f

    @Volatile
    var continuousSessionActive: Boolean = false
        private set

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
    private var hardwareProbeJob: Job? = null
    private var audioRecord: AudioRecord? = null
    private var speechRecognizer: SpeechRecognizer? = null
    private var speechRecognizerIsOnDevice: Boolean = false
    private var activeAudioPipeRead: ParcelFileDescriptor? = null
    private var continuousRestartRunnable: Runnable? = null
    private var continuousWatchdogRunnable: Runnable? = null
    private val preRollBuffer = RollingPcmRingBuffer(capacitySamples = PRE_ROLL_SAMPLES)
    private var onDetectedCallback: ((WakeWordDetectionEvent) -> Unit)? = null
    private var onErrorCallback: ((String) -> Unit)? = null
    private var onStateChangedCallback: ((listening: Boolean, recovering: Boolean, detail: String) -> Unit)? = null
    private var onDiagnosticStageCallback: ((stage: WakeDiagnosticStage, detail: String) -> Unit)? = null
    private var onTelemetryChangedCallback: (() -> Unit)? = null

    private val _isListening = MutableStateFlow(false)
    val isListening: StateFlow<Boolean> = _isListening.asStateFlow()

    private data class MicHardwareProbeResult(
        val ok: Boolean,
        val source: Int,
        val framesRead: Int,
        val nonZeroFrames: Int,
        val maxRms: Float,
        val errorReason: String
    )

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
        this.continuousLocaleIndex = 0
        this.consecutiveContinuousErrors = 0
        this.consecutivePipeFailures = 0
        this.wakeWordMatchStatus = "WAITING"

        val onDeviceAvailable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            try {
                SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
            } catch (_: Exception) {
                false
            }
        val systemRecognizerAvailable = try {
            SpeechRecognizer.isRecognitionAvailable(context)
        } catch (_: Exception) {
            false
        }
        if (!onDeviceAvailable && !systemRecognizerAvailable) {
            val err = "SpeechRecognizer service is unavailable on this Android device (install or enable Google Speech Services)."
            isRunning = false
            speechRecognitionStatus = "ERROR"
            wakeMicrophoneStatus = "ERROR"
            acousticDetectionStatus = "BLOCKED"
            notifyTelemetryChanged()
            emitDiagnostic(WakeDiagnosticStage.ERROR, "reason=speech_recognizer_unavailable", isError = true)
            onError(err)
            return false
        }

        activeListeningMode = WakeListeningStrategyPolicy.selectMode(
            sdkInt = Build.VERSION.SDK_INT,
            onDeviceRecognizerAvailable = onDeviceAvailable,
            audioSourcePipeUnsupported = audioSourcePipeUnsupported,
            offlineLanguagePackUnavailable = offlineLanguagePackUnavailable,
            preferDirectContinuous = true
        )

        return startActiveWakeMode()
    }

    private fun startActiveWakeMode(): Boolean {
        if (!isRunning || isPausedForConversation) return false
        return if (activeListeningMode == WakeListeningMode.CONTINUOUS_SPEECH_RECOGNIZER) {
            startContinuousWakeWithHardwareProbe()
        } else {
            mainHandler.post {
                if (isRunning && !isPausedForConversation) {
                    val sr = getOrCreatePersistentRecognizer(forceSystemFallback = offlineLanguagePackUnavailable)
                    speechRecognitionStatus = if (sr != null) "READY" else "ERROR"
                    notifyTelemetryChanged()
                }
            }
            startAcousticGateLoop()
        }
    }

    override fun pauseForConversation() {
        isPausedForConversation = true
        continuousSessionActive = false
        _isListening.value = false
        wakeMicrophoneStatus = "PAUSED"
        acousticDetectionStatus = "PAUSED"
        recoveryJob?.cancel()
        recoveryJob = null
        hardwareProbeJob?.cancel()
        hardwareProbeJob = null
        cancelContinuousTimers()
        stopAcousticRecorderOnly()
        destroyVerifierOnMain()
        notifyTelemetryChanged()
    }

    override fun resumeAfterConversation() {
        if (!isRunning) return
        isPausedForConversation = false
        isVerifyingPhrase = false
        continuousSessionActive = false
        consecutiveRecoveryAttempts = 0
        consecutiveContinuousErrors = 0
        wakeWordMatchStatus = "WAITING"
        startActiveWakeMode()
    }

    override fun stop() {
        isRunning = false
        isPausedForConversation = false
        isVerifyingPhrase = false
        continuousSessionActive = false
        _isListening.value = false
        wakeMicrophoneStatus = "STOPPED"
        acousticDetectionStatus = "STOPPED"
        speechRecognitionStatus = "STANDBY"
        recoveryJob?.cancel()
        recoveryJob = null
        hardwareProbeJob?.cancel()
        hardwareProbeJob = null
        cancelContinuousTimers()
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

    private fun cancelContinuousTimers() {
        continuousRestartRunnable?.let { mainHandler.removeCallbacks(it) }
        continuousRestartRunnable = null
        continuousWatchdogRunnable?.let { mainHandler.removeCallbacks(it) }
        continuousWatchdogRunnable = null
    }

    private fun cancelContinuousWatchdog() {
        continuousWatchdogRunnable?.let { mainHandler.removeCallbacks(it) }
        continuousWatchdogRunnable = null
    }

    private fun scheduleContinuousRestart(delayMs: Long) {
        cancelContinuousTimers()
        if (!isRunning || isPausedForConversation || isVerifyingPhrase) return
        val runnable = Runnable {
            continuousRestartRunnable = null
            if (isRunning && !isPausedForConversation && !isVerifyingPhrase) {
                startContinuousSpeechWakeLoop()
            }
        }
        continuousRestartRunnable = runnable
        mainHandler.postDelayed(runnable, delayMs.coerceAtLeast(100L))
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
                "reason=mic_recovery_exhausted attempts=$MAX_MIC_RECOVERY_ATTEMPTS detail=$reason",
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
            "attempt=$attempt backoffMs=$backoffMs reason=$reason"
        )
        Log.i(TAG, "Scheduling wake-word mic recovery #$attempt in ${backoffMs}ms ($reason)")
        _isListening.value = false
        onStateChangedCallback?.invoke(false, true, reason)
        recoveryJob = scope.launch {
            delay(backoffMs)
            if (isRunning && !isPausedForConversation && !isVerifyingPhrase) {
                startActiveWakeMode()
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

    /**
     * Performs a real ~120ms AudioRecord hardware probe to prove microphone hardware is openable,
     * transitions to RECORDSTATE_RECORDING, and delivers PCM frames before handing off to
     * Direct Continuous SpeechRecognizer (never leaves AudioRecord open to conflict with ASR).
     */
    @SuppressLint("MissingPermission")
    private fun verifyMicrophoneHardwareReadable(): MicHardwareProbeResult {
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuf <= 0) {
            return MicHardwareProbeResult(
                ok = false,
                source = -1,
                framesRead = 0,
                nonZeroFrames = 0,
                maxRms = 0f,
                errorReason = "AudioRecord buffer initialization failed on this device (minBuf=$minBuf)."
            )
        }
        val bufferBytes = max(minBuf * 2, FRAME_SAMPLES * 4)
        val (recorder, selectedSource, initError) = createBestAudioRecord(bufferBytes)
        if (recorder == null) {
            return MicHardwareProbeResult(
                ok = false,
                source = -1,
                framesRead = 0,
                nonZeroFrames = 0,
                maxRms = 0f,
                errorReason = initError.ifBlank { "Microphone hardware is busy or preempted by another app." }
            )
        }

        val frame = ShortArray(FRAME_SAMPLES)
        var framesRead = 0
        var nonZeroFrames = 0
        var maxRms = 0f
        return try {
            recorder.startRecording()
            if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                return MicHardwareProbeResult(
                    ok = false,
                    source = selectedSource,
                    framesRead = 0,
                    nonZeroFrames = 0,
                    maxRms = 0f,
                    errorReason = "AudioRecord failed to enter RECORDSTATE_RECORDING (state=${recorder.recordingState})."
                )
            }
            var probeIndex = 0
            while (probeIndex < HARDWARE_PROBE_FRAMES && isRunning && !isPausedForConversation) {
                probeIndex++
                val read = recorder.read(frame, 0, frame.size)
                if (read > 0) {
                    framesRead++
                    var sumSq = 0.0
                    var hasNonZero = false
                    for (j in 0 until read) {
                        val s = frame[j].toInt()
                        if (s != 0) hasNonZero = true
                        val norm = s / 32768.0
                        sumSq += norm * norm
                    }
                    if (hasNonZero) nonZeroFrames++
                    val rms = sqrt(sumSq / read).toFloat()
                    if (rms > maxRms) maxRms = rms
                }
            }
            if (framesRead <= 0) {
                MicHardwareProbeResult(
                    ok = false,
                    source = selectedSource,
                    framesRead = 0,
                    nonZeroFrames = 0,
                    maxRms = 0f,
                    errorReason = "AudioRecord returned zero PCM frames during microphone probe."
                )
            } else {
                MicHardwareProbeResult(
                    ok = true,
                    source = selectedSource,
                    framesRead = framesRead,
                    nonZeroFrames = nonZeroFrames,
                    maxRms = maxRms,
                    errorReason = ""
                )
            }
        } catch (e: Exception) {
            MicHardwareProbeResult(
                ok = false,
                source = selectedSource,
                framesRead = framesRead,
                nonZeroFrames = nonZeroFrames,
                maxRms = maxRms,
                errorReason = "Microphone hardware probe failed: ${e.message ?: e.javaClass.simpleName}"
            )
        } finally {
            try { recorder.stop() } catch (_: Exception) {}
            try { recorder.release() } catch (_: Exception) {}
        }
    }

    private fun startContinuousWakeWithHardwareProbe(): Boolean {
        if (!isRunning || isPausedForConversation) return false
        isVerifyingPhrase = false
        recoveryJob?.cancel()
        recoveryJob = null
        hardwareProbeJob?.cancel()
        hardwareProbeJob = null
        cancelContinuousTimers()
        stopAcousticRecorderOnly()

        if (isPhoneCallActive()) {
            pauseForPhoneCallAndPoll()
            return true
        }

        hardwareProbeJob = scope.launch {
            val probe = verifyMicrophoneHardwareReadable()
            if (!isRunning || isPausedForConversation) return@launch
            if (!probe.ok) {
                emitDiagnostic(
                    WakeDiagnosticStage.ERROR,
                    "reason=mic_hardware_probe_failed detail=${probe.errorReason}",
                    isError = true
                )
                scheduleMicRecovery(probe.errorReason)
                return@launch
            }

            verifiedHardwareFrames = probe.framesRead
            lastMeasuredRms = probe.maxRms
            consecutiveRecoveryAttempts = 0
            wakeMicrophoneStatus = "READY"
            notifyTelemetryChanged()

            emitDiagnostic(
                WakeDiagnosticStage.MICROPHONE_READY,
                "mode=continuous_speech source=${probe.source} sampleRate=$SAMPLE_RATE frames=${probe.framesRead} nonZero=${probe.nonZeroFrames} rms=${formatFloat(probe.maxRms)} phrase=${config.wakePhrase}"
            )
            if (probe.nonZeroFrames == 0) {
                Log.w(TAG, "Microphone probe read ${probe.framesRead} all-zero PCM frames (hardware may still be warming up or muted by OEM privacy switch).")
                emitDiagnostic(
                    WakeDiagnosticStage.RECONNECTING,
                    "warning=microphone_all_zero_pcm frames=${probe.framesRead}"
                )
            }

            // Brief settle delay after AudioRecord release so OEM audio HAL hands mic cleanly to SpeechRecognizer
            delay(60L)
            if (isRunning && !isPausedForConversation) {
                startContinuousSpeechWakeLoop()
            }
        }
        return true
    }

    private fun pauseForPhoneCallAndPoll() {
        _isListening.value = false
        continuousSessionActive = false
        wakeMicrophoneStatus = "PAUSED"
        acousticDetectionStatus = "BLOCKED"
        cancelContinuousTimers()
        destroyVerifierOnMain()
        notifyTelemetryChanged()
        emitDiagnostic(WakeDiagnosticStage.RECONNECTING, "reason=phone_call_active")
        onStateChangedCallback?.invoke(false, true, "Paused during active phone call — will resume automatically.")
        recoveryJob?.cancel()
        recoveryJob = scope.launch {
            while (isActive && isRunning && !isPausedForConversation && isPhoneCallActive()) {
                delay(1500L)
            }
            if (isRunning && !isPausedForConversation && !isVerifyingPhrase) {
                consecutiveRecoveryAttempts = 0
                startActiveWakeMode()
            }
        }
    }

    private fun startContinuousSpeechWakeLoop() {
        mainHandler.post {
            if (!isRunning || isPausedForConversation || isVerifyingPhrase) return@post
            if (isPhoneCallActive()) {
                pauseForPhoneCallAndPoll()
                return@post
            }

            cancelContinuousTimers()

            val recognizer = getOrCreatePersistentRecognizer(forceSystemFallback = offlineLanguagePackUnavailable)
            if (recognizer == null) {
                continuousSessionActive = false
                _isListening.value = false
                speechRecognitionStatus = "ERROR"
                notifyTelemetryChanged()
                emitDiagnostic(WakeDiagnosticStage.ERROR, "reason=speech_recognizer_unavailable", isError = true)
                onErrorCallback?.invoke("SpeechRecognizer is unavailable on this Android device.")
                return@post
            }

            val localeOrder = buildVerificationLocaleOrder(config)
            val activeLocale = localeOrder[continuousLocaleIndex % localeOrder.size]
            val useOfflinePreference = speechRecognizerIsOnDevice && !offlineLanguagePackUnavailable
            currentRecognitionMode = if (useOfflinePreference) {
                MODE_ON_DEVICE_OFFLINE
            } else {
                MODE_SYSTEM_ONLINE_FALLBACK
            }
            val listenStartNs = System.nanoTime()

            val watchdog = Runnable {
                if (isRunning && !isPausedForConversation && !isVerifyingPhrase) {
                    Log.i(TAG, "Continuous wake recognizer watchdog recycling stalled session (locale=$activeLocale)")
                    emitDiagnostic(
                        WakeDiagnosticStage.RECONNECTING,
                        "reason=continuous_watchdog_recycle locale=$activeLocale"
                    )
                    continuousSessionActive = false
                    destroyVerifierOnMain()
                    scheduleContinuousRestart(280L)
                }
            }
            continuousWatchdogRunnable = watchdog
            mainHandler.postDelayed(watchdog, CONTINUOUS_WATCHDOG_MS)

            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    if (!isRunning || isPausedForConversation) return
                    val wasListening = _isListening.value
                    continuousSessionActive = true
                    consecutiveContinuousErrors = 0
                    _isListening.value = true
                    wakeMicrophoneStatus = "READY"
                    acousticDetectionStatus = "ACTIVE"
                    speechRecognitionStatus = "READY"
                    notifyTelemetryChanged()
                    if (!wasListening) {
                        emitDiagnostic(
                            WakeDiagnosticStage.ACOUSTIC_LISTENING,
                            "mode=continuous_speech locale=$activeLocale recMode=$currentRecognitionMode phrase=${config.wakePhrase}"
                        )
                    }
                    onStateChangedCallback?.invoke(true, false, "")
                }

                override fun onBeginningOfSpeech() {
                    if (!isRunning || isPausedForConversation) return
                    emitDiagnostic(
                        WakeDiagnosticStage.SPEECH_RECOGNITION,
                        "mode=continuous_speech event=speech_onset locale=$activeLocale rmsDb=${formatFloat(lastRmsDb)}"
                    )
                }

                override fun onRmsChanged(rmsdB: Float) {
                    lastRmsDb = rmsdB
                }

                override fun onBufferReceived(buffer: ByteArray?) = Unit

                override fun onEndOfSpeech() = Unit

                override fun onPartialResults(partialResults: Bundle?) {
                    if (!isRunning || isPausedForConversation) return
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
                            cancelContinuousTimers()
                            continuousSessionActive = false
                            lastRecognizedTranscript = candidate.trim()
                            wakeWordMatchStatus = "MATCHED"
                            notifyTelemetryChanged()
                            val elapsedMs = ((System.nanoTime() - listenStartNs).coerceAtLeast(0L)) / 1_000_000.0
                            emitDiagnostic(
                                WakeDiagnosticStage.TRANSCRIPT_RECEIVED,
                                "source=partial text=\"${candidate.trim()}\" locale=$activeLocale"
                            )
                            handleMatchedWakeWord(res, elapsedMs, -1f)
                            return
                        }
                    }
                }

                override fun onResults(results: Bundle?) {
                    cancelContinuousWatchdog()
                    continuousSessionActive = false
                    if (!isRunning || isPausedForConversation) return

                    val elapsedMs = ((System.nanoTime() - listenStartNs).coerceAtLeast(0L)) / 1_000_000.0
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                    val scores = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                    val topTranscript = matches.firstOrNull()?.trim().orEmpty()
                    emitDiagnostic(
                        WakeDiagnosticStage.TRANSCRIPT_RECEIVED,
                        "source=final candidateCount=${matches.size} top=\"$topTranscript\" scores=${formatScores(scores)} locale=$activeLocale"
                    )

                    var matchedResult: WakeWordMatchResult? = null
                    var matchedText = topTranscript
                    var firstRejectReason = "no_match"
                    matches.forEachIndexed { idx, transcript ->
                        val calibratedConf = WakeListeningStrategyPolicy.calibrateRecognizerConfidence(
                            rawScore = scores?.getOrNull(idx),
                            candidateRank = idx
                        )
                        val eval = WakeWordMatcher.evaluateCandidate(
                            rawTranscript = transcript,
                            recognizerConfidence = calibratedConf,
                            config = config,
                            lastTriggerAtMs = lastTriggerAtMs
                        )
                        if (eval.matched && (matchedResult == null || eval.confidence > matchedResult!!.confidence)) {
                            matchedResult = eval
                            matchedText = transcript.trim()
                        } else if (!eval.matched && firstRejectReason == "no_match" && eval.rejectedReason.isNotBlank()) {
                            firstRejectReason = eval.rejectedReason
                        }
                    }

                    if (topTranscript.isNotEmpty()) {
                        lastRecognizedTranscript = matchedText.ifBlank { topTranscript }
                        speechRecognitionStatus = "READY"
                    }

                    val winner = matchedResult
                    if (winner != null) {
                        wakeWordMatchStatus = "MATCHED"
                        notifyTelemetryChanged()
                        handleMatchedWakeWord(winner, elapsedMs, -1f)
                    } else {
                        wakeWordMatchStatus = "NOT_MATCHED"
                        notifyTelemetryChanged()
                        emitDiagnostic(
                            WakeDiagnosticStage.WAKE_WORD_REJECTED,
                            "reason=$firstRejectReason top=\"$topTranscript\" locale=$activeLocale candidateCount=${matches.size}"
                        )
                        scheduleContinuousRestart(CONTINUOUS_RESTART_NORMAL_MS)
                    }
                }

                override fun onError(error: Int) {
                    cancelContinuousWatchdog()
                    continuousSessionActive = false
                    if (!isRunning || isPausedForConversation) return

                    val errName = speechErrorName(error)
                    // Silence timeouts & no-match are completely normal during always-ready standby
                    if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                        consecutiveContinuousErrors = 0
                        Log.d(TAG, "Continuous wake standby cycle ended ($errName, locale=$activeLocale); re-arming.")
                        scheduleContinuousRestart(CONTINUOUS_RESTART_SILENCE_MS)
                        return
                    }

                    // Offline pack missing (12=LANGUAGE_NOT_SUPPORTED, 13=LANGUAGE_UNAVAILABLE) -> immediately switch to system SpeechRecognizer
                    if (error == 12 || error == 13) {
                        emitDiagnostic(
                            WakeDiagnosticStage.RECONNECTING,
                            "reason=language_pack_unavailable code=$error($errName) locale=$activeLocale offline=$useOfflinePreference"
                        )
                        if (useOfflinePreference && !offlineLanguagePackUnavailable) {
                            Log.w(TAG, "Offline language pack unavailable for $activeLocale ($errName); switching to system SpeechRecognizer.")
                            offlineLanguagePackUnavailable = true
                        } else if (localeOrder.size > 1) {
                            continuousLocaleIndex = (continuousLocaleIndex + 1) % localeOrder.size
                            Log.w(TAG, "Locale $activeLocale unsupported ($errName); switching to ${localeOrder[continuousLocaleIndex]}.")
                        }
                        destroyVerifierOnMain()
                        scheduleContinuousRestart(200L)
                        return
                    }

                    if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        _isListening.value = false
                        wakeMicrophoneStatus = "ERROR"
                        speechRecognitionStatus = "ERROR"
                        acousticDetectionStatus = "BLOCKED"
                        notifyTelemetryChanged()
                        emitDiagnostic(
                            WakeDiagnosticStage.ERROR,
                            "reason=recognizer_insufficient_permissions",
                            isError = true
                        )
                        onStateChangedCallback?.invoke(false, false, "Microphone permission (RECORD_AUDIO) is required.")
                        onErrorCallback?.invoke("Microphone permission (RECORD_AUDIO) is required for wake-word listening.")
                        return
                    }

                    consecutiveContinuousErrors++
                    emitDiagnostic(
                        WakeDiagnosticStage.RECONNECTING,
                        "reason=continuous_recognizer_error code=$error($errName) locale=$activeLocale count=$consecutiveContinuousErrors"
                    )

                    if (useOfflinePreference &&
                        (error == SpeechRecognizer.ERROR_SERVER || error == SpeechRecognizer.ERROR_NETWORK) &&
                        !offlineLanguagePackUnavailable
                    ) {
                        offlineLanguagePackUnavailable = true
                    }

                    val shouldRecreate = error == SpeechRecognizer.ERROR_AUDIO ||
                        error == SpeechRecognizer.ERROR_CLIENT ||
                        error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY ||
                        consecutiveContinuousErrors >= 2
                    if (shouldRecreate) {
                        destroyVerifierOnMain()
                    } else {
                        cancelVerifierSessionOnly()
                    }

                    if (consecutiveContinuousErrors >= 4) {
                        _isListening.value = false
                        speechRecognitionStatus = "ERROR"
                        notifyTelemetryChanged()
                        onStateChangedCallback?.invoke(
                            false,
                            true,
                            "Speech recognition recovering ($errName)..."
                        )
                    }

                    val backoffMs = (450L * consecutiveContinuousErrors.coerceAtMost(6)).coerceAtMost(3000L)
                    scheduleContinuousRestart(backoffMs)
                }

                override fun onEvent(eventType: Int, params: Bundle?) = Unit
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, useOfflinePreference)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, activeLocale)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, activeLocale)
                putExtra(RecognizerIntent.EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE, false)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 6000L)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, buildBiasingStrings(config))
                }
            }

            try {
                recognizer.startListening(intent)
            } catch (e: Exception) {
                cancelContinuousWatchdog()
                continuousSessionActive = false
                consecutiveContinuousErrors++
                Log.w(TAG, "Continuous wake startListening failed: ${e.message}")
                speechRecognitionStatus = "ERROR"
                notifyTelemetryChanged()
                emitDiagnostic(
                    WakeDiagnosticStage.RECONNECTING,
                    "reason=continuous_start_failed error=${e.javaClass.simpleName}"
                )
                destroyVerifierOnMain()
                val backoffMs = (500L * consecutiveContinuousErrors.coerceAtMost(6)).coerceAtMost(3000L)
                scheduleContinuousRestart(backoffMs)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun startAcousticGateLoop(): Boolean {
        if (!isRunning || isPausedForConversation) return false
        isVerifyingPhrase = false
        recoveryJob?.cancel()
        recoveryJob = null
        stopAcousticRecorderOnly()

        if (isPhoneCallActive()) {
            pauseForPhoneCallAndPoll()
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
            if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                stopAcousticRecorderOnly()
                return scheduleMicRecovery("AudioRecord did not enter RECORDSTATE_RECORDING.")
            }
            consecutiveRecoveryAttempts = 0
            _isListening.value = true
            wakeMicrophoneStatus = "READY"
            acousticDetectionStatus = "ACTIVE"
            notifyTelemetryChanged()
            emitDiagnostic(
                WakeDiagnosticStage.MICROPHONE_READY,
                "mode=two_stage_pipe source=$selectedSource sampleRate=$SAMPLE_RATE phrase=${config.wakePhrase}"
            )
            emitDiagnostic(
                WakeDiagnosticStage.ACOUSTIC_LISTENING,
                "mode=two_stage_pipe phrase=${config.wakePhrase}"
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
                        pauseForPhoneCallAndPoll()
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
                    lastMeasuredRms = analysis.rms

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
                                "pipe=$supportsAudioSourcePipe rms=${formatFloat(analysis.rms)} spanSamples=${analysis.utteranceSpanSamples}"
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
        return if (hasBengaliChar) listOf("bn-BD", "en-IN", "en-US") else listOf("en-US", "en-IN", "bn-BD")
    }

    private fun buildBiasingStrings(cfg: WakeWordConfig): ArrayList<String> {
        val phrase = cfg.wakePhrase.trim().ifBlank { WakeWordConfig.DEFAULT_WAKE_PHRASE }
        return arrayListOf(
            phrase,
            "Hey Johnny",
            "Johnny",
            "Hey Zoni",
            "Zoni",
            "Hey Joni",
            "Joni",
            "Hey Johny",
            "Johny",
            "Hey Zony",
            "Zony",
            "জনি",
            "হে জনি",
            "জোনি",
            "হে জোনি"
        ).distinct().let { ArrayList(it) }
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

    private fun switchFromBrokenPipeToContinuous(reason: String) {
        audioSourcePipeUnsupported = true
        activeListeningMode = WakeListeningMode.CONTINUOUS_SPEECH_RECOGNIZER
        emitDiagnostic(
            WakeDiagnosticStage.RECONNECTING,
            "reason=switching_to_continuous_mode detail=$reason"
        )
        destroyVerifierOnMain()
        isVerifyingPhrase = false
        if (isRunning && !isPausedForConversation) {
            scheduleContinuousRestart(160L)
        }
    }

    private fun triggerBoundedVerification(
        preRollPcmBytes: ByteArray? = null,
        speakerSimilarity: Float = -1f,
        allowOnlineFallback: Boolean = false,
        localeOrder: List<String> = buildVerificationLocaleOrder(config),
        localeIndex: Int = 0
    ) {
        val activeLocale = localeOrder.getOrElse(localeIndex) { "bn-BD" }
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
                    if (isRunning && !isPausedForConversation) startActiveWakeMode()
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
                    if (useAudioPipe && ++consecutivePipeFailures >= 2) {
                        switchFromBrokenPipeToContinuous("pipe_verification_timeout")
                        return@Runnable
                    }
                    if (preRollPcmBytes != null &&
                        !audioSourcePipeUnsupported &&
                        localeIndex + 1 < localeOrder.size &&
                        isRunning &&
                        !isPausedForConversation
                    ) {
                        mainHandler.postDelayed({
                            if (isRunning && !isPausedForConversation && isVerifyingPhrase) {
                                triggerBoundedVerification(
                                    preRollPcmBytes = preRollPcmBytes,
                                    speakerSimilarity = speakerSimilarity,
                                    allowOnlineFallback = allowOnlineFallback,
                                    localeOrder = localeOrder,
                                    localeIndex = localeIndex + 1
                                )
                            }
                        }, INTER_PASS_CANCEL_DELAY_MS)
                        return@Runnable
                    }
                    emitDiagnostic(WakeDiagnosticStage.WAKE_WORD_REJECTED, "reason=verification_timeout locale=$activeLocale")
                    isVerifyingPhrase = false
                    if (isRunning && !isPausedForConversation) {
                        startActiveWakeMode()
                    }
                }
            }
            mainHandler.postDelayed(timeoutRunnable, timeoutMs)

            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) = Unit
                override fun onBeginningOfSpeech() = Unit
                override fun onRmsChanged(rmsdB: Float) {
                    lastRmsDb = rmsdB
                }
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() = Unit

                override fun onResults(results: Bundle?) {
                    mainHandler.removeCallbacks(timeoutRunnable)
                    consecutivePipeFailures = 0
                    val elapsedMs = ((System.nanoTime() - verifyStartNs).coerceAtLeast(0L)) / 1_000_000.0
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                    val scores = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                    emitDiagnostic(
                        WakeDiagnosticStage.TRANSCRIPT_RECEIVED,
                        "candidateCount=${matches.size} top=\"${matches.firstOrNull()?.trim().orEmpty()}\" scores=${formatScores(scores)} locale=$activeLocale elapsedMs=${elapsedMs.toInt()}"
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
                            consecutivePipeFailures = 0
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
                    val errName = speechErrorName(error)
                    if (useAudioPipe &&
                        (error == SpeechRecognizer.ERROR_AUDIO || error == SpeechRecognizer.ERROR_CLIENT)
                    ) {
                        switchFromBrokenPipeToContinuous("pipe_error_${error}_$errName")
                        return
                    }

                    val isOfflinePackMissing = error == 12 || error == 13 || error == SpeechRecognizer.ERROR_SERVER
                    if (useOfflinePreference && isOfflinePackMissing && !offlineLanguagePackUnavailable) {
                        Log.w(TAG, "Offline speech pack unavailable (code=$error/$errName, locale=$activeLocale); switching to system SpeechRecognizer fallback.")
                        emitDiagnostic(
                            WakeDiagnosticStage.RECONNECTING,
                            "reason=offline_pack_unavailable code=$error($errName) locale=$activeLocale"
                        )
                        offlineLanguagePackUnavailable = true
                        switchFromBrokenPipeToContinuous("offline_pack_missing_$error")
                        return
                    }

                    if ((error == SpeechRecognizer.ERROR_NO_MATCH || error == 12 || error == 13) &&
                        preRollPcmBytes != null &&
                        !audioSourcePipeUnsupported &&
                        localeIndex + 1 < localeOrder.size &&
                        isRunning &&
                        !isPausedForConversation
                    ) {
                        cancelVerifierSessionOnly()
                        mainHandler.postDelayed({
                            if (isRunning && !isPausedForConversation && isVerifyingPhrase) {
                                triggerBoundedVerification(
                                    preRollPcmBytes = preRollPcmBytes,
                                    speakerSimilarity = speakerSimilarity,
                                    allowOnlineFallback = allowOnlineFallback,
                                    localeOrder = localeOrder,
                                    localeIndex = localeIndex + 1
                                )
                            }
                        }, INTER_PASS_CANCEL_DELAY_MS)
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
                        "reason=recognizer_error_${error}_$errName locale=$activeLocale"
                    )
                    isVerifyingPhrase = false
                    if (isRunning && !isPausedForConversation) {
                        scope.launch {
                            delay(180L)
                            if (isRunning && !isPausedForConversation) startActiveWakeMode()
                        }
                    }
                }

                override fun onEvent(eventType: Int, params: Bundle?) = Unit
            })

            var writePipeEnd: ParcelFileDescriptor? = null
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, useOfflinePreference)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, activeLocale)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, activeLocale)
                putExtra(RecognizerIntent.EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE, false)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 500L)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 420L)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, buildBiasingStrings(config))
                }

                if (useAudioPipe) {
                    try {
                        val pipe = ParcelFileDescriptor.createPipe()
                        activeAudioPipeRead = pipe[0]
                        writePipeEnd = pipe[1]
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, SAMPLE_RATE)
                    } catch (pipeErr: Exception) {
                        Log.w(TAG, "EXTRA_AUDIO_SOURCE pipe unavailable, falling back to continuous mode: ${pipeErr.message}")
                        audioSourcePipeUnsupported = true
                        closeActiveAudioPipe()
                    }
                }
            }

            try {
                recognizer.startListening(intent)
                // Close local read-end FD immediately after Binder duped it to SpeechRecognizer service
                closeActiveAudioPipe()
                val pipeWriter = writePipeEnd
                if (pipeWriter != null && preRollPcmBytes != null) {
                    scope.launch {
                        try {
                            ParcelFileDescriptor.AutoCloseOutputStream(pipeWriter).use { out ->
                                var offset = 0
                                while (offset < preRollPcmBytes.size) {
                                    val len = min(PIPE_CHUNK_BYTES, preRollPcmBytes.size - offset)
                                    out.write(preRollPcmBytes, offset, len)
                                    offset += len
                                }
                                out.flush()
                            }
                        } catch (_: Exception) {
                            try { pipeWriter.close() } catch (_: Exception) {}
                        }
                    }
                }
            } catch (e: Exception) {
                try { writePipeEnd?.close() } catch (_: Exception) {}
                closeActiveAudioPipe()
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
                        if (isRunning && !isPausedForConversation) startActiveWakeMode()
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
            val conf = WakeListeningStrategyPolicy.calibrateRecognizerConfidence(
                rawScore = scores?.getOrNull(idx),
                candidateRank = idx
            )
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
            if (preRollPcmBytes != null &&
                !audioSourcePipeUnsupported &&
                localeIndex + 1 < localeOrder.size &&
                isRunning &&
                !isPausedForConversation
            ) {
                mainHandler.postDelayed({
                    if (isRunning && !isPausedForConversation && isVerifyingPhrase) {
                        triggerBoundedVerification(
                            preRollPcmBytes = preRollPcmBytes,
                            speakerSimilarity = speakerSimilarity,
                            allowOnlineFallback = allowOnlineFallback,
                            localeOrder = localeOrder,
                            localeIndex = localeIndex + 1
                        )
                    }
                }, INTER_PASS_CANCEL_DELAY_MS)
                return
            }

            wakeWordMatchStatus = "NOT_MATCHED"
            notifyTelemetryChanged()
            emitDiagnostic(
                WakeDiagnosticStage.WAKE_WORD_REJECTED,
                "reason=$firstRejectReason top=\"$topTranscript\" candidateCount=${matches.size}"
            )
            isVerifyingPhrase = false
            if (isRunning && !isPausedForConversation) {
                scope.launch {
                    delay(120L)
                    if (isRunning && !isPausedForConversation) startActiveWakeMode()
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
        continuousSessionActive = false
        _isListening.value = false
        wakeMicrophoneStatus = "PAUSED"
        acousticDetectionStatus = "PAUSED"
        wakeWordMatchStatus = "MATCHED"
        cancelContinuousTimers()
        hardwareProbeJob?.cancel()
        hardwareProbeJob = null
        stopAcousticRecorderOnly()
        destroyVerifierOnMain()
        notifyTelemetryChanged()

        emitDiagnostic(
            WakeDiagnosticStage.WAKE_WORD_MATCHED,
            "variant=\"${match.matchedVariant}\" conf=${formatFloat(match.confidence)} mode=$currentRecognitionMode latencyMs=${verificationLatencyMs.toInt()}"
        )

        val event = WakeWordDetectionEvent(
            wakePhrase = config.wakePhrase,
            matchedVariant = match.matchedVariant,
            confidence = match.confidence,
            remainingCommand = match.remainingCommand,
            detectedAtMs = now,
            verificationLatencyMs = verificationLatencyMs,
            recognitionMode = currentRecognitionMode,
            speakerSimilarity = speakerSimilarity
        )
        emitDiagnostic(
            WakeDiagnosticStage.WAKE_EVENT_EMITTED,
            "phrase=\"${event.wakePhrase}\" hasCommand=${event.remainingCommand.isNotBlank()}"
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

    private fun formatFloat(v: Float): String = String.format(java.util.Locale.US, "%.3f", v)

    private fun formatScores(scores: FloatArray?): String {
        if (scores == null || scores.isEmpty()) return "none"
        return scores.take(3).joinToString(",") { String.format(java.util.Locale.US, "%.2f", it) }
    }

    private fun speechErrorName(code: Int): String = when (code) {
        SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "NETWORK_TIMEOUT"
        SpeechRecognizer.ERROR_NETWORK -> "NETWORK"
        SpeechRecognizer.ERROR_AUDIO -> "AUDIO"
        SpeechRecognizer.ERROR_SERVER -> "SERVER"
        SpeechRecognizer.ERROR_CLIENT -> "CLIENT"
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "SPEECH_TIMEOUT"
        SpeechRecognizer.ERROR_NO_MATCH -> "NO_MATCH"
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "RECOGNIZER_BUSY"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "INSUFFICIENT_PERMISSIONS"
        10 -> "TOO_MANY_REQUESTS"
        11 -> "SERVER_DISCONNECTED"
        12 -> "LANGUAGE_NOT_SUPPORTED"
        13 -> "LANGUAGE_UNAVAILABLE"
        14 -> "CANNOT_CHECK_SUPPORT"
        15 -> "CANNOT_LISTEN_TO_DOWNLOAD_EVENTS"
        else -> "CODE_$code"
    }

    companion object {
        private const val TAG = "ZoniWakeWordEngine"
        private const val SAMPLE_RATE = 16000
        // 40ms frames at 16kHz = 640 samples
        private const val FRAME_SAMPLES = 640
        // 3 frames (~120ms) real hardware AudioRecord probe before handing off mic to continuous recognizer
        private const val HARDWARE_PROBE_FRAMES = 3
        // 2.0s rolling pre-roll buffer at 16kHz
        private const val PRE_ROLL_SAMPLES = 32000
        private const val PIPE_CHUNK_BYTES = 3200
        private const val INTER_PASS_CANCEL_DELAY_MS = 140L
        private const val CONTINUOUS_RESTART_NORMAL_MS = 280L
        private const val CONTINUOUS_RESTART_SILENCE_MS = 320L
        private const val CONTINUOUS_WATCHDOG_MS = 18_000L
        private const val VERIFY_PIPE_WINDOW_MS = 1800L
        private const val VERIFY_LIVE_WINDOW_MS = 2300L
        private const val MAX_CONSECUTIVE_READ_ERRORS = 6
        private const val MAX_MIC_RECOVERY_ATTEMPTS = 5
        const val MODE_ON_DEVICE_OFFLINE = "on_device_offline"
        const val MODE_SYSTEM_ONLINE_FALLBACK = "system_speech_service_online_fallback"
    }
}
