package com.zoni.jarvis.assistant.service

import android.Manifest
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.zoni.jarvis.assistant.R
import com.zoni.jarvis.assistant.ZoniApplication
import com.zoni.jarvis.assistant.audio.AssistantSpeechGate
import com.zoni.jarvis.assistant.audio.AssistantSpeechGateConfig
import com.zoni.jarvis.assistant.audio.LiveAudioEngine
import com.zoni.jarvis.assistant.audio.ResponseSpeedPreset
import com.zoni.jarvis.assistant.audio.SpeechGateSource
import com.zoni.jarvis.assistant.audio.SpeechGateState
import com.zoni.jarvis.assistant.audio.estimatePcm16Base64DurationMs
import com.zoni.jarvis.assistant.data.ZoniPreferences
import com.zoni.jarvis.assistant.db.ExtractedMemoryFact
import com.zoni.jarvis.assistant.db.LocalMemoryLogic
import com.zoni.jarvis.assistant.domain.ActionType
import com.zoni.jarvis.assistant.domain.BengaliDateTimeEngine
import com.zoni.jarvis.assistant.domain.CommandDispatcher
import com.zoni.jarvis.assistant.domain.LocalCommandRouter
import com.zoni.jarvis.assistant.domain.LocalRouteDecisionKind
import com.zoni.jarvis.assistant.domain.MobileAssistantEngine
import com.zoni.jarvis.assistant.domain.SupportedLanguage
import com.zoni.jarvis.assistant.domain.VoiceCommand
import com.zoni.jarvis.assistant.domain.WsConnectionStatus
import com.zoni.jarvis.assistant.hardware.AndroidHardwareController
import com.zoni.jarvis.assistant.network.LiveServerEvent
import com.zoni.jarvis.assistant.network.NetworkQualityMonitor
import com.zoni.jarvis.assistant.network.NetworkQualityState
import com.zoni.jarvis.assistant.network.ZoniLiveSessionClient
import com.zoni.jarvis.assistant.ui.MainActivity
import com.zoni.jarvis.assistant.wakeword.VoiceLifecycleState
import com.zoni.jarvis.assistant.wakeword.WakeDiagnosticLogger
import com.zoni.jarvis.assistant.wakeword.WakeDiagnosticStage
import com.zoni.jarvis.assistant.wakeword.WakeWordConfig
import com.zoni.jarvis.assistant.wakeword.WakeWordDetectionEvent
import com.zoni.jarvis.assistant.wakeword.WakeWordLifecycleGuard
import com.zoni.jarvis.assistant.wakeword.WakeWordStatusSnapshot
import com.zoni.jarvis.assistant.wakeword.ZoniWakeWordEngine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/**
 * Single Unified Android Microphone Foreground Service (`foregroundServiceType="microphone"`).
 *
 * Implements Zoni AI's complete Android 14–16 compliant Background Voice Assistant lifecycle:
 * 1. On-device Wake-Word Listening for the configured wake phrase while Screen is On, Off, or Locked.
 * 2. Direct activation into Background Continuous Command Mode — ZERO wake notifications,
 *    ZERO screen popups, ZERO automatic opening of MainActivity / Dashboard / WebView.
 * 3. Background Continuous Command Mode powered by native `LiveAudioEngine` + `ZoniLiveSessionClient`
 *    (Gemini Live) + existing `CommandDispatcher` / `LocalCommandRouter` / `DeviceActionExecutor`.
 * 4. Keeps listening across consecutive commands until the user says "ধন্যবাদ জোনি" or
 *    "Stop Listening" (or taps STOP LISTENING in the mandatory foreground service notification).
 * 5. Cleanly yields microphone ownership whenever the user opens the foreground UI and manually
 *    starts a foreground voice session, then resumes wake-word listening afterward.
 */
