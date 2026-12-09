package com.zoni.jarvis.assistant

import com.zoni.jarvis.assistant.action.AllowedActionType
import com.zoni.jarvis.assistant.domain.CommandDispatcher
import com.zoni.jarvis.assistant.domain.VoiceCommand
import com.zoni.jarvis.assistant.service.AppLaunchWakeAction
import com.zoni.jarvis.assistant.service.BackgroundAssistantEvent
import com.zoni.jarvis.assistant.service.BackgroundAssistantMode
import com.zoni.jarvis.assistant.service.BackgroundCommandPolicy
import com.zoni.jarvis.assistant.service.VoiceCommandActionMapper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * JVM unit tests verifying ZONI AI's Background Voice Assistant lifecycle,
 * direct activation into Continuous Command Mode, zero-popup/zero-Activity-launch guarantee,
 * stop phrases, and CommandDispatcher integration.
 */
class BackgroundVoiceAssistantTest {

    private val dispatcher = CommandDispatcher()

    @Test
    fun stopAckPhraseMatchesExactBengaliRequirement() {
        assertEquals("ঠিক আছে।", BackgroundCommandPolicy.STOP_ACK_PHRASE)
    }

    @Test
    fun wakeWordTransitionsDirectlyToContinuousCommandModeWithoutOpeningActivityOrPostingNotification() {
        val t1 = BackgroundCommandPolicy.reduce(
            BackgroundAssistantMode.WAKE_WORD_LISTENING,
            BackgroundAssistantEvent.WakeWordDetected()
        )
        assertEquals(BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE, t1.nextMode)
        assertFalse("MainActivity must NEVER auto-open on wake word", t1.shouldOpenActivity)
        assertFalse("Wake response notification must NEVER be posted", t1.shouldPostWakeNotification)
        assertTrue("Continuous command mode mic must start immediately on wake", t1.shouldStartContinuousMic)
    }

    @Test
    fun continuousCommandModeStaysActiveAcrossConsecutiveCommandsUntilStopPhrase() {
        var mode = BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE

        val afterCmd1 = BackgroundCommandPolicy.reduce(mode, BackgroundAssistantEvent.CommandCompleted)
        assertEquals(BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE, afterCmd1.nextMode)
        assertTrue(afterCmd1.shouldStartContinuousMic)
        assertFalse(afterCmd1.shouldResumeWakeWord)
        assertFalse(afterCmd1.shouldOpenActivity)
        mode = afterCmd1.nextMode

        val afterGeminiTurn = BackgroundCommandPolicy.reduce(mode, BackgroundAssistantEvent.GeminiTurnCompleted)
        assertEquals(BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE, afterGeminiTurn.nextMode)
        assertTrue(afterGeminiTurn.shouldStartContinuousMic)
        assertFalse(afterGeminiTurn.shouldResumeWakeWord)
        mode = afterGeminiTurn.nextMode

        val afterStop = BackgroundCommandPolicy.reduce(mode, BackgroundAssistantEvent.StopPhraseDetected)
        assertEquals(BackgroundAssistantMode.WAKE_WORD_LISTENING, afterStop.nextMode)
        assertEquals("ঠিক আছে।", afterStop.spokenFarewell)
        assertTrue("Background Gemini Live must stop on stop phrase", afterStop.shouldStopBackgroundLive)
        assertTrue("Wake word listening must resume on stop phrase", afterStop.shouldResumeWakeWord)
        assertFalse(afterStop.shouldOpenActivity)
        assertFalse(afterStop.shouldPostWakeNotification)

        val afterCallInterrupt = BackgroundCommandPolicy.reduce(mode, BackgroundAssistantEvent.AudioFocusLostOrCallStarted)
        assertEquals(BackgroundAssistantMode.WAKE_WORD_LISTENING, afterCallInterrupt.nextMode)
        assertNull("Call/audio focus interruption must NOT speak stop farewell", afterCallInterrupt.spokenFarewell)
    }

    @Test
    fun stopCommandModePhrasesRecognizedInBengaliEnglishAndHindi() {
        val validStops = listOf(
            "ধন্যবাদ জনি",
            "ধন্যবাদ জনি।",
            "ধন্যবাদ জোনি",
            "ধন্যবাদ জোনি।",
            "অনেক ধন্যবাদ জোনি",
            "ঠিক আছে ধন্যবাদ জনি",
            "ঘুমাও জনি",
            "ঘুমাও জোনি",
            "ঘুমাও জনী",
            "জনি ঘুমাও",
            "sleep johnny",
            "go to sleep johnny",
            "Stop Listening",
            "Stop Listening Johnny",
            "Johnny stop listening",
            "stop listening zoni",
            "Please stop listening",
            "Thank you Johnny",
            "Thank you Zoni",
            "শোনা বন্ধ করো",
            "কমান্ড মোড বন্ধ করো",
            "धन्यवाद ज़ोनी"
        )
        for (phrase in validStops) {
            assertTrue("Expected stop phrase to match: $phrase", BackgroundCommandPolicy.isStopCommandModePhrase(phrase))
            val parsed = dispatcher.parseCommand(phrase)
            assertTrue("CommandDispatcher must parse '$phrase' as StopCommandMode", parsed is VoiceCommand.StopCommandMode)
        }
    }

