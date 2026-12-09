package com.zoni.jarvis.assistant.service

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import com.zoni.jarvis.assistant.audio.AssistantSpeechGate
import com.zoni.jarvis.assistant.audio.SpeechGateSource
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.sin

/**
 * Lightweight, loudspeaker-safe native Android TextToSpeech speaker for ZoniForegroundService.
 *
 * Used strictly for voice-only background responses (such as verified offline/local action
 * confirmations and stop acknowledgements) with ZERO notifications, ZERO popups,
 * and guaranteed completion callbacks even when the screen is OFF or LOCKED.
 */
class BackgroundVoiceSpeaker(
    private val context: Context,
    @Volatile private var speechGate: AssistantSpeechGate? = null
) {

    fun attachSpeechGate(gate: AssistantSpeechGate?) {
        speechGate = gate
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val audioManager: AudioManager? =
        context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

    @Volatile
    private var tts: TextToSpeech? = null

    @Volatile
    private var isInitialized: Boolean = false

    @Volatile
    private var isInitializing: Boolean = false

    @Volatile
    private var isReleased: Boolean = false

    @Volatile
    private var hasBengaliLocale: Boolean = false

    @Volatile
    private var activeLocaleTag: String = "bn-BD"

    private data class QueuedSpeakRequest(
        val text: String,
        val preferredLocale: Locale?,
        val timeoutMs: Long,
        val onPlaybackStarted: (() -> Unit)?,
        val onFinished: (Boolean, String) -> Unit
    )

    private var focusRequest: AudioFocusRequest? = null
    private val pendingStartCallbacks = ConcurrentHashMap<String, () -> Unit>()
    private val pendingCallbacks = ConcurrentHashMap<String, (Boolean, String) -> Unit>()
    private val pendingTimeouts = ConcurrentHashMap<String, Runnable>()
    private var queuedPendingSpeak: QueuedSpeakRequest? = null

    private val speechAttributes: AudioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    fun warmUp() {
        if (isReleased || isInitialized || isInitializing) return
        isInitializing = true
        mainHandler.post {
            if (isReleased) {
                isInitializing = false
                return@post
            }
            try {
                tts = TextToSpeech(context.applicationContext) { status ->
                    isInitializing = false
                    if (isReleased) {
                        shutdownInternal()
                        return@TextToSpeech
                    }
                    if (status == TextToSpeech.SUCCESS) {
                        isInitialized = true
                        configureEngine(Locale("bn", "BD"))
                        val pending = synchronized(this@BackgroundVoiceSpeaker) {
                            val p = queuedPendingSpeak
                            queuedPendingSpeak = null
                            p
                        }
                        if (pending != null) {
                            speakNowInternal(
                                text = pending.text,
                                preferredLocale = pending.preferredLocale,
                                onPlaybackStarted = pending.onPlaybackStarted,
                                onFinished = pending.onFinished,
                                timeoutMs = pending.timeoutMs
                            )
                        }
                    } else {
                        Log.w(TAG, "TextToSpeech initialization failed with status=$status")
                        isInitialized = false
                        val pending = synchronized(this@BackgroundVoiceSpeaker) {
                            val p = queuedPendingSpeak
                            queuedPendingSpeak = null
                            p
                        }
                        pending?.onFinished?.invoke(false, "tts_init_failed_$status")
                    }
                }
            } catch (e: Exception) {
                isInitializing = false
                Log.w(TAG, "TextToSpeech construction failed: ${e.message}")
                val pending = synchronized(this@BackgroundVoiceSpeaker) {
                    val p = queuedPendingSpeak
                    queuedPendingSpeak = null
                    p
                }
                pending?.onFinished?.invoke(false, "tts_constructor_error")
            }
        }
    }

    /**
     * Plays a subtle, soft dual-tone activation chime (~120ms) on Android's Assistant sonification
     * stream without blocking the caller or holding microphone focus. Safe on all Android versions.
     */
    fun playActivationChime() {
        if (isReleased) return
        Thread({
            var track: AudioTrack? = null
            var gateAcquired = false
            try {
                speechGate?.onLocalSpeechStarted(SpeechGateSource.CHIME, 140L)
                gateAcquired = speechGate != null
                val sampleRate = 24000
                val noteSamples = (sampleRate * 0.055).toInt() // 55ms per note -> 110ms total
                val totalSamples = noteSamples * 2
                val pcm = ShortArray(totalSamples)
                for (i in 0 until totalSamples) {
                    val inSecondNote = i >= noteSamples
                    val localIdx = if (inSecondNote) i - noteSamples else i
                    val freq = if (inSecondNote) 880.0 else 660.0
                    val progress = localIdx.toDouble() / noteSamples.toDouble()
                    val envelope = sin(PI * progress)
                    val sample = sin(2.0 * PI * freq * localIdx / sampleRate) * envelope * 0.18 * Short.MAX_VALUE
                    pcm[i] = sample.toInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
                }

                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                val format = AudioFormat.Builder()
                    .setSampleRate(sampleRate)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
                val bufBytes = maxOf(
                    totalSamples * 2,
                    AudioTrack.getMinBufferSize(
                        sampleRate,
                        AudioFormat.CHANNEL_OUT_MONO,
                        AudioFormat.ENCODING_PCM_16BIT
                    ).coerceAtLeast(totalSamples * 2)
                )
                track = AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(format)
                    .setBufferSizeInBytes(bufBytes)
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .build()
                track.write(pcm, 0, pcm.size)
                track.play()
                Thread.sleep(135L)
            } catch (e: Exception) {
                Log.d(TAG, "Activation chime skipped: ${e.message}")
            } finally {
                if (gateAcquired) {
                    speechGate?.onLocalSpeechFinished("activation_chime_done")
                }
                try {
                    track?.stop()
                } catch (_: Exception) {
                }
                try {
                    track?.release()
                } catch (_: Exception) {
                }
            }
        }, "zoni-wake-chime").apply {
            isDaemon = true
            start()
        }
    }

    /**
     * Speaks [text] through Android's Assistant speech audio stream (loudspeaker or connected
     * Bluetooth/wired headset) and invokes [onFinished] exactly once after speech ends or on
     * error/timeout, so callers never hang waiting for audio completion.
     */
    fun speak(
        text: String,
        preferredLocale: Locale? = Locale("bn", "BD"),
        timeoutMs: Long = DEFAULT_UTTERANCE_TIMEOUT_MS,
        onFinished: () -> Unit
    ) {
        speakWithStatus(
            text = text,
            preferredLocale = preferredLocale,
            timeoutMs = timeoutMs,
            onPlaybackStarted = null,
            onFinished = { _, _ -> onFinished() }
        )
    }

    /**
     * Speaks [text] and reports playback start (`onPlaybackStarted`) plus honest completion
     * (`played = true` only on verified `UtteranceProgressListener.onDone`, otherwise
     * `played = false` with reason).
     */
    fun speakWithStatus(
        text: String,
        preferredLocale: Locale? = Locale("bn", "BD"),
        timeoutMs: Long = DEFAULT_UTTERANCE_TIMEOUT_MS,
        onPlaybackStarted: (() -> Unit)? = null,
        source: SpeechGateSource = SpeechGateSource.LOCAL_TTS,
        onFinished: (played: Boolean, errorReason: String) -> Unit
    ) {
        val cleanText = text.trim()
        val invoked = AtomicBoolean(false)
        val gateAcquired = AtomicBoolean(false)
        val safeCallback: (Boolean, String) -> Unit = { played, reason ->
            if (invoked.compareAndSet(false, true)) {
                if (gateAcquired.compareAndSet(true, false)) {
                    speechGate?.onLocalSpeechFinished("bg_tts_${if (played) "done" else reason}")
                }
                abandonSpeechFocus()
                onFinished(played, reason)
            }
        }

        if (isReleased || cleanText.isEmpty()) {
            safeCallback(false, if (isReleased) "tts_released" else "empty_text")
            return
        }

        val estimatedDurationMs = (cleanText.length * 70L).coerceIn(800L, timeoutMs)
        if (speechGate != null && gateAcquired.compareAndSet(false, true)) {
            speechGate?.onLocalSpeechStarted(source, estimatedDurationMs)
        }

        if (!isInitialized) {
            synchronized(this) {
                queuedPendingSpeak?.onFinished?.invoke(false, "tts_superseded")
                queuedPendingSpeak = QueuedSpeakRequest(
                    text = cleanText,
                    preferredLocale = preferredLocale,
                    timeoutMs = timeoutMs,
                    onPlaybackStarted = onPlaybackStarted,
                    onFinished = safeCallback
                )
            }
            warmUp()
            // Guard against TTS engine never invoking OnInitListener on degraded devices
            mainHandler.postDelayed({
                val stillQueued = synchronized(this) {
                    if (queuedPendingSpeak?.onFinished === safeCallback) {
                        queuedPendingSpeak = null
                        true
                    } else {
                        false
                    }
                }
                if (stillQueued) {
                    Log.w(TAG, "TTS init timeout reached; proceeding without blocking command mode.")
                    safeCallback(false, "tts_init_timeout")
                }
            }, timeoutMs.coerceAtMost(INIT_TIMEOUT_MS))
            return
        }

        speakNowInternal(cleanText, preferredLocale, onPlaybackStarted, safeCallback, timeoutMs)
    }

    fun stop() {
        synchronized(this) {
            queuedPendingSpeak = null
        }
        pendingStartCallbacks.clear()
        val callbacks = pendingCallbacks.values.toList()
        pendingCallbacks.clear()
        pendingTimeouts.values.forEach { mainHandler.removeCallbacks(it) }
        pendingTimeouts.clear()
        try {
            tts?.stop()
        } catch (_: Exception) {
        }
        abandonSpeechFocus()
        callbacks.forEach { cb ->
            try {
                cb.invoke(false, "tts_stopped")
            } catch (_: Exception) {
            }
        }
    }

    fun release() {
        isReleased = true
        stop()
        shutdownInternal()
    }

    private fun shutdownInternal() {
        val engine = tts
        tts = null
        isInitialized = false
        isInitializing = false
        if (engine != null) {
            try {
                engine.stop()
            } catch (_: Exception) {
            }
            try {
                engine.shutdown()
            } catch (_: Exception) {
            }
        }
    }

    private fun configureEngine(preferredLocale: Locale?) {
        val engine = tts ?: return
        try {
            engine.setAudioAttributes(speechAttributes)
            engine.setSpeechRate(1.02f)
            engine.setPitch(1.02f)
            selectBestLanguage(engine, preferredLocale)
            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {
                    if (utteranceId == null) return
                    val startCb = pendingStartCallbacks.remove(utteranceId)
                    if (startCb != null) {
                        mainHandler.post { startCb.invoke() }
                    }
                }

                override fun onDone(utteranceId: String?) {
                    completeUtterance(utteranceId, played = true, errorReason = "")
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    completeUtterance(utteranceId, played = false, errorReason = "tts_error")
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    Log.w(TAG, "TTS utterance error code=$errorCode id=$utteranceId")
                    completeUtterance(utteranceId, played = false, errorReason = "tts_error_$errorCode")
                }
            })
        } catch (e: Exception) {
            Log.w(TAG, "TTS configuration warning: ${e.message}")
        }
    }

    private fun selectBestLanguage(engine: TextToSpeech, preferred: Locale?) {
        val candidates = buildList {
            if (preferred != null) add(preferred)
            add(Locale("bn", "BD"))
            add(Locale("bn", "IN"))
            add(Locale("bn"))
            add(Locale.getDefault())
        }
        for (loc in candidates) {
            try {
                val res = engine.isLanguageAvailable(loc)
                if (res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED) {
                    engine.language = loc
                    hasBengaliLocale = loc.language.equals("bn", ignoreCase = true)
                    activeLocaleTag = loc.toLanguageTag()
                    return
                }
            } catch (_: Exception) {
            }
        }
        hasBengaliLocale = false
        activeLocaleTag = Locale.getDefault().toLanguageTag()
    }

    private fun speakNowInternal(
        text: String,
        preferredLocale: Locale?,
        onPlaybackStarted: (() -> Unit)?,
        onFinished: (Boolean, String) -> Unit,
        timeoutMs: Long = DEFAULT_UTTERANCE_TIMEOUT_MS
    ) {
        val engine = tts
        if (engine == null || !isInitialized || isReleased) {
            onFinished(false, "tts_not_initialized")
            return
        }

        val utteranceId = "zoni_bg_${UUID.randomUUID().toString().take(8)}"
        pendingCallbacks[utteranceId] = onFinished
        if (onPlaybackStarted != null) {
            pendingStartCallbacks[utteranceId] = onPlaybackStarted
        }

        val timeoutRunnable = Runnable {
            Log.w(TAG, "TTS utterance timed out after ${timeoutMs}ms (id=$utteranceId)")
            completeUtterance(utteranceId, played = false, errorReason = "tts_timeout")
        }
        pendingTimeouts[utteranceId] = timeoutRunnable
        mainHandler.postDelayed(timeoutRunnable, timeoutMs)

        try {
            requestSpeechFocus()
            if (preferredLocale != null) {
                selectBestLanguage(engine, preferredLocale)
            }
            val streamVol = try { audioManager?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: -1 } catch (_: Exception) { -1 }
            val maxVol = try { audioManager?.getStreamMaxVolume(AudioManager.STREAM_MUSIC) ?: -1 } catch (_: Exception) { -1 }
            Log.i(TAG, "Speaking utterance id=$utteranceId locale=$activeLocaleTag hasBn=$hasBengaliLocale musicVol=$streamVol/$maxVol")
            val params = Bundle().apply {
                putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
            }
            val result = engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
            if (result != TextToSpeech.SUCCESS) {
                Log.w(TAG, "TTS speak returned error status=$result")
                completeUtterance(utteranceId, played = false, errorReason = "tts_speak_failed_$result")
            }
        } catch (e: Exception) {
            Log.w(TAG, "TTS speak exception: ${e.message}")
            completeUtterance(utteranceId, played = false, errorReason = "tts_speak_exception")
        }
    }

    private fun completeUtterance(utteranceId: String?, played: Boolean, errorReason: String) {
        if (utteranceId == null) return
        pendingStartCallbacks.remove(utteranceId)
        pendingTimeouts.remove(utteranceId)?.let { mainHandler.removeCallbacks(it) }
        val cb = pendingCallbacks.remove(utteranceId)
        if (cb != null) {
            mainHandler.post { cb.invoke(played, errorReason) }
        }
    }

    private fun requestSpeechFocus() {
        val am = audioManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(speechAttributes)
                    .setAcceptsDelayedFocusGain(false)
                    .setOnAudioFocusChangeListener { }
                    .build()
                focusRequest = req
                am.requestAudioFocus(req)
            }
        } catch (_: Exception) {
        }
    }

    private fun abandonSpeechFocus() {
        val am = audioManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                focusRequest?.let { am.abandonAudioFocusRequest(it) }
                focusRequest = null
            }
        } catch (_: Exception) {
        }
    }

    companion object {
        private const val TAG = "BackgroundVoiceSpeaker"
        private const val INIT_TIMEOUT_MS = 2200L
        private const val DEFAULT_UTTERANCE_TIMEOUT_MS = 4500L

        fun localizedWakeGreeting(languageCode: String): Pair<String, Locale> {
            val clean = languageCode.trim().lowercase(Locale.US)
            return when {
                clean.startsWith("bn") -> "হ্যাঁ বলো, শুনছি।" to Locale("bn", "BD")
                clean.startsWith("hi") -> "हाँ, बताइए" to Locale("hi", "IN")
                else -> "Yes, tell me" to Locale.US
            }
        }
    }
}