class ZoniForegroundService : Service() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val serviceHandler = Handler(Looper.getMainLooper())

    private lateinit var preferences: ZoniPreferences
    private lateinit var hardwareController: AndroidHardwareController
    private var wakeWordEngine: ZoniWakeWordEngine? = null
    private var voiceSpeaker: BackgroundVoiceSpeaker? = null
    private var liveAudioEngine: LiveAudioEngine? = null
    private var liveClient: ZoniLiveSessionClient? = null
    private var networkMonitor: NetworkQualityMonitor? = null

    private val commandDispatcher = CommandDispatcher()
    private val localCommandRouter = LocalCommandRouter(commandDispatcher = commandDispatcher)

    private var wakeLock: PowerManager.WakeLock? = null
    private var wakeLockRenewRunnable: Runnable? = null
    private var connectTimeoutRunnable: Runnable? = null
    private var commandNoSpeechTimeoutRunnable: Runnable? = null
    private var speechGateTickRunnable: Runnable? = null
    private var pendingCommandDebounceJob: Job? = null

    private val speechGate: AssistantSpeechGate = AssistantSpeechGate(
        initialConfig = AssistantSpeechGateConfig(),
        onMicPausedForSpeech = {
            cancelCommandNoSpeechTimeout()
            liveClient?.sendAudioStreamEnd()
        },
        onMicReopened = {
            serviceHandler.post {
                if (isServiceRunning && backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                    updateSnapshot(
                        listening = false,
                        backgroundCommandMode = true,
                        commandMicrophoneReady = true,
                        geminiConnected = liveClient?.isConnected() == true,
                        voiceState = VoiceLifecycleState.LISTENING
                    )
                    if (pendingInitialWakeCommand.isBlank()) {
                        scheduleCommandNoSpeechTimeout()
                    }
                }
            }
        }
    )

    private val turnUserTranscripts = ConcurrentHashMap<Int, String>()
    private val turnAssistantTranscripts = ConcurrentHashMap<Int, String>()

    @Volatile
    private var backgroundMode: BackgroundAssistantMode = BackgroundAssistantMode.STOPPED

    @Volatile
    private var lastAcceptedWakeAtMs: Long = 0L

    @Volatile
    private var pendingBackgroundMicStart: Boolean = false

    @Volatile
    private var pendingInitialWakeCommand: String = ""

    @Volatile
    private var suppressedGeminiAudioTurnId: Int = -1

    @Volatile
    private var lastHandledStopAtMs: Long = 0L

    @Volatile
    private var activeBackgroundConversationId: String = ""

    @Volatile
    private var currentDiagnosticStage: WakeDiagnosticStage = WakeDiagnosticStage.IDLE

    private fun logDiagnostic(stage: WakeDiagnosticStage, detail: String = "", isError: Boolean = false) {
        currentDiagnosticStage = stage
        WakeDiagnosticLogger.log(stage, detail, isError)
        val cur = _statusFlow.value
        if (cur.diagnosticStage != stage.name) {
            _statusFlow.value = cur.copy(diagnosticStage = stage.name)
        }
    }

    private fun syncEngineTelemetryToSnapshot() {
        val engine = wakeWordEngine ?: return
        val cur = _statusFlow.value
        val nextTranscript = engine.lastRecognizedTranscript.ifBlank { cur.lastRecognizedTranscript }
        _statusFlow.value = cur.copy(
            wakeMicrophoneStatus = engine.wakeMicrophoneStatus,
            acousticDetectionStatus = engine.acousticDetectionStatus,
            speechRecognitionStatus = engine.speechRecognitionStatus,
            lastRecognizedTranscript = nextTranscript,
            wakeWordMatchStatus = engine.wakeWordMatchStatus
        )
    }

    override fun onCreate() {
        super.onCreate()
        val zoniApp = application as? ZoniApplication
        preferences = zoniApp?.preferences ?: ZoniPreferences(applicationContext)
        hardwareController = zoniApp?.hardwareController ?: AndroidHardwareController(applicationContext)

        wakeWordEngine = ZoniWakeWordEngine(
            context = applicationContext,
            speakerProfileProvider = {
                preferences.getSpeakerVoiceprintSync() to preferences.getSpeakerVerificationConfigSync()
            }
        ).also { engine ->
            engine.setDiagnosticStageListener { stage, _ ->
                currentDiagnosticStage = stage
                val cur = _statusFlow.value
                if (cur.diagnosticStage != stage.name) {
                    _statusFlow.value = cur.copy(diagnosticStage = stage.name)
                }
            }
            engine.setTelemetryListener {
                syncEngineTelemetryToSnapshot()
            }
            engine.setStateChangeListener { listening, recovering, detail ->
                if (backgroundMode != BackgroundAssistantMode.WAKE_WORD_LISTENING) return@setStateChangeListener
                if (listening) {
                    val activeCfg = engine.activeConfig
                    val phrase = activeCfg.wakePhrase.ifBlank { preferences.getWakePhraseSync() }
                    updateSnapshot(
                        wakeWordEnabled = true,
                        backgroundServiceRunning = true,
                        listening = true,
                        backgroundCommandMode = false,
                        commandMicrophoneReady = false,
                        geminiConnected = false,
                        wakePhrase = phrase,
                        voiceState = VoiceLifecycleState.WAKE_WORD_LISTENING,
                        diagnosticStage = WakeDiagnosticStage.ACOUSTIC_LISTENING.name,
                        lastError = ""
                    )
                    updateNotificationIfForeground(buildWakeListeningNotificationText(phrase))
                } else if (recovering) {
                    updateSnapshot(
                        wakeWordEnabled = true,
                        backgroundServiceRunning = true,
                        listening = false,
                        backgroundCommandMode = false,
                        commandMicrophoneReady = false,
                        voiceState = VoiceLifecycleState.RECONNECTING,
                        diagnosticStage = WakeDiagnosticStage.RECONNECTING.name,
                        lastError = detail
                    )
                }
            }
        }

        syncSpeechGateFromPreferences()

        voiceSpeaker = BackgroundVoiceSpeaker(applicationContext, speechGate).also { it.warmUp() }

        liveAudioEngine = LiveAudioEngine(
            context = applicationContext,
            preferSpeakerAssistantUsage = true,
            speechGate = speechGate,
            onAudioFocusLost = {
                Log.i(TAG, "Audio focus lost during background command mode; yielding mic cleanly.")
                serviceHandler.post {
                    if (isInBackgroundCommandLifecycle()) {
                        exitBackgroundCommandModeToWakeWord(reason = "audio_focus_lost")
                    }
                }
            }
        )

        liveClient = ZoniLiveSessionClient { event ->
            handleBackgroundLiveEvent(event)
        }

        networkMonitor = NetworkQualityMonitor(applicationContext) { quality ->
            liveClient?.updateNetworkQuality(quality)
        }.also {
            it.start()
            liveClient?.updateNetworkQuality(it.currentQuality)
        }

        isServiceRunning = true
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action ?: ACTION_START
        Log.i(TAG, "onStartCommand action=$action mode=$backgroundMode")

        when (action) {
            ACTION_STOP -> {
                stopAllAndShutdown(
                    disablePersistedPreference = intent?.getBooleanExtra(EXTRA_DISABLE_PREF, true) ?: true
                )
                return START_NOT_STICKY
            }

            ACTION_INTERRUPT_SPEECH -> {
                // Physical non-voice interrupt from the foreground notification STOP SPEECH button:
                // flush all playback immediately and reopen the microphone right away.
                voiceSpeaker?.stop()
                liveAudioEngine?.stopAllPlayback()
                speechGate.onPhysicalInterrupt("notification_stop")
                liveClient?.sendInterrupt()
                if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                    updateSnapshot(
                        listening = false,
                        backgroundCommandMode = true,
                        commandMicrophoneReady = true,
                        geminiConnected = liveClient?.isConnected() == true,
                        voiceState = VoiceLifecycleState.LISTENING
                    )
                    scheduleCommandNoSpeechTimeout()
                }
                return START_STICKY
            }

            ACTION_PAUSE_WAKE_WORD -> {
                val reasonState = VoiceLifecycleState.fromString(intent?.getStringExtra(EXTRA_VOICE_STATE))
                val transition = BackgroundCommandPolicy.reduce(
                    backgroundMode,
                    BackgroundAssistantEvent.ForegroundVoiceStarted
                )
                backgroundMode = transition.nextMode
                isBackgroundLifecycleActive = false
                isForegroundVoicePaused = true
                if (transition.shouldStopBackgroundLive) {
                    teardownBackgroundLiveAndAudio()
                }
                wakeWordEngine?.pauseForConversation()
                releaseWakeLock()
                updateSnapshot(
                    listening = false,
                    backgroundCommandMode = false,
                    commandMicrophoneReady = false,
                    geminiConnected = false,
                    voiceState = if (reasonState == VoiceLifecycleState.IDLE) VoiceLifecycleState.ACTIVATING else reasonState,
                    lastError = ""
                )
                updateNotificationIfForeground("Zoni AI সক্রিয় — ভয়েস সেশন চলছে (STOP চাপুন বন্ধ করতে)")
                return START_STICKY
            }

            ACTION_RESUME_WAKE_WORD -> {
                val wakeEnabled = preferences.isWakeWordEnabledSync()
                val bgEnabled = preferences.isBackgroundListeningEnabledSync()
                if (!wakeEnabled && !bgEnabled) {
                    stopAllAndShutdown(disablePersistedPreference = false)
                    return START_NOT_STICKY
                }
                if (!hasMicPermission(this)) {
                    reportErrorAndStop("Microphone permission (RECORD_AUDIO) is missing.")
                    return START_NOT_STICKY
                }
                // If already actively executing background command mode or already listening for the
                // exact same wake phrase, do not interrupt or restart the detector on passive resume.
                if (isInBackgroundCommandLifecycle()) {
                    return START_STICKY
                }
                val phrase = preferences.getWakePhraseSync()
                val activeCfg = wakeWordEngine?.activeConfig
                if (backgroundMode == BackgroundAssistantMode.WAKE_WORD_LISTENING &&
                    _statusFlow.value.listening &&
                    isInForeground &&
                    activeCfg != null &&
                    activeCfg.wakePhrase.equals(phrase, ignoreCase = true)
                ) {
                    return START_STICKY
                }
                val ready = if (isInForeground) {
                    updateNotificationIfForeground("Zoni AI Wake Word সক্রিয় — \"$phrase\" বলুন (মাইক্রোফোন শুনছে)")
                    true
                } else {
                    promoteToMicrophoneForeground("Zoni AI Wake Word সক্রিয় — \"$phrase\" বলুন (মাইক্রোফোন শুনছে)")
                }
                if (ready) {
                    startWakeWordDetectorInternal(phrase)
                }
                return START_STICKY
            }

            ACTION_UPDATE_VOICE_STATE -> {
                val newState = VoiceLifecycleState.fromString(intent?.getStringExtra(EXTRA_VOICE_STATE))
                // Never allow passive WebView IDLE/DISABLED/ERROR updates (e.g. Gemini WS errors)
                // to overwrite active native wake-word listening, recovery, or background command mode.
                val isWakeArmedOrListening = backgroundMode == BackgroundAssistantMode.WAKE_WORD_LISTENING &&
                    (_statusFlow.value.listening || _statusFlow.value.voiceState == VoiceLifecycleState.RECONNECTING)
                if ((isInBackgroundCommandLifecycle() || isWakeArmedOrListening) &&
                    (newState == VoiceLifecycleState.IDLE ||
                        newState == VoiceLifecycleState.DISABLED ||
                        newState == VoiceLifecycleState.ERROR)
                ) {
                    return START_STICKY
                }
                val cur = _statusFlow.value
                _statusFlow.value = cur.copy(voiceState = newState)
                return START_STICKY
            }

            ACTION_START_WAKE_WORD -> {
                if (!hasMicPermission(this)) {
                    reportErrorAndStop("Microphone permission (RECORD_AUDIO) is required to start background wake-word listening.")
                    return START_NOT_STICKY
                }
                val phrase = intent?.getStringExtra(EXTRA_WAKE_PHRASE)?.trim()?.ifBlank { null }
                    ?: preferences.getWakePhraseSync()
                val forceRestart = intent?.getBooleanExtra(EXTRA_FORCE_RESTART, false) ?: false

                preferences.setWakeWordEnabledSync(true)
                preferences.setBackgroundListeningEnabledSync(true)
                preferences.setWakePhraseSync(phrase)

                // Idempotent fast-path: only skip restart if phrase matches active detector
                // and caller did not explicitly request a restart.
                val activeCfg = wakeWordEngine?.activeConfig
                if (!forceRestart &&
                    backgroundMode == BackgroundAssistantMode.WAKE_WORD_LISTENING &&
                    _statusFlow.value.listening &&
                    isInForeground &&
                    activeCfg != null &&
                    activeCfg.wakePhrase.equals(phrase, ignoreCase = true)
                ) {
                    return START_STICKY
                }
                if (!forceRestart && isInBackgroundCommandLifecycle()) {
                    return START_STICKY
                }

                teardownBackgroundLiveAndAudio()
                val notifText = "Zoni AI Wake Word সক্রিয় — \"$phrase\" বলুন (মাইক্রোফোন চালু আছে)"
                val ready = if (isInForeground) {
                    updateNotificationIfForeground(notifText)
                    true
                } else {
                    promoteToMicrophoneForeground(notifText)
                }
                if (!ready) {
                    return START_NOT_STICKY
                }
                startWakeWordDetectorInternal(phrase)
                return START_STICKY
            }

            ACTION_ACTIVATE_BACKGROUND_COMMAND -> {
                if (!hasMicPermission(this)) {
                    reportErrorAndStop("Microphone permission (RECORD_AUDIO) is required for background command mode.")
                    return START_NOT_STICKY
                }
                val sourceLabel = intent?.getStringExtra(EXTRA_ACTIVATION_SOURCE)?.ifBlank { "volume_button" }
                    ?: "volume_button"
                val ready = if (isInForeground) {
                    updateNotificationIfForeground("Zoni কমান্ড মোড চালু হচ্ছে ($sourceLabel) — বলুন...")
                    true
                } else {
                    promoteToMicrophoneForeground("Zoni কমান্ড মোড চালু হচ্ছে ($sourceLabel) — বলুন...")
                }
                if (!ready) {
                    return START_NOT_STICKY
                }
                if (isInBackgroundCommandLifecycle() && _statusFlow.value.commandMicrophoneReady) {
                    Log.i(TAG, "Background command mode already active (source=$sourceLabel).")
                    return START_STICKY
                }
                // Transition directly into Background Continuous Command Mode WITHOUT opening MainActivity/Dashboard
                wakeWordEngine?.pauseForConversation()
                val nowMs = System.currentTimeMillis()
                lastAcceptedWakeAtMs = nowMs
                backgroundMode = BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE
                isBackgroundLifecycleActive = true
                isForegroundVoicePaused = false
                activeBackgroundConversationId = "bg_vol_${nowMs}_${java.util.UUID.randomUUID().toString().take(6)}"
                pendingInitialWakeCommand = ""
                suppressedGeminiAudioTurnId = -1
                turnUserTranscripts.clear()
                turnAssistantTranscripts.clear()
                localCommandRouter.resetDeduplication()
                acquirePartialWakeLock()

                logDiagnostic(WakeDiagnosticStage.BACKGROUND_ACTIVATION, "source=$sourceLabel")
                updateSnapshot(
                    listening = false,
                    backgroundCommandMode = false,
                    commandMicrophoneReady = false,
                    geminiConnected = liveClient?.isConnected() == true,
                    voiceState = VoiceLifecycleState.ACTIVATING,
                    diagnosticStage = WakeDiagnosticStage.BACKGROUND_ACTIVATION.name,
                    assistantActivationStatus = "SUCCESS",
                    lastError = ""
                )
                val userSettings = preferences.getUserSettingsSync()
                val apiKey = preferences.getGeminiApiKey()
                liveAudioEngine?.isVoiceMuted = userSettings.voiceMuted
                activateBackgroundCommandMode(apiKey = apiKey)
                return START_STICKY
            }

            else -> {
                // Standard ACTION_START for manual foreground Live Voice session
                if (!hasMicPermission(this)) {
                    reportErrorAndStop("Microphone permission (RECORD_AUDIO) is required for live voice service.")
                    return START_NOT_STICKY
                }
                val statusText = intent?.getStringExtra(EXTRA_STATUS_TEXT)
                    ?: "Zoni AI Live Voice Link সক্রিয় আছে — কথা বলার জন্য প্রস্তুত"
                backgroundMode = BackgroundAssistantMode.PAUSED_FOR_FOREGROUND_APP
                isBackgroundLifecycleActive = false
                isForegroundVoicePaused = true
                teardownBackgroundLiveAndAudio()
                wakeWordEngine?.pauseForConversation()
                releaseWakeLock()
                if (!promoteToMicrophoneForeground(statusText)) {
                    isForegroundVoicePaused = false
                    return START_NOT_STICKY
                }
                updateSnapshot(
                    backgroundServiceRunning = true,
                    listening = false,
                    backgroundCommandMode = false,
                    commandMicrophoneReady = false,
                    geminiConnected = false,
                    voiceState = VoiceLifecycleState.LISTENING,
                    lastError = ""
                )
                return START_STICKY
            }
        }
    }

    private fun isInBackgroundCommandLifecycle(): Boolean =
        backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE

    private fun buildWakeListeningNotificationText(phrase: String): String {
        val isOnDevice = wakeWordEngine?.currentRecognitionMode == ZoniWakeWordEngine.MODE_ON_DEVICE_OFFLINE
        return when (preferences.getUserSettingsSync().activeLanguage) {
            SupportedLanguage.ENGLISH -> {
                val modeSuffix = if (isOnDevice) "on-device" else "microphone"
                "Listening for 'Hey $phrase' / 'Zoni' ($modeSuffix)"
            }
            SupportedLanguage.HINDI -> {
                val modeSuffix = if (isOnDevice) "ऑन-डिवाइस" else "माइक्रोफ़ोन"
                "'Hey $phrase' / 'Zoni' सुन रहा है ($modeSuffix)"
            }
            SupportedLanguage.BENGALI -> {
                val modeSuffix = if (isOnDevice) "অন-ডিভাইস শুনছে" else "মাইক্রোফোন শুনছে"
                "Listening for 'Hey $phrase' — \"$phrase\" / \"জনি\" / \"Zoni\" বলুন ($modeSuffix)"
            }
        }
    }

    private fun startWakeWordDetectorInternal(phrase: String) {
        cancelConnectTimeout()
        teardownBackgroundLiveAndAudio()
        backgroundMode = BackgroundAssistantMode.WAKE_WORD_LISTENING
        isBackgroundLifecycleActive = false
        isForegroundVoicePaused = false
        acquirePartialWakeLock()

        logDiagnostic(
            WakeDiagnosticStage.WAKE_SERVICE_RUNNING,
            "phrase=$phrase"
        )

        val cfg = WakeWordConfig(wakePhrase = phrase)
        val started = wakeWordEngine?.start(
            config = cfg,
            onDetected = { event -> handleWakeWordDetected(event) },
            onError = { err ->
                Log.w(TAG, "WakeWordEngine error: $err")
                logDiagnostic(WakeDiagnosticStage.ERROR, "reason=wake_engine_error", isError = true)
                updateSnapshot(
                    listening = false,
                    backgroundCommandMode = false,
                    commandMicrophoneReady = false,
                    geminiConnected = false,
                    voiceState = VoiceLifecycleState.ERROR,
                    diagnosticStage = WakeDiagnosticStage.ERROR.name,
                    lastError = err
                )
            }
        ) ?: false

        if (started) {
            val activelyListening = wakeWordEngine?.isListening?.value == true
            if (activelyListening) {
                updateSnapshot(
                    wakeWordEnabled = true,
                    backgroundServiceRunning = true,
                    listening = true,
                    backgroundCommandMode = false,
                    commandMicrophoneReady = false,
                    commandMicrophoneStatus = "STANDBY",
                    geminiConnected = false,
                    geminiLiveStatus = "STANDBY",
                    wakePhrase = phrase,
                    voiceState = VoiceLifecycleState.WAKE_WORD_LISTENING,
                    diagnosticStage = WakeDiagnosticStage.ACOUSTIC_LISTENING.name,
                    lastError = ""
                )
                updateNotificationIfForeground(buildWakeListeningNotificationText(phrase))
            } else {
                // Hardware probe (~120ms) or recovery loop is running; stay armed without showing a false error
                updateSnapshot(
                    wakeWordEnabled = true,
                    backgroundServiceRunning = true,
                    listening = false,
                    backgroundCommandMode = false,
                    commandMicrophoneReady = false,
                    commandMicrophoneStatus = "STANDBY",
                    geminiConnected = false,
                    geminiLiveStatus = "STANDBY",
                    wakePhrase = phrase,
                    voiceState = VoiceLifecycleState.RECONNECTING,
                    diagnosticStage = WakeDiagnosticStage.WAKE_SERVICE_RUNNING.name,
                    lastError = _statusFlow.value.lastError
                )
            }
        } else {
            backgroundMode = BackgroundAssistantMode.STOPPED
            isBackgroundLifecycleActive = false
            releaseWakeLock()
            val reason = _statusFlow.value.lastError.ifBlank {
                "Could not initialize on-device microphone detector for \"$phrase\". Tap Retry or grant Microphone permission."
            }
            logDiagnostic(WakeDiagnosticStage.ERROR, "reason=detector_start_failed", isError = true)
            updateSnapshot(
                backgroundServiceRunning = true,
                listening = false,
                backgroundCommandMode = false,
                commandMicrophoneReady = false,
                geminiConnected = false,
                wakePhrase = phrase,
                voiceState = VoiceLifecycleState.ERROR,
                diagnosticStage = WakeDiagnosticStage.ERROR.name,
                lastError = reason
            )
        }
    }

    /**
     * Triggered when on-device Wake Word is detected.
     *
     * Transitions directly into Continuous Command Mode inside this Foreground Service:
     * - NEVER posts a wake response notification or screen popup.
     * - NEVER launches MainActivity, Dashboard, or WebView.
     * - NEVER claims COMMAND MODE ACTIVE until the command microphone is actually ready.
     */
    @Synchronized
    private fun handleWakeWordDetected(event: WakeWordDetectionEvent) {
        val currentState = _statusFlow.value.voiceState
        val nowMs = System.currentTimeMillis()
        if (!WakeWordLifecycleGuard.shouldAcceptWakeTrigger(currentState, lastAcceptedWakeAtMs, nowMs)) {
            logDiagnostic(
                WakeDiagnosticStage.WAKE_WORD_REJECTED,
                "reason=lifecycle_guard_rejected state=${currentState.name}"
            )
            return
        }
        val transition = BackgroundCommandPolicy.reduce(
            backgroundMode,
            BackgroundAssistantEvent.WakeWordDetected(event.remainingCommand)
        )
        if (transition.nextMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
            logDiagnostic(
                WakeDiagnosticStage.WAKE_WORD_REJECTED,
                "reason=policy_rejected mode=${backgroundMode.name}"
            )
            return
        }

        lastAcceptedWakeAtMs = nowMs
        backgroundMode = transition.nextMode
        isBackgroundLifecycleActive = true
        activeBackgroundConversationId = "bg_conv_${nowMs}_${java.util.UUID.randomUUID().toString().take(6)}"
        pendingInitialWakeCommand = event.remainingCommand.trim()
        suppressedGeminiAudioTurnId = -1
        turnUserTranscripts.clear()
        turnAssistantTranscripts.clear()
        localCommandRouter.resetDeduplication()

        // Guarantee passive wake detector releases mic BEFORE chime/greeting/command capture starts
        wakeWordEngine?.pauseForConversation()

        // Keep partial CPU wake lock active throughout hands-free activation & command execution
        // so Screen Off / Locked operation remains responsive.
        acquirePartialWakeLock()

        logDiagnostic(
            WakeDiagnosticStage.BACKGROUND_ACTIVATION,
            "phrase=${event.wakePhrase} variant=${event.matchedVariant} conf=${String.format(Locale.US, "%.2f", event.confidence)}"
        )
        updateSnapshot(
            listening = false,
            backgroundCommandMode = false,
            commandMicrophoneReady = false,
            geminiConnected = liveClient?.isConnected() == true,
            voiceState = VoiceLifecycleState.WAKE_WORD_DETECTED,
            diagnosticStage = WakeDiagnosticStage.BACKGROUND_ACTIVATION.name,
            lastDetectedAtMs = event.detectedAtMs,
            lastConfidence = event.confidence,
            lastVerificationLatencyMs = event.verificationLatencyMs,
            lastError = "",
            wakeWordMatchStatus = "MATCHED",
            assistantActivationStatus = "SUCCESS",
            commandMicrophoneStatus = "STANDBY"
        )
        // Notify any already-open UI passively; NEVER trigger WebView mic capture or launch MainActivity
        _wakeWordEvents.tryEmit(event.copy(handledInBackgroundService = true))

        updateSnapshot(
            listening = false,
            backgroundCommandMode = false,
            commandMicrophoneReady = false,
            voiceState = VoiceLifecycleState.ACTIVATING,
            diagnosticStage = WakeDiagnosticStage.BACKGROUND_ACTIVATION.name,
            assistantActivationStatus = "SUCCESS"
        )
        updateNotificationIfForeground("Johnny Activated! — কমান্ডের জন্য প্রস্তুত হচ্ছে...")

        val userSettings = preferences.getUserSettingsSync()
        val apiKey = preferences.getGeminiApiKey()
        liveAudioEngine?.isVoiceMuted = userSettings.voiceMuted

        if (!userSettings.voiceMuted) {
            voiceSpeaker?.playActivationChime()
        }

        // If user already spoke an inline command (e.g., "Hey Johnny, what time is it?"),
        // execute it directly without asking them to repeat.
        if (pendingInitialWakeCommand.isNotBlank()) {
            activateBackgroundCommandMode(apiKey = apiKey)
            return
        }

        // Otherwise speak localized greeting ("হ্যাঁ বলো" / "Yes, tell me" / "हाँ, बताइए")
        // and wait for REAL UtteranceProgressListener.onDone before opening the command mic.
        speakLocalizedGreetingThenActivate(apiKey = apiKey, language = userSettings.activeLanguage, muted = userSettings.voiceMuted)
    }

    private fun speakLocalizedGreetingThenActivate(
        apiKey: String,
        language: SupportedLanguage,
        muted: Boolean
    ) {
        if (!isServiceRunning || backgroundMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) return
        val speaker = voiceSpeaker
        if (speaker == null || muted) {
            activateBackgroundCommandMode(apiKey = apiKey)
            return
        }

        val (greetingText, greetingLocale) = BackgroundVoiceSpeaker.localizedWakeGreeting(language.code)
        logDiagnostic(WakeDiagnosticStage.GREETING_STARTED, "lang=${language.code}")
        updateSnapshot(
            listening = false,
            backgroundCommandMode = false,
            commandMicrophoneReady = false,
            voiceState = VoiceLifecycleState.GREETING,
            diagnosticStage = WakeDiagnosticStage.GREETING_STARTED.name
        )
        updateNotificationIfForeground("Johnny Activated! — \"$greetingText\"")

        speaker.speakWithStatus(
            text = greetingText,
            preferredLocale = greetingLocale,
            timeoutMs = GREETING_TTS_TIMEOUT_MS,
            onPlaybackStarted = {
                if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                    updateSnapshot(
                        voiceState = VoiceLifecycleState.GREETING,
                        diagnosticStage = WakeDiagnosticStage.GREETING_STARTED.name
                    )
                }
            },
            onFinished = { played, reason ->
                logDiagnostic(
                    WakeDiagnosticStage.GREETING_COMPLETED,
                    "played=$played reason=${reason.ifBlank { "ok" }}"
                )
                val settleDelayMs = maxOf(SPEECH_ECHO_SETTLE_MS, speechGate.getConfig().settleDurationMs + 40L)
                serviceHandler.postDelayed({
                    speechGate.evaluateTimers()
                    if (isServiceRunning && backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                        activateBackgroundCommandMode(apiKey = apiKey)
                    }
                }, settleDelayMs)
            }
        )
    }

    private fun activateBackgroundCommandMode(apiKey: String) {
        if (!isServiceRunning || backgroundMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) return

        val initialCommand = pendingInitialWakeCommand
        pendingInitialWakeCommand = ""

        if (apiKey.isBlank()) {
            logDiagnostic(WakeDiagnosticStage.ERROR, "reason=gemini_api_key_missing", isError = true)
            updateSnapshot(
                assistantActivationStatus = "FAILED",
                geminiLiveStatus = "ERROR",
                commandMicrophoneStatus = "STANDBY",
                lastError = "Gemini API key is missing in Settings."
            )
            if (initialCommand.isNotBlank()) {
                serviceScope.launch {
                    val handledLocally = tryExecuteLocalCommandOnly(initialCommand, turnId = -1)
                    if (!handledLocally) {
                        serviceHandler.post {
                            speakNoticeAndReturnToWakeWord(
                                "জেমিনি এপিআই কী সেট করা নেই। অনুগ্রহ করে অ্যাপের সেটিংস থেকে কী যোগ করুন।"
                            )
                        }
                    } else {
                        serviceHandler.post {
                            exitBackgroundCommandModeToWakeWord(reason = "no_key_after_local_command")
                        }
                    }
                }
                return
            }
            Log.w(TAG, "Gemini API Key missing in background command mode; notifying user by voice.")
            speakNoticeAndReturnToWakeWord(
                "জেমিনি এপিআই কী সেট করা নেই। অনুগ্রহ করে অ্যাপের সেটিংস থেকে কী যোগ করুন।"
            )
            return
        }

        val quality = networkMonitor?.refreshNow() ?: NetworkQualityState.STRONG
        if (quality == NetworkQualityState.OFFLINE) {
            logDiagnostic(WakeDiagnosticStage.ERROR, "reason=network_offline", isError = true)
            updateSnapshot(
                assistantActivationStatus = "FAILED",
                geminiLiveStatus = "ERROR",
                commandMicrophoneStatus = "STANDBY",
                lastError = "Network is offline; Gemini Live requires internet."
            )
            if (initialCommand.isNotBlank()) {
                serviceScope.launch {
                    val handledLocally = tryExecuteLocalCommandOnly(initialCommand, turnId = -1)
                    if (!handledLocally) {
                        serviceHandler.post {
                            speakNoticeAndReturnToWakeWord(
                                "এখন ইন্টারনেট সংযোগ নেই। ইন্টারনেট চালু হলে আবার ডাকুন।"
                            )
                        }
                    } else {
                        serviceHandler.post {
                            exitBackgroundCommandModeToWakeWord(reason = "offline_after_local_command")
                        }
                    }
                }
            } else {
                speakNoticeAndReturnToWakeWord(
                    "এখন ইন্টারনেট সংযোগ নেই। জেমিনি লাইভের জন্য ইন্টারনেট প্রয়োজন।"
                )
            }
            return
        }

        val client = liveClient
        if (client != null && client.isConnected()) {
            pendingBackgroundMicStart = false
            logDiagnostic(WakeDiagnosticStage.GEMINI_CONNECTED, "preConnected=true")
            updateSnapshot(
                listening = false,
                backgroundCommandMode = false,
                commandMicrophoneReady = false,
                geminiConnected = true,
                geminiLiveStatus = "CONNECTED",
                voiceState = VoiceLifecycleState.CONNECTED,
                diagnosticStage = WakeDiagnosticStage.GEMINI_CONNECTED.name
            )
            activateBackgroundCommandMicrophone()
            if (initialCommand.isNotBlank()) {
                dispatchInitialCommandInContinuousMode(initialCommand)
            }
        } else {
            pendingBackgroundMicStart = true
            logDiagnostic(WakeDiagnosticStage.GEMINI_CONNECTING, "awaitingSocket=true")
            updateSnapshot(
                listening = false,
                backgroundCommandMode = false,
                commandMicrophoneReady = false,
                geminiConnected = false,
                geminiLiveStatus = "CONNECTING",
                voiceState = VoiceLifecycleState.CONNECTING,
                diagnosticStage = WakeDiagnosticStage.GEMINI_CONNECTING.name
            )
            val userSettings = preferences.getUserSettingsSync()
            syncSpeechGateFromPreferences()
            client?.connect(
                apiKey = apiKey,
                mode = userSettings.activeMode,
                affectionName = userSettings.selectedAffectionName,
                voice = userSettings.selectedVoice,
                language = userSettings.activeLanguage,
                forceReconnect = false,
                strictAnswerMode = userSettings.strictAnswerMode,
                silenceDurationMs = ResponseSpeedPreset.fromId(userSettings.responseSpeed).silenceDurationMs
            )
            if (initialCommand.isNotBlank()) {
                pendingInitialWakeCommand = initialCommand
            }
            scheduleConnectTimeout()
        }
    }

    private fun syncSpeechGateFromPreferences() {
        if (!::preferences.isInitialized) return
        val settings = preferences.getUserSettingsSync()
        speechGate.updateConfig(
            halfDuplexEnabled = settings.halfDuplexEnabled,
            responseSpeed = ResponseSpeedPreset.fromId(settings.responseSpeed),
            settleDurationMs = settings.echoSettleMs.toLong()
        )
    }

    private fun startSpeechGateTicker() {
        stopSpeechGateTicker()
        val ticker = object : Runnable {
            override fun run() {
                if (!isServiceRunning) return
                speechGate.evaluateTimers()
                if (isInBackgroundCommandLifecycle() || speechGate.getState() != SpeechGateState.IDLE) {
                    serviceHandler.postDelayed(this, 100L)
                }
            }
        }
        speechGateTickRunnable = ticker
        serviceHandler.postDelayed(ticker, 100L)
    }

    private fun stopSpeechGateTicker() {
        speechGateTickRunnable?.let { serviceHandler.removeCallbacks(it) }
        speechGateTickRunnable = null
    }

    private fun activateBackgroundCommandMicrophone() {
        if (!isServiceRunning || backgroundMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) return
        if (!hasMicPermission(this)) {
            logDiagnostic(WakeDiagnosticStage.ERROR, "reason=command_mic_permission_missing", isError = true)
            reportErrorAndStop("Microphone permission (RECORD_AUDIO) is missing.")
            return
        }

        cancelConnectTimeout()
        // Explicit single-owner microphone handoff: guarantee wake-word recognizer is fully paused first
        wakeWordEngine?.pauseForConversation()
        syncSpeechGateFromPreferences()
        speechGate.resetFrameCounters()
        speechGate.evaluateTimers()
        startSpeechGateTicker()
        val engine = liveAudioEngine ?: return
        engine.isMicMuted = false
        engine.setAssistantSpeaking(speechGate.getState() != SpeechGateState.IDLE)
        engine.resetEndOfSpeechDetector()
        engine.warmUpOutput()

        val started = engine.startMicrophoneCapture(
            onSpeechEnded = {
                if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                    cancelCommandNoSpeechTimeout()
                    updateSnapshot(
                        listening = false,
                        backgroundCommandMode = true,
                        commandMicrophoneReady = true,
                        geminiConnected = liveClient?.isConnected() == true,
                        voiceState = VoiceLifecycleState.PROCESSING
                    )
                    liveClient?.sendAudioStreamEnd()
                }
            },
            onBargeInDetected = {
                if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                    cancelCommandNoSpeechTimeout()
                    voiceSpeaker?.stop()
                    liveClient?.sendInterrupt()
                    updateSnapshot(
                        listening = false,
                        backgroundCommandMode = true,
                        commandMicrophoneReady = true,
                        geminiConnected = liveClient?.isConnected() == true,
                        voiceState = VoiceLifecycleState.LISTENING
                    )
                }
            }
        ) { base64Chunk ->
            if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                liveClient?.sendAudioChunk(base64Chunk)
            }
        }

        if (started) {
            logDiagnostic(WakeDiagnosticStage.COMMAND_MICROPHONE_READY, "sampleRate=16000")
            updateSnapshot(
                listening = false,
                backgroundCommandMode = true,
                commandMicrophoneReady = true,
                commandMicrophoneStatus = "READY",
                assistantActivationStatus = "SUCCESS",
                geminiConnected = liveClient?.isConnected() == true,
                geminiLiveStatus = if (liveClient?.isConnected() == true) "CONNECTED" else _statusFlow.value.geminiLiveStatus,
                voiceState = VoiceLifecycleState.LISTENING,
                diagnosticStage = WakeDiagnosticStage.COMMAND_MICROPHONE_READY.name,
                lastError = ""
            )
            updateNotificationIfForeground("I'm listening... — বলুন (৭ সেকেন্ড নীরব থাকলে আবার স্ট্যান্ডবাই হবে)")
            if (pendingInitialWakeCommand.isBlank()) {
                scheduleCommandNoSpeechTimeout()
            }
        } else {
            logDiagnostic(WakeDiagnosticStage.ERROR, "reason=command_microphone_init_failed", isError = true)
            Log.w(TAG, "LiveAudioEngine failed to start microphone in background command mode.")
            updateSnapshot(
                commandMicrophoneReady = false,
                commandMicrophoneStatus = "ERROR",
                assistantActivationStatus = "FAILED",
                lastError = "Command microphone failed to initialize"
            )
            exitBackgroundCommandModeToWakeWord(reason = "mic_init_failed")
        }
    }

    private fun dispatchInitialCommandInContinuousMode(commandText: String) {
        val clean = commandText.trim()
        if (clean.isEmpty()) return
        cancelCommandNoSpeechTimeout()
        if (BackgroundCommandPolicy.isStopCommandModePhrase(clean)) {
            speakStopAckAndReturnToWakeWord(reason = "stop_phrase_in_wake_tail")
            return
        }
        updateSnapshot(
            listening = false,
            backgroundCommandMode = true,
            voiceState = VoiceLifecycleState.PROCESSING,
            diagnosticStage = WakeDiagnosticStage.COMMAND_RECEIVED.name
        )
        serviceScope.launch {
            val handledLocally = tryExecuteLocalCommandOnly(clean, turnId = -1)
            if (!handledLocally) {
                val outbound = buildMemoryEnrichedPayload(clean)
                liveClient?.sendClientText(outbound, clientMsgId = "bg-init-${System.currentTimeMillis()}")
            }
        }
    }

    private fun handleBackgroundLiveEvent(event: LiveServerEvent) {
        if (!isInBackgroundCommandLifecycle()) return

        when (event) {
            is LiveServerEvent.Connected -> {
                cancelConnectTimeout()
                logDiagnostic(WakeDiagnosticStage.GEMINI_CONNECTED)
                if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                    if (pendingBackgroundMicStart || !_statusFlow.value.commandMicrophoneReady) {
                        pendingBackgroundMicStart = false
                        serviceHandler.post {
                            activateBackgroundCommandMicrophone()
                            val queuedInitial = pendingInitialWakeCommand
                            pendingInitialWakeCommand = ""
                            if (queuedInitial.isNotBlank()) {
                                dispatchInitialCommandInContinuousMode(queuedInitial)
                            }
                        }
                    } else {
                        updateSnapshot(
                            listening = false,
                            backgroundCommandMode = _statusFlow.value.commandMicrophoneReady,
                            geminiConnected = true,
                            geminiLiveStatus = "CONNECTED",
                            voiceState = VoiceLifecycleState.CONNECTED,
                            diagnosticStage = WakeDiagnosticStage.GEMINI_CONNECTED.name
                        )
                    }
                } else {
                    updateSnapshot(
                        geminiConnected = true,
                        geminiLiveStatus = "CONNECTED",
                        diagnosticStage = WakeDiagnosticStage.GEMINI_CONNECTED.name
                    )
                }
            }

            is LiveServerEvent.UserTranscript -> {
                cancelCommandNoSpeechTimeout()
                val prev = turnUserTranscripts[event.turnId].orEmpty()
                val merged = if (prev.isEmpty()) {
                    event.text.trim()
                } else {
                    MobileAssistantEngine.mergeTranscriptChunk(prev, event.text)
                }
                if (merged.isBlank()) return
                turnUserTranscripts[event.turnId] = merged
                updateSnapshot(lastRecognizedTranscript = merged.take(120))
                if (prev.isEmpty()) {
                    logDiagnostic(WakeDiagnosticStage.COMMAND_RECEIVED, "turnId=${event.turnId} chars=${merged.length}")
                }

                // Immediate stop-phrase exit ("ধন্যবাদ জনি" / "ঘুমাও জনি" / "Stop Listening") -> speaks "ঠিক আছে।" then returns to wake word
                if (BackgroundCommandPolicy.isStopCommandModePhrase(merged)) {
                    val now = System.currentTimeMillis()
                    if (now - lastHandledStopAtMs > 1200L) {
                        lastHandledStopAtMs = now
                        pendingCommandDebounceJob?.cancel()
                        Log.i(TAG, "Stop phrase detected in background command mode: speaking ঠিক আছে and returning to wake word.")
                        serviceHandler.post {
                            speakStopAckAndReturnToWakeWord(reason = "stop_phrase")
                        }
                    }
                    return
                }

                // Stage 1: Safe partial-transcript check via existing LocalCommandRouter
                val previewRoute = localCommandRouter.route(merged, isFinal = false)
                if (previewRoute.kind == LocalRouteDecisionKind.REQUIRES_EXPLICIT_AUTHORIZATION ||
                    previewRoute.kind == LocalRouteDecisionKind.BLOCKED_UNSAFE
                ) {
                    pendingCommandDebounceJob?.cancel()
                    suppressGeminiTurnAndSpeakOutcome(
                        turnId = event.turnId,
                        message = previewRoute.blockedReason
                            ?: "এই কাজটির জন্য সরাসরি অনুমতি প্রয়োজন।"
                    )
                    return
                }

                pendingCommandDebounceJob?.cancel()
                if (previewRoute.kind == LocalRouteDecisionKind.WAIT_FOR_MORE_SPEECH) {
                    return
                }

                val capturedTranscript = merged
                val capturedTurnId = event.turnId
                pendingCommandDebounceJob = serviceScope.launch {
                    delay(140L)
                    if (backgroundMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) return@launch
                    tryExecuteLocalCommandOnly(capturedTranscript, capturedTurnId)
                }
            }

            is LiveServerEvent.AudioChunk -> {
                if (backgroundMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) return
                if (event.turnId == suppressedGeminiAudioTurnId) return
                if (preferences.getUserSettingsSync().voiceMuted) return

                cancelCommandNoSpeechTimeout()
                val chunkDurationMs = estimatePcm16Base64DurationMs(
                    event.base64Pcm24k,
                    LiveAudioEngine.OUTPUT_SAMPLE_RATE
                )
                speechGate.onAssistantAudioChunk(chunkDurationMs, SpeechGateSource.GEMINI_LIVE)
                liveAudioEngine?.setAssistantSpeaking(true)
                updateSnapshot(
                    listening = false,
                    backgroundCommandMode = true,
                    voiceState = VoiceLifecycleState.SPEAKING
                )
                liveAudioEngine?.playPcm24kBase64(event.base64Pcm24k)
            }

            is LiveServerEvent.OutputTranscript -> {
                if (backgroundMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) return
                if (event.turnId == suppressedGeminiAudioTurnId) return

                if (event.text.isNotBlank()) {
                    cancelCommandNoSpeechTimeout()
                    speechGate.onAssistantOutputStarted(SpeechGateSource.GEMINI_LIVE, 0L)
                }

                val (cleanText, action) = MobileAssistantEngine.extractActionTagFromText(event.text)
                if (action != null) {
                    serviceScope.launch {
                        try {
                            hardwareController.executeAction(action)
                        } catch (e: Exception) {
                            Log.w(TAG, "Background action tag execution failed: ${e.message}")
                        }
                    }
                }
                if (cleanText.isNotBlank()) {
                    val prev = turnAssistantTranscripts[event.turnId].orEmpty()
                    turnAssistantTranscripts[event.turnId] = if (prev.isEmpty()) {
                        cleanText
                    } else {
                        MobileAssistantEngine.mergeTranscriptChunk(prev, cleanText)
                    }
                }
            }

            is LiveServerEvent.Interrupted -> {
                if (backgroundMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) return
                flushPendingTranscriptsToMemory(executionStatus = "interrupted")
                liveAudioEngine?.stopAllPlayback()
                speechGate.onPhysicalInterrupt("ws_interrupted")
                updateSnapshot(
                    listening = false,
                    backgroundCommandMode = true,
                    voiceState = VoiceLifecycleState.LISTENING
                )
            }

            is LiveServerEvent.TurnComplete -> {
                if (backgroundMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) return

                val userText = turnUserTranscripts.remove(event.turnId).orEmpty()
                val assistantText = turnAssistantTranscripts.remove(event.turnId).orEmpty()
                persistTurnToLocalMemory(userText, assistantText)
                logDiagnostic(WakeDiagnosticStage.COMMAND_PROCESSED, "turnId=${event.turnId} source=gemini_live")

                // Do NOT treat server turnComplete as "finished speaking":
                // SPEAKING -> DRAINING -> wait for real AudioTrack playbackHeadPosition drain ->
                // SETTLING (configurable 150-400ms, default 250ms) -> IDLE / wake-word return.
                val wasSuppressed = (event.turnId == suppressedGeminiAudioTurnId)
                if (!wasSuppressed) {
                    speechGate.onServerTurnComplete()
                    updateSnapshot(
                        commandExecutionStatus = "SUCCESS",
                        lastCommandSummary = if (userText.isNotBlank()) "gemini_live: ${userText.take(64)}" else "gemini_live: responded"
                    )
                    val settleMs = maxOf(SPEECH_ECHO_SETTLE_MS, speechGate.getConfig().settleDurationMs + 40L)
                    liveAudioEngine?.notifyTurnCompleteWhenDrained {
                        speechGate.onPlaybackDrained()
                        if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                            logDiagnostic(WakeDiagnosticStage.TTS_PLAYBACK_COMPLETED, "source=gemini_live")
                            serviceHandler.postDelayed({
                                speechGate.evaluateTimers()
                                if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                                    rearmContinuousCommandListening(reason = "gemini_turn_completed")
                                }
                            }, settleMs)
                        }
                    }
                }
            }

            is LiveServerEvent.StatusChanged -> {
                when (event.status) {
                    WsConnectionStatus.RECONNECTING -> {
                        speechGate.onSocketDisconnected()
                        if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                            logDiagnostic(WakeDiagnosticStage.RECONNECTING, "source=gemini_ws")
                            updateSnapshot(
                                listening = false,
                                backgroundCommandMode = _statusFlow.value.commandMicrophoneReady,
                                geminiConnected = false,
                                geminiLiveStatus = "CONNECTING",
                                voiceState = VoiceLifecycleState.RECONNECTING,
                                diagnosticStage = WakeDiagnosticStage.RECONNECTING.name
                            )
                        }
                    }
                    WsConnectionStatus.ERROR,
                    WsConnectionStatus.DISCONNECTED -> {
                        speechGate.onSocketDisconnected()
                        if (event.status == WsConnectionStatus.ERROR &&
                            backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE
                        ) {
                            logDiagnostic(WakeDiagnosticStage.ERROR, "reason=gemini_ws_status_error", isError = true)
                            updateSnapshot(
                                geminiConnected = false,
                                geminiLiveStatus = "ERROR",
                                commandExecutionStatus = "FAILED",
                                lastError = "Gemini Live WebSocket disconnected with error"
                            )
                            serviceHandler.post {
                                exitBackgroundCommandModeToWakeWord(reason = "ws_error")
                            }
                        }
                    }
                    else -> Unit
                }
            }

            is LiveServerEvent.Flashlight -> {
                hardwareController.setFlashlight(event.enable)
            }

            is LiveServerEvent.Error -> {
                Log.w(TAG, "Background Gemini Live error (retryable=${event.retryable}, code=${event.code}): ${event.message}")
                logDiagnostic(
                    WakeDiagnosticStage.ERROR,
                    "reason=gemini_error code=${event.code} retryable=${event.retryable}",
                    isError = true
                )
                updateSnapshot(
                    geminiLiveStatus = "ERROR",
                    commandExecutionStatus = "FAILED",
                    lastCommandSummary = "gemini_error: ${event.code}",
                    lastError = "${event.code}: ${event.message}"
                )
                if (!event.retryable && isInBackgroundCommandLifecycle()) {
                    val activePhrase = preferences.getWakePhraseSync()
                    val voiceMsg = when (event.code) {
                        "GEMINI_KEY_MISSING", "GEMINI_KEY_INVALID" ->
                            "জেমিনি এপিআই কী সঠিক নয়। অনুগ্রহ করে সেটিংসে কী পরীক্ষা করুন।"
                        "GEMINI_QUOTA_EXCEEDED" ->
                            "জেমিনি এপিআই সীমা শেষ হয়ে গেছে। পরে আবার চেষ্টা করুন।"
                        else ->
                            "জেমিনি লাইভ সংযোগ বিচ্ছিন্ন হয়েছে। আবার $activePhrase বলে ডাকুন।"
                    }
                    serviceHandler.post {
                        speakNoticeAndReturnToWakeWord(voiceMsg)
                    }
                }
            }
        }
    }

    /**
     * Routes a completed spoken transcript through the existing [CommandDispatcher],
     * [LocalCommandRouter], [BengaliDateTimeEngine], [AndroidHardwareController], and
     * [LocalMemoryRepository]. Returns true if executed deterministically on-device.
     */
    private suspend fun tryExecuteLocalCommandOnly(transcript: String, turnId: Int): Boolean {
        val clean = transcript.trim()
        if (clean.isEmpty()) return false

        // Belt-and-suspenders check through CommandDispatcher
        val parsedDirect = commandDispatcher.parseCommand(clean)
        if (parsedDirect is VoiceCommand.StopCommandMode) {
            serviceHandler.post {
                speakStopAckAndReturnToWakeWord(reason = "dispatcher_stop_command")
            }
            return true
        }

        // Historical long-term archive recall BEFORE Gemini answers (15 days, 6 months, years ago)
        val memoryRepo = (application as? ZoniApplication)?.localMemoryRepository
        if (memoryRepo != null) {
            val langCode = preferences.getUserSettingsSync().activeLanguage.code
            val recall = memoryRepo.tryLocalMemoryRecall(clean, langCode)
            if (recall.isMemoryQuery && recall.handledOffline && recall.replyText.isNotBlank()) {
                persistTurnToLocalMemory(
                    userText = clean,
                    assistantText = recall.replyText,
                    commandName = "memory_recall",
                    executionStatus = if (recall.foundEvidence) "recalled" else "not_found"
                )
                suppressGeminiTurnAndSpeakOutcome(turnId, recall.replyText)
                return true
            }
        }

        // Direct battery status shortcut
        val directIntent = MobileAssistantEngine.detectAssistantIntent(clean)
        if (directIntent?.type == ActionType.BATTERY) {
            val settings = preferences.getUserSettingsSync()
            val bat = hardwareController.getBatteryStatus()
            val batMsg = if (settings.activeLanguage == SupportedLanguage.BENGALI) {
                "আপনার ফোনের ব্যাটারি এখন ${BengaliDateTimeEngine.toBengaliDigits(bat.level.toString())} শতাংশ (${if (bat.charging) "চার্জ হচ্ছে" else "নরমাল"})।"
            } else {
                "Your battery is currently at ${bat.level}% (${if (bat.charging) "charging" else "not charging"})."
            }
            persistTurnToLocalMemory(clean, batMsg, commandName = "battery_status", executionStatus = "executed")
            suppressGeminiTurnAndSpeakOutcome(turnId, batMsg)
            return true
        }

        // Direct upcoming tasks / reminders listing from permanent local memory
        if (parsedDirect is VoiceCommand.ListUpcomingTasks) {
            logDiagnostic(WakeDiagnosticStage.EXECUTING_ACTION, "action=list_upcoming_tasks")
            updateSnapshot(
                voiceState = VoiceLifecycleState.PROCESSING,
                diagnosticStage = WakeDiagnosticStage.EXECUTING_ACTION.name
            )
            val settings = preferences.getUserSettingsSync()
            val isBn = settings.activeLanguage == SupportedLanguage.BENGALI
            val activeTasks = memoryRepo?.loadTopMemories(40)
                ?.filter { it.category == LocalMemoryLogic.CATEGORY_ONGOING_TASK && it.status == "active" }
                ?.take(5)
                .orEmpty()
            val reply = if (activeTasks.isEmpty()) {
                if (isBn) {
                    "এই মুহূর্তে আপনার কোনো সেভ করা পরবর্তী কাজ বা রিমাইন্ডার নেই।"
                } else {
                    "You don't have any saved upcoming tasks or reminders right now."
                }
            } else {
                val itemsText = activeTasks.mapIndexed { idx, rec -> "${idx + 1}. ${rec.value}" }.joinToString("; ")
                if (isBn) {
                    "আপনার পরবর্তী কাজগুলো হলো: $itemsText"
                } else {
                    "Your upcoming tasks are: $itemsText"
                }
            }
            logDiagnostic(WakeDiagnosticStage.ACTION_COMPLETED, "action=list_upcoming_tasks count=${activeTasks.size}")
            updateSnapshot(
                diagnosticStage = WakeDiagnosticStage.ACTION_COMPLETED.name,
                commandExecutionStatus = "SUCCESS",
                lastCommandSummary = "upcoming_tasks (${activeTasks.size} found)",
                lastError = ""
            )
            persistTurnToLocalMemory(clean, reply, commandName = "list_upcoming_tasks", executionStatus = "executed")
            suppressGeminiTurnAndSpeakOutcome(turnId, reply)
            return true
        }

        // Route via existing LocalCommandRouter (consequential guards + dedup + deterministic actions)
        val finalRoute = localCommandRouter.route(clean, isFinal = true)
        when (finalRoute.kind) {
            LocalRouteDecisionKind.DUPLICATE_SUPPRESSED -> return true

            LocalRouteDecisionKind.REQUIRES_EXPLICIT_AUTHORIZATION,
            LocalRouteDecisionKind.BLOCKED_UNSAFE -> {
                val msg = finalRoute.blockedReason
                    ?: "এই কাজটির জন্য সরাসরি অনুমোদন প্রয়োজন।"
                logDiagnostic(WakeDiagnosticStage.ERROR, "reason=authorization_required", isError = true)
                updateSnapshot(
                    diagnosticStage = WakeDiagnosticStage.ERROR.name,
                    commandExecutionStatus = "FAILED",
                    lastCommandSummary = "blocked: authorization_required",
                    lastError = msg
                )
                persistTurnToLocalMemory(clean, msg, commandName = "safety_guard", executionStatus = "blocked")
                suppressGeminiTurnAndSpeakOutcome(turnId, msg)
                return true
            }

            LocalRouteDecisionKind.LOCAL_DATETIME -> {
                val dt = finalRoute.dateTimeQuery ?: return false
                logDiagnostic(WakeDiagnosticStage.EXECUTING_ACTION, "action=datetime_${dt.name.lowercase()}")
                val reply = when (dt) {
                    BengaliDateTimeEngine.DateTimeQueryType.TIME -> BengaliDateTimeEngine.formatBengaliSpokenTime()
                    BengaliDateTimeEngine.DateTimeQueryType.DATE -> BengaliDateTimeEngine.formatBengaliDate()
                    BengaliDateTimeEngine.DateTimeQueryType.WEEKDAY -> BengaliDateTimeEngine.formatBengaliWeekday()
                }
                logDiagnostic(WakeDiagnosticStage.ACTION_COMPLETED, "action=datetime_${dt.name.lowercase()}")
                updateSnapshot(
                    diagnosticStage = WakeDiagnosticStage.ACTION_COMPLETED.name,
                    commandExecutionStatus = "SUCCESS",
                    lastCommandSummary = "datetime_${dt.name.lowercase()}",
                    lastError = ""
                )
                persistTurnToLocalMemory(clean, reply, commandName = "datetime_${dt.name.lowercase()}", executionStatus = "executed")
                suppressGeminiTurnAndSpeakOutcome(turnId, reply)
                return true
            }

            LocalRouteDecisionKind.LOCAL_DIRECT -> {
                val cmd = finalRoute.command ?: return false
                val isBn = preferences.getUserSettingsSync().activeLanguage == SupportedLanguage.BENGALI

                // Guard incomplete voice slots honestly instead of claiming success
                if (cmd is VoiceCommand.CreateReminder && cmd.note.isBlank()) {
                    val prompt = if (isBn) {
                        "কী বিষয়ে রিমাইন্ডার তৈরি করবো? বিস্তারিত বলো।"
                    } else {
                        "What should I remind you about?"
                    }
                    updateSnapshot(
                        commandExecutionStatus = "FAILED",
                        lastCommandSummary = "create_reminder: missing_note",
                        lastError = "Reminder text missing"
                    )
                    suppressGeminiTurnAndSpeakOutcome(turnId, prompt)
                    return true
                }
                if (cmd is VoiceCommand.OpenApp && cmd.appQuery.isBlank()) {
                    val prompt = if (isBn) {
                        "কোন অ্যাপটি খুলবো? অ্যাপের নাম বলো।"
                    } else {
                        "Which app would you like me to open?"
                    }
                    updateSnapshot(
                        commandExecutionStatus = "FAILED",
                        lastCommandSummary = "open_app: missing_app_name",
                        lastError = "App name missing"
                    )
                    suppressGeminiTurnAndSpeakOutcome(turnId, prompt)
                    return true
                }

                val typedReq = VoiceCommandActionMapper.toTypedActionRequest(cmd) ?: return false
                logDiagnostic(WakeDiagnosticStage.EXECUTING_ACTION, "action=${typedReq.actionType.toolName}")
                updateSnapshot(
                    voiceState = VoiceLifecycleState.PROCESSING,
                    diagnosticStage = WakeDiagnosticStage.EXECUTING_ACTION.name
                )
                val result = withContext(Dispatchers.IO) {
                    hardwareController.deviceActionExecutor.executeTypedAction(typedReq)
                }
                if (cmd is VoiceCommand.CreateReminder && result.success && memoryRepo != null) {
                    val label = if (cmd.timeLabel.isNotBlank()) "${cmd.note} (${cmd.timeLabel})" else cmd.note
                    memoryRepo.upsertMemoryFact(
                        fact = ExtractedMemoryFact(
                            category = LocalMemoryLogic.CATEGORY_ONGOING_TASK,
                            factKey = "reminder_${System.currentTimeMillis()}",
                            value = label,
                            searchKeywords = LocalMemoryLogic.buildSearchKeywords("reminder task রিমাইন্ডার কাজ $label")
                        ),
                        sourceConversationId = activeBackgroundConversationId
                    )
                }
                val finalStage = if (result.success) {
                    WakeDiagnosticStage.ACTION_COMPLETED
                } else {
                    WakeDiagnosticStage.ERROR
                }
                logDiagnostic(finalStage, "action=${typedReq.actionType.toolName} status=${result.status}", isError = !result.success)
                val spokenResultMessage = if (!result.success && result.requiredPermissions.isNotEmpty() && result.message.isBlank()) {
                    val permList = result.requiredPermissions.joinToString(", ")
                    if (isBn) "এই কাজটি করতে $permList অনুমতি প্রয়োজন। অনুগ্রহ করে সেটিংস থেকে অনুমতি দিন।"
                    else "Permission required ($permList) before I can complete this action."
                } else {
                    result.message
                }
                updateSnapshot(
                    diagnosticStage = finalStage.name,
                    commandExecutionStatus = if (result.success) "SUCCESS" else "FAILED",
                    lastCommandSummary = "${typedReq.actionType.toolName}: ${result.status}",
                    lastError = if (result.success) "" else (result.failureReason ?: spokenResultMessage)
                )
                recordFrequentCommandSafe(clean)
                persistTurnToLocalMemory(
                    userText = clean,
                    assistantText = spokenResultMessage,
                    commandName = typedReq.actionType.name.lowercase(),
                    executionStatus = if (result.success) "executed" else "failed"
                )
                suppressGeminiTurnAndSpeakOutcome(turnId, spokenResultMessage)
                return true
            }

            else -> {
                // Also support AppSearchWorkflow via CommandDispatcher even if not in LocalCommandRouter's direct set
                if (parsedDirect is VoiceCommand.AppSearchWorkflow) {
                    val typedReq = VoiceCommandActionMapper.toTypedActionRequest(parsedDirect)
                    if (typedReq != null) {
                        logDiagnostic(WakeDiagnosticStage.EXECUTING_ACTION, "action=${typedReq.actionType.toolName}")
                        updateSnapshot(
                            voiceState = VoiceLifecycleState.PROCESSING,
                            diagnosticStage = WakeDiagnosticStage.EXECUTING_ACTION.name
                        )
                        val result = withContext(Dispatchers.IO) {
                            hardwareController.deviceActionExecutor.executeTypedAction(typedReq)
                        }
                        val finalStage = if (result.success) {
                            WakeDiagnosticStage.ACTION_COMPLETED
                        } else {
                            WakeDiagnosticStage.ERROR
                        }
                        logDiagnostic(finalStage, "action=${typedReq.actionType.toolName} status=${result.status}", isError = !result.success)
                        updateSnapshot(
                            diagnosticStage = finalStage.name,
                            commandExecutionStatus = if (result.success) "SUCCESS" else "FAILED",
                            lastCommandSummary = "${typedReq.actionType.toolName}: ${result.status}",
                            lastError = if (result.success) "" else (result.failureReason ?: result.message)
                        )
                        recordFrequentCommandSafe(clean)
                        persistTurnToLocalMemory(
                            userText = clean,
                            assistantText = result.message,
                            commandName = typedReq.actionType.name.lowercase(),
                            executionStatus = if (result.success) "executed" else "failed"
                        )
                        suppressGeminiTurnAndSpeakOutcome(turnId, result.message)
                        return true
                    }
                }
                return false
            }
        }
    }

    /**
     * Suppresses speculative Gemini audio for a locally executed command turn, speaks the
     * honest verified outcome via voice-only TTS, and keeps Continuous Command Mode listening
     * for the next command immediately after speaking finishes.
     */
    private fun suppressGeminiTurnAndSpeakOutcome(turnId: Int, message: String) {
        if (turnId >= 0) {
            suppressedGeminiAudioTurnId = turnId
        }
        liveAudioEngine?.stopAllPlayback()
        liveAudioEngine?.setAssistantSpeaking(true)
        liveClient?.sendInterrupt()

        val settings = preferences.getUserSettingsSync()
        val locale = when (settings.activeLanguage) {
            SupportedLanguage.ENGLISH -> Locale.US
            SupportedLanguage.HINDI -> Locale("hi", "IN")
            SupportedLanguage.BENGALI -> Locale("bn", "BD")
        }

        val cleanOutcome = message.trim()
        if (cleanOutcome.isEmpty() || settings.voiceMuted) {
            liveAudioEngine?.setAssistantSpeaking(false)
            liveAudioEngine?.resetEndOfSpeechDetector()
            logDiagnostic(WakeDiagnosticStage.TTS_PLAYBACK_COMPLETED, "source=local_router muted=${settings.voiceMuted}")
            if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                serviceHandler.post {
                    rearmContinuousCommandListening(reason = "local_action_completed_muted")
                }
            }
            return
        }

        updateSnapshot(
            listening = false,
            backgroundCommandMode = true,
            voiceState = VoiceLifecycleState.SPEAKING
        )

        val onOutcomeSpoken: () -> Unit = {
            logDiagnostic(WakeDiagnosticStage.TTS_PLAYBACK_COMPLETED, "source=local_router")
            val settleDelayMs = maxOf(SPEECH_ECHO_SETTLE_MS, speechGate.getConfig().settleDurationMs + 40L)
            serviceHandler.postDelayed({
                speechGate.evaluateTimers()
                if (backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
                    logDiagnostic(WakeDiagnosticStage.COMMAND_PROCESSED, "source=local_router")
                    rearmContinuousCommandListening(reason = "local_action_playback_completed")
                }
            }, settleDelayMs)
        }

        val speaker = voiceSpeaker
        if (speaker != null) {
            speaker.speak(
                text = cleanOutcome,
                preferredLocale = locale,
                timeoutMs = ACTION_TTS_TIMEOUT_MS,
                onFinished = onOutcomeSpoken
            )
        } else {
            onOutcomeSpoken()
        }
    }

    /**
     * Keeps CONTINUOUS_COMMAND_MODE active after a Gemini Live reply or local device action
     * finishes speaking, so consecutive voice commands run immediately without requiring
     * another wake word until the user says "ধন্যবাদ জোনি" / "Stop Listening" or the 7s
     * no-speech timeout expires.
     */
    private fun rearmContinuousCommandListening(reason: String) {
        if (!isServiceRunning || backgroundMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) return
        val transition = BackgroundCommandPolicy.reduce(
            backgroundMode,
            BackgroundAssistantEvent.CommandCompleted
        )
        if (transition.nextMode != BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE) {
            exitBackgroundCommandModeToWakeWord(reason = "policy_exit_$reason")
            return
        }
        speechGate.evaluateTimers()
        liveAudioEngine?.setAssistantSpeaking(false)
        liveAudioEngine?.resetEndOfSpeechDetector()
        if (liveClient?.isConnected() != true) {
            exitBackgroundCommandModeToWakeWord(reason = "socket_closed_after_$reason")
            return
        }
        updateSnapshot(
            listening = false,
            backgroundCommandMode = true,
            commandMicrophoneReady = true,
            commandMicrophoneStatus = "READY",
            geminiConnected = true,
            geminiLiveStatus = "CONNECTED",
            voiceState = VoiceLifecycleState.LISTENING,
            diagnosticStage = WakeDiagnosticStage.COMMAND_MICROPHONE_READY.name
        )
        updateNotificationIfForeground("I'm listening... — পরবর্তী কমান্ড বলুন (বা 'ধন্যবাদ জোনি' বলুন)")
        scheduleCommandNoSpeechTimeout()
    }

    private fun speakStopAckAndReturnToWakeWord(reason: String) {
        if (!isServiceRunning) return
        val transition = BackgroundCommandPolicy.reduce(
            backgroundMode,
            BackgroundAssistantEvent.StopPhraseDetected
        )
        // Release command mic & Gemini live BEFORE speaking "ঠিক আছে।" so zero audio conflict occurs
        teardownBackgroundLiveAndAudio()
        logDiagnostic(WakeDiagnosticStage.RETURN_TO_WAKE_LISTENING, "reason=$reason ack=true")
        updateSnapshot(
            listening = false,
            backgroundCommandMode = false,
            commandMicrophoneReady = false,
            commandMicrophoneStatus = "STANDBY",
            geminiConnected = false,
            geminiLiveStatus = "STANDBY",
            voiceState = VoiceLifecycleState.SPEAKING,
            diagnosticStage = WakeDiagnosticStage.RETURN_TO_WAKE_LISTENING.name
        )
        val farewell = transition.spokenFarewell ?: BackgroundCommandPolicy.STOP_ACK_PHRASE
        val speaker = voiceSpeaker
        if (speaker == null || preferences.getUserSettingsSync().voiceMuted) {
            exitBackgroundCommandModeToWakeWord(reason = reason)
            return
        }
        speaker.speak(
            text = farewell,
            preferredLocale = Locale("bn", "BD"),
            timeoutMs = NOTICE_TTS_TIMEOUT_MS
        ) {
            serviceHandler.postDelayed({
                exitBackgroundCommandModeToWakeWord(reason = reason)
            }, SPEECH_ECHO_SETTLE_MS)
        }
    }

    private fun speakNoticeAndReturnToWakeWord(notice: String) {
        teardownBackgroundLiveAndAudio()
        val speaker = voiceSpeaker
        if (speaker == null || preferences.getUserSettingsSync().voiceMuted) {
            exitBackgroundCommandModeToWakeWord(reason = "notice_skipped")
            return
        }
        speaker.speak(
            text = notice,
            preferredLocale = Locale("bn", "BD"),
            timeoutMs = ACTION_TTS_TIMEOUT_MS
        ) {
            serviceHandler.postDelayed({
                exitBackgroundCommandModeToWakeWord(reason = "notice_completed")
            }, SPEECH_ECHO_SETTLE_MS)
        }
    }

    private fun exitBackgroundCommandModeToWakeWord(reason: String) {
        Log.i(TAG, "Exiting background command mode (reason=$reason) -> returning to wake word listening.")
        logDiagnostic(WakeDiagnosticStage.RETURN_TO_WAKE_LISTENING, "reason=$reason")
        cancelConnectTimeout()
        val transition = BackgroundCommandPolicy.reduce(
            backgroundMode,
            BackgroundAssistantEvent.StopPhraseDetected
        )
        isBackgroundLifecycleActive = false
        teardownBackgroundLiveAndAudio()

        if (!isServiceRunning) return
        val shouldKeepWakeWord = preferences.isWakeWordEnabledSync() || preferences.isBackgroundListeningEnabledSync()
        if (transition.shouldResumeWakeWord && shouldKeepWakeWord && hasMicPermission(this)) {
            startWakeWordDetectorInternal(phrase = preferences.getWakePhraseSync())
        } else {
            backgroundMode = BackgroundAssistantMode.STOPPED
            releaseWakeLock()
            updateSnapshot(
                listening = false,
                backgroundCommandMode = false,
                commandMicrophoneReady = false,
                commandMicrophoneStatus = "STANDBY",
                geminiConnected = false,
                geminiLiveStatus = "STANDBY",
                voiceState = VoiceLifecycleState.IDLE,
                diagnosticStage = WakeDiagnosticStage.IDLE.name
            )
        }
    }

    private fun teardownBackgroundLiveAndAudio() {
        cancelConnectTimeout()
        cancelCommandNoSpeechTimeout()
        stopSpeechGateTicker()
        flushPendingTranscriptsToMemory(executionStatus = "session_ended")
        pendingBackgroundMicStart = false
        pendingInitialWakeCommand = ""
        suppressedGeminiAudioTurnId = -1
        pendingCommandDebounceJob?.cancel()
        pendingCommandDebounceJob = null
        turnUserTranscripts.clear()
        turnAssistantTranscripts.clear()
        voiceSpeaker?.stop()
        liveAudioEngine?.stopAllPlayback()
        liveAudioEngine?.stopMicrophoneCapture()
        liveClient?.disconnect(clearApiKey = false)
        speechGate.onSocketDisconnected()
    }

    private fun flushPendingTranscriptsToMemory(executionStatus: String) {
        val turnIds = (turnUserTranscripts.keys + turnAssistantTranscripts.keys).toSet()
        for (tid in turnIds) {
            val uText = turnUserTranscripts.remove(tid).orEmpty()
            val aText = turnAssistantTranscripts.remove(tid).orEmpty()
            if (uText.isNotBlank() || aText.isNotBlank()) {
                persistTurnToLocalMemory(
                    userText = uText,
                    assistantText = aText,
                    commandName = "",
                    executionStatus = executionStatus
                )
            }
        }
    }

    private suspend fun buildMemoryEnrichedPayload(userText: String): String {
        val repo = (application as? ZoniApplication)?.localMemoryRepository ?: return userText
        return try {
            val compact = repo.buildCompactContextForQuery(userText)
            if (compact.isNotBlank()) "$compact\nUser: $userText" else userText
        } catch (_: Exception) {
            userText
        }
    }

    private fun persistTurnToLocalMemory(
        userText: String,
        assistantText: String,
        commandName: String = "",
        executionStatus: String = "completed"
    ) {
        val repo = (application as? ZoniApplication)?.localMemoryRepository ?: return
        val langCode = preferences.getUserSettingsSync().activeLanguage.code
        val convId = activeBackgroundConversationId.ifBlank {
            "bg_conv_${System.currentTimeMillis()}"
        }
        serviceScope.launch {
            try {
                if (userText.isNotBlank()) {
                    val userRes = repo.saveMessageVerified(
                        role = "user",
                        text = userText,
                        language = langCode,
                        conversationId = convId,
                        inputType = "voice",
                        commandName = commandName,
                        executionStatus = executionStatus
                    )
                    if (!userRes.success && userRes.errorCode != "SENSITIVE_OR_EMPTY_BLOCKED") {
                        Log.w(TAG, "Background user message persistence failed: code=${userRes.errorCode} queued=${userRes.queuedForRecovery}")
                    }
                }
                if (assistantText.isNotBlank()) {
                    val assistantRes = repo.saveMessageVerified(
                        role = "assistant",
                        text = assistantText,
                        language = langCode,
                        conversationId = convId,
                        inputType = "voice",
                        commandName = commandName,
                        executionStatus = executionStatus
                    )
                    if (!assistantRes.success && assistantRes.errorCode != "SENSITIVE_OR_EMPTY_BLOCKED") {
                        Log.w(TAG, "Background assistant message persistence failed: code=${assistantRes.errorCode} queued=${assistantRes.queuedForRecovery}")
                    }
                }
            } catch (_: Exception) {
                Log.w(TAG, "Background memory persistence encountered an unexpected exception.")
            }
        }
    }

    private fun recordFrequentCommandSafe(commandText: String) {
        val repo = (application as? ZoniApplication)?.localMemoryRepository ?: return
        val convId = activeBackgroundConversationId
        serviceScope.launch {
            try {
                repo.recordFrequentCommand(commandText, sourceConversationId = convId)
            } catch (_: Exception) {
            }
        }
    }

    private fun scheduleConnectTimeout() {
        cancelConnectTimeout()
        val runnable = Runnable {
            if (isServiceRunning &&
                backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE &&
                pendingBackgroundMicStart
            ) {
                logDiagnostic(WakeDiagnosticStage.ERROR, "reason=gemini_connect_timeout", isError = true)
                Log.w(TAG, "Background Gemini Live connection timed out after ${BACKGROUND_CONNECT_TIMEOUT_MS}ms.")
                val activePhrase = preferences.getWakePhraseSync()
                speakNoticeAndReturnToWakeWord(
                    "জেমিনি লাইভে সংযোগ করা যায়নি। আবার $activePhrase বলে চেষ্টা করুন।"
                )
            }
        }
        connectTimeoutRunnable = runnable
        serviceHandler.postDelayed(runnable, BACKGROUND_CONNECT_TIMEOUT_MS)
    }

    private fun cancelConnectTimeout() {
        connectTimeoutRunnable?.let { serviceHandler.removeCallbacks(it) }
        connectTimeoutRunnable = null
    }

    private fun scheduleCommandNoSpeechTimeout() {
        cancelCommandNoSpeechTimeout()
        // Never run the no-speech idle timeout while Zoni is speaking, draining, or settling
        if (speechGate.isNoSpeechTimerPaused()) return
        val runnable = Runnable {
            if (isServiceRunning &&
                backgroundMode == BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE &&
                _statusFlow.value.voiceState == VoiceLifecycleState.LISTENING &&
                !speechGate.isNoSpeechTimerPaused()
            ) {
                Log.i(TAG, "No command spoken within ${COMMAND_NO_SPEECH_TIMEOUT_MS}ms after greeting; returning to wake-word standby.")
                val transition = BackgroundCommandPolicy.reduce(
                    backgroundMode,
                    BackgroundAssistantEvent.CommandNoSpeechTimeout
                )
                if (transition.shouldResumeWakeWord) {
                    exitBackgroundCommandModeToWakeWord(reason = "command_no_speech_timeout_7s")
                }
            }
        }
        commandNoSpeechTimeoutRunnable = runnable
        serviceHandler.postDelayed(runnable, COMMAND_NO_SPEECH_TIMEOUT_MS)
    }

    private fun cancelCommandNoSpeechTimeout() {
        commandNoSpeechTimeoutRunnable?.let { serviceHandler.removeCallbacks(it) }
        commandNoSpeechTimeoutRunnable = null
    }

    private fun promoteToMicrophoneForeground(statusText: String): Boolean {
        val notification = buildForegroundNotification(statusText)
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            isInForeground = true
            true
        } catch (e: SecurityException) {
            Log.e(TAG, "Microphone foreground service blocked by SecurityException", e)
            reportErrorAndStop("Android blocked microphone foreground service (check RECORD_AUDIO permission & foreground state): ${e.message}")
            false
        } catch (e: Exception) {
            val restricted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                e is ForegroundServiceStartNotAllowedException
            val reason = if (restricted) {
                "Android ${Build.VERSION.RELEASE} restricts starting microphone foreground service while app is in background. Open Zoni AI and enable Background Listening from foreground."
            } else {
                "Could not start Zoni foreground microphone service: ${e.message}"
            }
            Log.e(TAG, reason, e)
            reportErrorAndStop(reason)
            false
        }
    }

    private fun updateNotificationIfForeground(statusText: String) {
        if (!isInForeground) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        try {
            nm.notify(NOTIFICATION_ID, buildForegroundNotification(statusText))
        } catch (_: Exception) {
        }
    }

    private fun buildForegroundNotification(statusText: String): Notification {
        val openAppIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            this,
            10,
            openAppIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val stopIntent = Intent(this, ZoniForegroundService::class.java).apply {
            action = ACTION_STOP
            putExtra(EXTRA_DISABLE_PREF, true)
        }
        val stopPending = PendingIntent.getService(
            this,
            11,
            stopIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val interruptIntent = Intent(this, ZoniForegroundService::class.java).apply {
            action = ACTION_INTERRUPT_SPEECH
        }
        val interruptPending = PendingIntent.getService(
            this,
            12,
            interruptIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val builder = NotificationCompat.Builder(this, ZoniApplication.CHANNEL_FOREGROUND_SERVICE)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("Zoni AI — Microphone Listening Active")
            .setContentText(statusText)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(openPending)
            .addAction(0, "OPEN ZONI", openPending)

        if (isInBackgroundCommandLifecycle()) {
            builder.addAction(0, "STOP SPEECH", interruptPending)
        }

        return builder
            .addAction(0, "STOP LISTENING", stopPending)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    private fun acquirePartialWakeLock() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            val existing = wakeLock
            if (existing == null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zoni:WakeWordListeningLock").apply {
                    setReferenceCounted(false)
                    acquire(WAKE_LOCK_WINDOW_MS)
                }
            } else {
                existing.acquire(WAKE_LOCK_WINDOW_MS)
            }
            scheduleWakeLockRenewal()
        } catch (e: Exception) {
            Log.w(TAG, "WakeLock acquisition skipped: ${e.message}")
        }
    }

    private fun scheduleWakeLockRenewal() {
        wakeLockRenewRunnable?.let { serviceHandler.removeCallbacks(it) }
        val runnable = object : Runnable {
            override fun run() {
                if (isServiceRunning && (_statusFlow.value.listening || isInBackgroundCommandLifecycle())) {
                    try {
                        wakeLock?.acquire(WAKE_LOCK_WINDOW_MS)
                    } catch (_: Exception) {
                    }
                    serviceHandler.postDelayed(this, WAKE_LOCK_RENEW_INTERVAL_MS)
                }
            }
        }
        wakeLockRenewRunnable = runnable
        serviceHandler.postDelayed(runnable, WAKE_LOCK_RENEW_INTERVAL_MS)
    }

    private fun releaseWakeLock() {
        wakeLockRenewRunnable?.let { serviceHandler.removeCallbacks(it) }
        wakeLockRenewRunnable = null
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
        wakeLock = null
    }

    private fun reportErrorAndStop(errorMessage: String) {
        backgroundMode = BackgroundAssistantMode.STOPPED
        isBackgroundLifecycleActive = false
        isForegroundVoicePaused = false
        teardownBackgroundLiveAndAudio()
        wakeWordEngine?.stop()
        releaseWakeLock()
        isInForeground = false
        isServiceRunning = false
        logDiagnostic(WakeDiagnosticStage.ERROR, "reason=service_stopped_on_error", isError = true)
        updateSnapshot(
            backgroundServiceRunning = false,
            listening = false,
            backgroundCommandMode = false,
            commandMicrophoneReady = false,
            geminiConnected = false,
            voiceState = VoiceLifecycleState.ERROR,
            diagnosticStage = WakeDiagnosticStage.ERROR.name,
            lastError = errorMessage,
            wakeMicrophoneStatus = "ERROR",
            acousticDetectionStatus = "BLOCKED",
            assistantActivationStatus = "FAILED",
            geminiLiveStatus = "STANDBY",
            commandMicrophoneStatus = "ERROR"
        )
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
        stopSelf()
    }

    private fun stopAllAndShutdown(disablePersistedPreference: Boolean) {
        backgroundMode = BackgroundAssistantMode.STOPPED
        isBackgroundLifecycleActive = false
        isForegroundVoicePaused = false
        teardownBackgroundLiveAndAudio()
        wakeWordEngine?.stop()
        releaseWakeLock()
        if (disablePersistedPreference && ::preferences.isInitialized) {
            preferences.setBackgroundListeningEnabledSync(false)
            preferences.setWakeWordEnabledSync(false)
        }
        isInForeground = false
        isServiceRunning = false
        updateSnapshot(
            wakeWordEnabled = if (disablePersistedPreference) false else _statusFlow.value.wakeWordEnabled,
            backgroundServiceRunning = false,
            listening = false,
            backgroundCommandMode = false,
            commandMicrophoneReady = false,
            geminiConnected = false,
            voiceState = if (disablePersistedPreference) VoiceLifecycleState.DISABLED else VoiceLifecycleState.IDLE,
            diagnosticStage = WakeDiagnosticStage.IDLE.name,
            lastError = "",
            wakeMicrophoneStatus = "STOPPED",
            acousticDetectionStatus = "STOPPED",
            speechRecognitionStatus = "STANDBY",
            assistantActivationStatus = "STANDBY",
            geminiLiveStatus = "STANDBY",
            commandMicrophoneStatus = "STANDBY"
        )
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
        stopSelf()
    }

    private fun updateSnapshot(
        wakeWordEnabled: Boolean = _statusFlow.value.wakeWordEnabled,
        backgroundServiceRunning: Boolean = isServiceRunning,
        listening: Boolean = _statusFlow.value.listening,
        backgroundCommandMode: Boolean = _statusFlow.value.backgroundCommandMode,
        commandMicrophoneReady: Boolean = _statusFlow.value.commandMicrophoneReady,
        geminiConnected: Boolean = _statusFlow.value.geminiConnected,
        wakePhrase: String = _statusFlow.value.wakePhrase,
        voiceState: VoiceLifecycleState = _statusFlow.value.voiceState,
        diagnosticStage: String = currentDiagnosticStage.name,
        lastDetectedAtMs: Long = _statusFlow.value.lastDetectedAtMs,
        lastConfidence: Float = _statusFlow.value.lastConfidence,
        lastVerificationLatencyMs: Double = _statusFlow.value.lastVerificationLatencyMs,
        lastError: String = _statusFlow.value.lastError,
        wakeMicrophoneStatus: String? = null,
        acousticDetectionStatus: String? = null,
        speechRecognitionStatus: String? = null,
        lastRecognizedTranscript: String? = null,
        wakeWordMatchStatus: String? = null,
        assistantActivationStatus: String = _statusFlow.value.assistantActivationStatus,
        geminiLiveStatus: String = _statusFlow.value.geminiLiveStatus,
        commandMicrophoneStatus: String = _statusFlow.value.commandMicrophoneStatus,
        commandExecutionStatus: String = _statusFlow.value.commandExecutionStatus,
        lastCommandSummary: String = _statusFlow.value.lastCommandSummary
    ) {
        val engine = wakeWordEngine
        val cur = _statusFlow.value
        val detectorRunning = engine?.isDetectorActive == true
        val activeCfg = if (detectorRunning) engine?.activeConfig else null
        val honestBackgroundCommandMode = backgroundCommandMode && commandMicrophoneReady
        val resolvedWakeMic = wakeMicrophoneStatus
            ?: engine?.wakeMicrophoneStatus
            ?: if (listening && backgroundServiceRunning) "READY" else "STOPPED"
        val resolvedAcoustic = acousticDetectionStatus
            ?: engine?.acousticDetectionStatus
            ?: if (listening && backgroundServiceRunning) "ACTIVE" else "STOPPED"
        val resolvedSpeech = speechRecognitionStatus
            ?: engine?.speechRecognitionStatus
            ?: cur.speechRecognitionStatus
        val resolvedTranscript = lastRecognizedTranscript
            ?: engine?.lastRecognizedTranscript?.ifBlank { cur.lastRecognizedTranscript }
            ?: cur.lastRecognizedTranscript
        val resolvedMatch = wakeWordMatchStatus
            ?: engine?.wakeWordMatchStatus
            ?: cur.wakeWordMatchStatus
        val resolvedCmdMic = if (commandMicrophoneReady) "READY" else commandMicrophoneStatus
        val resolvedGemini = if (geminiConnected) "CONNECTED" else geminiLiveStatus

        _statusFlow.value = WakeWordStatusSnapshot(
            wakeWordEnabled = wakeWordEnabled,
            backgroundServiceRunning = backgroundServiceRunning,
            listening = listening,
            wakePhrase = wakePhrase,
            activeDetectorPhrase = activeCfg?.wakePhrase.orEmpty(),
            voiceState = voiceState,
            diagnosticStage = diagnosticStage,
            commandMicrophoneReady = commandMicrophoneReady,
            geminiConnected = geminiConnected,
            micPermissionGranted = hasMicPermission(this),
            notificationPermissionGranted = hasNotificationPermission(this),
            detectorEngine = engine?.engineName ?: "on_device_two_stage_acoustic_gate",
            recognitionMode = engine?.currentRecognitionMode ?: ZoniWakeWordEngine.MODE_ON_DEVICE_OFFLINE,
            lastDetectedAtMs = lastDetectedAtMs,
            lastConfidence = lastConfidence,
            lastVerificationLatencyMs = lastVerificationLatencyMs,
            lastError = lastError,
            backgroundCommandMode = honestBackgroundCommandMode,
            wakeMicrophoneStatus = resolvedWakeMic,
            acousticDetectionStatus = resolvedAcoustic,
            speechRecognitionStatus = resolvedSpeech,
            lastRecognizedTranscript = resolvedTranscript,
            wakeWordMatchStatus = resolvedMatch,
            assistantActivationStatus = assistantActivationStatus,
            geminiLiveStatus = resolvedGemini,
            commandMicrophoneStatus = resolvedCmdMic,
            commandExecutionStatus = commandExecutionStatus,
            lastCommandSummary = lastCommandSummary
        )
    }

    override fun onDestroy() {
        backgroundMode = BackgroundAssistantMode.STOPPED
        isBackgroundLifecycleActive = false
        isForegroundVoicePaused = false
        teardownBackgroundLiveAndAudio()
        voiceSpeaker?.release()
        voiceSpeaker = null
        liveAudioEngine?.release()
        liveAudioEngine = null
        networkMonitor?.stop()
        networkMonitor = null
        wakeWordEngine?.stop()
        releaseWakeLock()
        serviceScope.cancel()
        isInForeground = false
        isServiceRunning = false
        val cur = _statusFlow.value
        _statusFlow.value = cur.copy(
            backgroundServiceRunning = false,
            listening = false,
            activeDetectorPhrase = "",
            backgroundCommandMode = false,
            commandMicrophoneReady = false,
            geminiConnected = false,
            diagnosticStage = WakeDiagnosticStage.IDLE.name,
            voiceState = if (cur.wakeWordEnabled) VoiceLifecycleState.IDLE else VoiceLifecycleState.DISABLED,
            wakeMicrophoneStatus = "STOPPED",
            acousticDetectionStatus = "STOPPED",
            speechRecognitionStatus = "STANDBY",
            geminiLiveStatus = "STANDBY",
            commandMicrophoneStatus = "STANDBY"
        )
        super.onDestroy()
    }

    companion object {
        private const val TAG = "ZoniForegroundService"
        private const val WAKE_LOCK_WINDOW_MS = 30L * 60L * 1000L
        private const val WAKE_LOCK_RENEW_INTERVAL_MS = 20L * 60L * 1000L
        private const val GREETING_TTS_TIMEOUT_MS = 3200L
        private const val NOTICE_TTS_TIMEOUT_MS = 3800L
        private const val ACTION_TTS_TIMEOUT_MS = 6500L
        private const val SPEECH_ECHO_SETTLE_MS = 160L
        private const val COMMAND_NO_SPEECH_TIMEOUT_MS = BackgroundCommandPolicy.COMMAND_NO_SPEECH_TIMEOUT_MS
        private const val BACKGROUND_CONNECT_TIMEOUT_MS = 12_000L
        const val NOTIFICATION_ID = 7001
        const val WAKE_ALERT_NOTIFICATION_ID = 7002
        const val ACTION_START = "com.zoni.jarvis.assistant.ACTION_START_SERVICE"
        const val ACTION_START_WAKE_WORD = "com.zoni.jarvis.assistant.ACTION_START_WAKE_WORD"
        const val ACTION_PAUSE_WAKE_WORD = "com.zoni.jarvis.assistant.ACTION_PAUSE_WAKE_WORD"
        const val ACTION_RESUME_WAKE_WORD = "com.zoni.jarvis.assistant.ACTION_RESUME_WAKE_WORD"
        const val ACTION_UPDATE_VOICE_STATE = "com.zoni.jarvis.assistant.ACTION_UPDATE_VOICE_STATE"
        const val ACTION_ACTIVATE_BACKGROUND_COMMAND = "com.zoni.jarvis.assistant.ACTION_ACTIVATE_BACKGROUND_COMMAND"
        const val ACTION_INTERRUPT_SPEECH = "com.zoni.jarvis.assistant.ACTION_INTERRUPT_SPEECH"
        const val ACTION_STOP = "com.zoni.jarvis.assistant.ACTION_STOP_SERVICE"
        const val EXTRA_STATUS_TEXT = "extra_status_text"
        const val EXTRA_WAKE_PHRASE = "extra_wake_phrase"
        const val EXTRA_FORCE_RESTART = "extra_force_restart"
        const val EXTRA_VOICE_STATE = "extra_voice_state"
        const val EXTRA_DISABLE_PREF = "extra_disable_pref"
        const val EXTRA_ACTIVATION_SOURCE = "extra_activation_source"

        @Volatile
        var isServiceRunning: Boolean = false
            private set

        @Volatile
        private var isInForeground: Boolean = false

        @Volatile
        private var isBackgroundLifecycleActive: Boolean = false

        @Volatile
        private var isForegroundVoicePaused: Boolean = false

        private val _statusFlow = MutableStateFlow(WakeWordStatusSnapshot())
        val statusFlow: StateFlow<WakeWordStatusSnapshot> = _statusFlow.asStateFlow()

        private val _wakeWordEvents = MutableSharedFlow<WakeWordDetectionEvent>(extraBufferCapacity = 8)
        val wakeWordEvents: SharedFlow<WakeWordDetectionEvent> = _wakeWordEvents.asSharedFlow()

        fun isBackgroundCommandModeActive(): Boolean =
            isServiceRunning && (isBackgroundLifecycleActive || _statusFlow.value.commandMicrophoneReady)

        fun isPausedForForegroundVoice(): Boolean =
            isServiceRunning && isForegroundVoicePaused

        fun isWakeWordListeningActive(): Boolean =
            isServiceRunning &&
                _statusFlow.value.listening &&
                _statusFlow.value.voiceState == VoiceLifecycleState.WAKE_WORD_LISTENING

        fun hasMicPermission(context: Context): Boolean =
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                PackageManager.PERMISSION_GRANTED

        fun hasNotificationPermission(context: Context): Boolean =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                    PackageManager.PERMISSION_GRANTED
            } else {
                true
            }

        fun cancelWakeActivationNotification(context: Context) {
            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.cancel(WAKE_ALERT_NOTIFICATION_ID)
            } catch (_: Exception) {
            }
        }

        fun getCurrentStatusSnapshot(context: Context): WakeWordStatusSnapshot {
            val prefs = ZoniPreferences(context.applicationContext)
            val cur = _statusFlow.value
            val enabled = prefs.isWakeWordEnabledSync() || cur.wakeWordEnabled
            val phrase = prefs.getWakePhraseSync()
            return cur.copy(
                wakeWordEnabled = enabled,
                backgroundServiceRunning = isServiceRunning,
                wakePhrase = phrase,
                micPermissionGranted = hasMicPermission(context),
                notificationPermissionGranted = hasNotificationPermission(context),
                voiceState = if (!enabled && !isServiceRunning && cur.voiceState == VoiceLifecycleState.WAKE_WORD_LISTENING) {
                    VoiceLifecycleState.DISABLED
                } else {
                    cur.voiceState
                }
            )
        }

        fun start(context: Context, statusText: String? = null): Boolean {
            if (!hasMicPermission(context)) {
                _statusFlow.value = getCurrentStatusSnapshot(context).copy(
                    voiceState = VoiceLifecycleState.ERROR,
                    diagnosticStage = WakeDiagnosticStage.ERROR.name,
                    lastError = "Microphone permission (RECORD_AUDIO) is required."
                )
                return false
            }
            val intent = Intent(context, ZoniForegroundService::class.java).apply {
                action = ACTION_START
                statusText?.let { putExtra(EXTRA_STATUS_TEXT, it) }
            }
            return dispatchForegroundServiceIntent(context, intent)
        }

        /**
         * Silently triggers Background Continuous Command Mode from a hardware Volume Button gesture
         * or Accessibility shortcut WITHOUT launching MainActivity, Dashboard, or WebView.
         */
        fun activateBackgroundCommandModeFromGesture(
            context: Context,
            sourceLabel: String = "volume_button"
        ): Boolean {
            if (!hasMicPermission(context)) {
                _statusFlow.value = getCurrentStatusSnapshot(context).copy(
                    voiceState = VoiceLifecycleState.ERROR,
                    diagnosticStage = WakeDiagnosticStage.ERROR.name,
                    lastError = "Microphone permission (RECORD_AUDIO) is required for background command mode."
                )
                return false
            }
            val intent = Intent(context, ZoniForegroundService::class.java).apply {
                action = ACTION_ACTIVATE_BACKGROUND_COMMAND
                putExtra(EXTRA_ACTIVATION_SOURCE, sourceLabel)
            }
            if (isServiceRunning && isInForeground) {
                return try {
                    context.startService(intent)
                    true
                } catch (_: Exception) {
                    dispatchForegroundServiceIntent(context, intent)
                }
            }
            return dispatchForegroundServiceIntent(context, intent)
        }

        fun startWakeWordListening(
            context: Context,
            wakePhrase: String? = null,
            forceRestart: Boolean = false
        ): String {
            if (!hasMicPermission(context)) {
                val err = "Microphone permission (RECORD_AUDIO) is required before enabling wake-word listening."
                _statusFlow.value = getCurrentStatusSnapshot(context).copy(
                    wakeWordEnabled = false,
                    backgroundServiceRunning = false,
                    listening = false,
                    backgroundCommandMode = false,
                    commandMicrophoneReady = false,
                    voiceState = VoiceLifecycleState.ERROR,
                    diagnosticStage = WakeDiagnosticStage.ERROR.name,
                    lastError = err
                )
                return JSONObject()
                    .put("success", false)
                    .put("status", "permission_missing")
                    .put("message", err)
                    .put("snapshot", JSONObject(_statusFlow.value.toJson()))
                    .toString()
            }

            val prefs = ZoniPreferences(context.applicationContext)
            val phrase = wakePhrase?.trim()?.ifBlank { null } ?: prefs.getWakePhraseSync()
            prefs.setWakeWordEnabledSync(true)
            prefs.setBackgroundListeningEnabledSync(true)
            prefs.setWakePhraseSync(phrase)

            val intent = Intent(context, ZoniForegroundService::class.java).apply {
                action = ACTION_START_WAKE_WORD
                putExtra(EXTRA_WAKE_PHRASE, phrase)
                putExtra(EXTRA_FORCE_RESTART, forceRestart)
            }
            val ok = dispatchForegroundServiceIntent(context, intent)
            val snap = getCurrentStatusSnapshot(context)
            return JSONObject()
                .put("success", ok)
                .put("status", if (ok) "wake_word_starting" else "foreground_start_blocked")
                .put(
                    "message",
                    if (ok) "Zoni AI background wake-word listening started for \"$phrase\"."
                    else snap.lastError.ifBlank { "Android prevented starting microphone foreground service." }
                )
                .put("snapshot", JSONObject(snap.toJson()))
                .toString()
        }

        fun updateWakeConfiguration(
            context: Context,
            wakePhrase: String? = null
        ): String {
            val prefs = ZoniPreferences(context.applicationContext)
            val nextPhrase = wakePhrase?.trim()?.take(32)?.ifBlank { null } ?: prefs.getWakePhraseSync()
            prefs.setWakePhraseSync(nextPhrase)

            if (isServiceRunning && prefs.isWakeWordEnabledSync() && hasMicPermission(context)) {
                return startWakeWordListening(
                    context = context,
                    wakePhrase = nextPhrase,
                    forceRestart = true
                )
            }
            val snap = getCurrentStatusSnapshot(context)
            return JSONObject()
                .put("success", true)
                .put("status", "wake_config_updated")
                .put("wakePhrase", nextPhrase)
                .put("message", "Wake configuration saved for \"$nextPhrase\".")
                .put("snapshot", JSONObject(snap.toJson()))
                .toString()
        }

        fun pauseWakeWordForConversation(context: Context, state: VoiceLifecycleState = VoiceLifecycleState.ACTIVATING) {
            if (!isServiceRunning) return
            val intent = Intent(context, ZoniForegroundService::class.java).apply {
                action = ACTION_PAUSE_WAKE_WORD
                putExtra(EXTRA_VOICE_STATE, state.name)
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
            }
        }

        fun resumeWakeWordAfterConversation(context: Context) {
            val prefs = ZoniPreferences(context.applicationContext)
            if (!prefs.isWakeWordEnabledSync() && !prefs.isBackgroundListeningEnabledSync()) return
            if (!hasMicPermission(context)) return
            val intent = Intent(context, ZoniForegroundService::class.java).apply {
                action = ACTION_RESUME_WAKE_WORD
            }
            if (isServiceRunning && isInForeground) {
                try {
                    context.startService(intent)
                    return
                } catch (_: Exception) {
                }
            }
            dispatchForegroundServiceIntent(context, intent)
        }

        fun updateVoiceState(context: Context, state: VoiceLifecycleState) {
            val curState = _statusFlow.value.voiceState
            val wakeArmedOrRecovering = isWakeWordListeningActive() ||
                (isServiceRunning && curState == VoiceLifecycleState.RECONNECTING)
            if ((isBackgroundCommandModeActive() || wakeArmedOrRecovering) &&
                (state == VoiceLifecycleState.IDLE ||
                    state == VoiceLifecycleState.DISABLED ||
                    state == VoiceLifecycleState.ERROR)
            ) {
                return
            }
            val cur = getCurrentStatusSnapshot(context)
            _statusFlow.value = cur.copy(voiceState = state)
            if (isServiceRunning) {
                val intent = Intent(context, ZoniForegroundService::class.java).apply {
                    action = ACTION_UPDATE_VOICE_STATE
                    putExtra(EXTRA_VOICE_STATE, state.name)
                }
                try {
                    context.startService(intent)
                } catch (_: Exception) {
                }
            }
        }

        fun stop(context: Context, disablePreference: Boolean = false): String {
            if (disablePreference) {
                val prefs = ZoniPreferences(context.applicationContext)
                prefs.setWakeWordEnabledSync(false)
                prefs.setBackgroundListeningEnabledSync(false)
            }
            if (isServiceRunning) {
                val intent = Intent(context, ZoniForegroundService::class.java).apply {
                    action = ACTION_STOP
                    putExtra(EXTRA_DISABLE_PREF, disablePreference)
                }
                try {
                    context.startService(intent)
                } catch (_: Exception) {
                    context.stopService(Intent(context, ZoniForegroundService::class.java))
                }
            }
            val snap = getCurrentStatusSnapshot(context).copy(
                wakeWordEnabled = if (disablePreference) false else _statusFlow.value.wakeWordEnabled,
                backgroundServiceRunning = false,
                listening = false,
                backgroundCommandMode = false,
                voiceState = if (disablePreference) VoiceLifecycleState.DISABLED else VoiceLifecycleState.IDLE,
                lastError = ""
            )
            _statusFlow.value = snap
            return JSONObject()
                .put("success", true)
                .put("status", "stopped")
                .put("message", "Zoni AI microphone listening service stopped.")
                .put("snapshot", JSONObject(snap.toJson()))
                .toString()
        }

        private fun dispatchForegroundServiceIntent(context: Context, intent: Intent): Boolean {
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
                true
            } catch (e: Exception) {
                val msg = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                    e is ForegroundServiceStartNotAllowedException
                ) {
                    "Android ${Build.VERSION.RELEASE} restricts starting microphone foreground service from background. Open Zoni AI to re-arm listening."
                } else {
                    "Could not start Zoni foreground service: ${e.message}"
                }
                Log.e(TAG, msg, e)
                _statusFlow.value = getCurrentStatusSnapshot(context).copy(
                    backgroundServiceRunning = false,
                    listening = false,
                    backgroundCommandMode = false,
                    voiceState = VoiceLifecycleState.ERROR,
                    lastError = msg
                )
                false
            }
        }
    }
}