    @Test
    fun normalDeviceCommandsAreNeverMistakenForStopCommandMode() {
        val normalCommands = listOf(
            "Stop the video",
            "ভিডিওটি স্টপ করো",
            "টর্চ বন্ধ করো",
            "ইউটিউব খোলো",
            "রহিমকে কল করো",
            "Open WhatsApp",
            "Turn on flashlight"
        )
        for (cmd in normalCommands) {
            assertFalse("Command must NOT stop continuous command mode: $cmd", BackgroundCommandPolicy.isStopCommandModePhrase(cmd))
            val parsed = dispatcher.parseCommand(cmd)
            assertFalse("CommandDispatcher must NOT classify '$cmd' as StopCommandMode", parsed is VoiceCommand.StopCommandMode)
        }
    }

    @Test
    fun foregroundVoiceHandoffPausesBackgroundAndResumesWakeWordAfterward() {
        val paused = BackgroundCommandPolicy.reduce(
            BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE,
            BackgroundAssistantEvent.ForegroundVoiceStarted
        )
        assertEquals(BackgroundAssistantMode.PAUSED_FOR_FOREGROUND_APP, paused.nextMode)
        assertTrue(paused.shouldStopBackgroundLive)
        assertFalse(paused.shouldOpenActivity)

        val resumed = BackgroundCommandPolicy.reduce(
            paused.nextMode,
            BackgroundAssistantEvent.ForegroundVoiceStopped
        )
        assertEquals(BackgroundAssistantMode.WAKE_WORD_LISTENING, resumed.nextMode)
        assertTrue(resumed.shouldResumeWakeWord)
        assertFalse(resumed.shouldOpenActivity)
    }

    @Test
    fun sharedVoiceCommandActionMapperCoversCoreDeviceActions() {
        val torchReq = VoiceCommandActionMapper.toTypedActionRequest(VoiceCommand.ToggleFlashlight(true))
        assertNotNull(torchReq)
        assertEquals(AllowedActionType.FLASHLIGHT_CONTROL, torchReq?.actionType)
        assertEquals("true", torchReq?.arguments?.get("enable"))

        val ytReq = VoiceCommandActionMapper.toTypedActionRequest(
            VoiceCommand.AppSearchWorkflow("YouTube", "Rabindra Sangeet")
        )
        assertNotNull(ytReq)
        assertEquals(AllowedActionType.SEARCH_YOUTUBE, ytReq?.actionType)
        assertEquals("Rabindra Sangeet", ytReq?.arguments?.get("query"))

        val webReq = VoiceCommandActionMapper.toTypedActionRequest(
            VoiceCommand.AppSearchWorkflow("Chrome", "weather Kolkata")
        )
        assertNotNull(webReq)
        assertEquals(AllowedActionType.SEARCH_WEB, webReq?.actionType)
        assertEquals("weather Kolkata", webReq?.arguments?.get("query"))

        val stopReq = VoiceCommandActionMapper.toTypedActionRequest(VoiceCommand.StopCommandMode("ধন্যবাদ জোনি"))
        assertNull("StopCommandMode is handled by lifecycle state machine, not DeviceActionExecutor", stopReq)
    }

    @Test
    fun openingAppAutomaticallyArmsBackgroundWakeWordWithoutDisruptingSessions() {
        assertEquals(
            AppLaunchWakeAction.START_WAKE_WORD,
            BackgroundCommandPolicy.decideAppLaunchWakeAction(
                hasMicPermission = true,
                isServiceRunning = false,
                isWakeWordListening = false,
                isBackgroundCommandActive = false,
                isForegroundLiveVoiceActive = false,
                isFreshAppLaunch = true,
                userExplicitlyStoppedInSession = false
            )
        )
        assertEquals(
            AppLaunchWakeAction.START_WAKE_WORD,
            BackgroundCommandPolicy.decideAppLaunchWakeAction(
                hasMicPermission = true,
                isServiceRunning = false,
                isWakeWordListening = false,
                isBackgroundCommandActive = false,
                isForegroundLiveVoiceActive = false,
                isFreshAppLaunch = true,
                userExplicitlyStoppedInSession = true
            )
        )
        assertEquals(
            AppLaunchWakeAction.RESPECT_USER_STOP,
            BackgroundCommandPolicy.decideAppLaunchWakeAction(
                hasMicPermission = true,
                isServiceRunning = false,
                isWakeWordListening = false,
                isBackgroundCommandActive = false,
                isForegroundLiveVoiceActive = false,
                isFreshAppLaunch = false,
                userExplicitlyStoppedInSession = true
            )
        )
        assertEquals(
            AppLaunchWakeAction.REQUEST_MIC_PERMISSION,
            BackgroundCommandPolicy.decideAppLaunchWakeAction(
                hasMicPermission = false,
                isServiceRunning = false,
                isWakeWordListening = false,
                isBackgroundCommandActive = false,
                isForegroundLiveVoiceActive = false,
                isFreshAppLaunch = true,
                userExplicitlyStoppedInSession = false
            )
        )
        assertEquals(
            AppLaunchWakeAction.KEEP_CURRENT_SESSION,
            BackgroundCommandPolicy.decideAppLaunchWakeAction(
                hasMicPermission = true,
                isServiceRunning = true,
                isWakeWordListening = true,
                isBackgroundCommandActive = false,
                isForegroundLiveVoiceActive = false,
                isFreshAppLaunch = true,
                userExplicitlyStoppedInSession = false
            )
        )
    }

    @Test
    fun voiceCommandActionMapperMapsCreateReminderWithNotificationPermission() {
        val cmd = VoiceCommand.CreateReminder(note = "Take medicine", timeLabel = "8 PM")
        val req = VoiceCommandActionMapper.toTypedActionRequest(cmd)
        assertNotNull(req)
        assertEquals(AllowedActionType.CREATE_REMINDER, req!!.actionType)
        assertEquals("Take medicine", req.arguments["note"])
        assertEquals("8 PM", req.arguments["time"])
        assertTrue(req.requiredPermissions.contains("POST_NOTIFICATIONS"))
    }

    @Test
    fun fullContinuousCommandSessionReturnsCleanlyToWakeWordListeningOnStopPhrase() {
        // Wake detected -> Continuous Command Mode directly with command mic active
        val t1 = BackgroundCommandPolicy.reduce(
            BackgroundAssistantMode.WAKE_WORD_LISTENING,
            BackgroundAssistantEvent.WakeWordDetected()
        )
        assertEquals(BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE, t1.nextMode)
        assertTrue(t1.shouldStartContinuousMic)
        assertFalse(t1.shouldOpenActivity)
        assertFalse(t1.shouldPostWakeNotification)

        // Consecutive commands keep Continuous Command Mode alive
        val t2 = BackgroundCommandPolicy.reduce(t1.nextMode, BackgroundAssistantEvent.CommandCompleted)
        assertEquals(BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE, t2.nextMode)
        val t3 = BackgroundCommandPolicy.reduce(t2.nextMode, BackgroundAssistantEvent.GeminiTurnCompleted)
        assertEquals(BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE, t3.nextMode)

        // Explicit Bengali/English stop phrase returns to WAKE_WORD_LISTENING with "ঠিক আছে।"
        assertTrue(BackgroundCommandPolicy.isStopCommandModePhrase("ধন্যবাদ জনি"))
        assertTrue(BackgroundCommandPolicy.isStopCommandModePhrase("ঘুমাও জনি"))
        assertTrue(BackgroundCommandPolicy.isStopCommandModePhrase("Stop Listening"))
        val t4 = BackgroundCommandPolicy.reduce(t3.nextMode, BackgroundAssistantEvent.StopPhraseDetected)
        assertEquals(BackgroundAssistantMode.WAKE_WORD_LISTENING, t4.nextMode)
        assertEquals("ঠিক আছে।", t4.spokenFarewell)
        assertTrue(t4.shouldResumeWakeWord)
        assertTrue(t4.shouldStopBackgroundLive)
    }

    @Test
    fun sevenSecondNoSpeechTimeoutAndAssistantResponseCompletionResumeWakeWordAutomatically() {
        assertEquals(7000L, BackgroundCommandPolicy.COMMAND_NO_SPEECH_TIMEOUT_MS)

        // Localized wake greeting strings match exact Bengali / English / Hindi specs
        assertEquals("হ্যাঁ বলো, শুনছি।", BackgroundCommandPolicy.localizedWakeGreetingText("bn-BD"))
        assertEquals("Yes, tell me", BackgroundCommandPolicy.localizedWakeGreetingText("en-US"))
        assertEquals("हाँ, बताइए", BackgroundCommandPolicy.localizedWakeGreetingText("hi-IN"))

        // 7-second no-speech timeout restores standby and resumes wake word cleanly
        val afterTimeout = BackgroundCommandPolicy.reduce(
            BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE,
            BackgroundAssistantEvent.CommandNoSpeechTimeout
        )
        assertEquals(BackgroundAssistantMode.WAKE_WORD_LISTENING, afterTimeout.nextMode)
        assertTrue(afterTimeout.shouldStopBackgroundLive)
        assertTrue(afterTimeout.shouldResumeWakeWord)
        assertNull(afterTimeout.spokenFarewell)
        assertFalse(afterTimeout.shouldOpenActivity)

        // After assistant finishes speaking response, automatically returns to passive wake listening
        val afterPlayback = BackgroundCommandPolicy.reduce(
            BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE,
            BackgroundAssistantEvent.AssistantResponseCompleted
        )
        assertEquals(BackgroundAssistantMode.WAKE_WORD_LISTENING, afterPlayback.nextMode)
        assertTrue(afterPlayback.shouldStopBackgroundLive)
        assertTrue(afterPlayback.shouldResumeWakeWord)
        assertNull(afterPlayback.spokenFarewell)
        assertFalse(afterPlayback.shouldOpenActivity)
    }
}
