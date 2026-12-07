package com.zoni.jarvis.assistant

import com.zoni.jarvis.assistant.action.ActionProtocolValidator
import com.zoni.jarvis.assistant.action.AllowedActionType
import com.zoni.jarvis.assistant.domain.CommandDispatcher
import com.zoni.jarvis.assistant.domain.VoiceCommand
import com.zoni.jarvis.assistant.wakeword.AcousticWakeGate
import com.zoni.jarvis.assistant.wakeword.VoiceLifecycleState
import com.zoni.jarvis.assistant.wakeword.WakeListeningMode
import com.zoni.jarvis.assistant.wakeword.WakeListeningStrategyPolicy
import com.zoni.jarvis.assistant.wakeword.WakeWordConfig
import com.zoni.jarvis.assistant.wakeword.WakeWordMatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin

/**
 * Pure JVM unit tests for:
 * 1. On-Device Wake Word Matcher (single configurable wake phrase, false-trigger rejection, cooldown, wake stripping)
 * 2. On-Device Stage-1 AcousticWakeGate (silence rejection, wake burst detection, long monologue rejection)
 * 3. Unified 13-State VoiceLifecycleState
 * 4. Incoming & Active Phone Call Control parsing and action allowlist validation
 */
class WakeWordAndCallControlTest {

    private val dispatcher = CommandDispatcher()

    @Test
    fun wakeWordMatcherAcceptsConfiguredEnglishAndBengaliWakePhrase() {
        val en = WakeWordMatcher.evaluateCandidate("Johnny", 0.92f)
        assertTrue(en.matched)
        assertTrue(en.confidence >= 0.72f)
        assertEquals("", en.remainingCommand)

        val enLower = WakeWordMatcher.evaluateCandidate("johnny", 0.90f)
        assertTrue(enLower.matched)

        val enHyphen = WakeWordMatcher.evaluateCandidate("JOHN-NY", 0.90f)
        assertTrue("Expected JOHN-NY to normalize to johnny", enHyphen.matched)

        val heyEn = WakeWordMatcher.evaluateCandidate("Hey Johnny", 0.92f)
        assertTrue(heyEn.matched)
        assertEquals("", heyEn.remainingCommand)

        val heyEnLower = WakeWordMatcher.evaluateCandidate("hey johnny open WhatsApp", 0.92f)
        assertTrue(heyEnLower.matched)
        assertEquals("open whatsapp", heyEnLower.remainingCommand)

        val bnConfig = WakeWordConfig(wakePhrase = "জনি")
        val bn = WakeWordMatcher.evaluateCandidate("জনি", 0.90f, bnConfig)
        assertTrue(bn.matched)
        assertEquals("", bn.remainingCommand)

        val bnWithCmd = WakeWordMatcher.evaluateCandidate("জনি, ইউটিউব খোলো", 0.90f, bnConfig)
        assertTrue(bnWithCmd.matched)
        assertEquals("ইউটিউব খোলো", bnWithCmd.remainingCommand)

        val heyBn = WakeWordMatcher.evaluateCandidate("হে জনি", 0.92f, bnConfig)
        assertTrue(heyBn.matched)
        assertEquals("", heyBn.remainingCommand)

        val heyBnWithCmd = WakeWordMatcher.evaluateCandidate("হে জনি, টর্চ জ্বালাও", 0.92f, bnConfig)
        assertTrue(heyBnWithCmd.matched)
        assertEquals("টর্চ জ্বালাও", heyBnWithCmd.remainingCommand)
    }

    @Test
    fun wakeWordMatcherAcceptsAllJohnnyZoniAndPhoneticVariationsIndependently() {
        val supportedPhrases = listOf(
            "Hey Johnny", "Johnny", "hey johnny",
            "Hey Zoni", "Zoni", "hey zoni",
            "Hey Joni", "Joni",
            "Hey Johny", "Johny",
            "Hey Zony", "Zony",
            "জনি", "হে জনি", "হেই জনি",
            "জোনি", "জোনী", "হে জোনি", "হেই জোনি"
        )
        for (phrase in supportedPhrases) {
            val res = WakeWordMatcher.evaluateCandidate(phrase, 0.92f)
            assertTrue("Expected '$phrase' to match (rejected: ${res.rejectedReason})", res.matched)
            assertEquals("", res.remainingCommand)
        }

        val inlineCmd = WakeWordMatcher.evaluateCandidate("Hey Johnny, what time is it?", 0.94f)
        assertTrue(inlineCmd.matched)
        assertEquals("what time is it", inlineCmd.remainingCommand)

        val inlineZoniCmd = WakeWordMatcher.evaluateCandidate("Hey Zoni open YouTube", 0.94f)
        assertTrue(inlineZoniCmd.matched)
        assertEquals("open youtube", inlineZoniCmd.remainingCommand)
    }

    @Test
    fun wakeWordMatcherRejectsUnrelatedSpeechLowConfidenceAndCooldownDuplicates() {
        val unrelatedAndConfusable = listOf(
            "Hello how are you today",
            "What is the weather in Dhaka",
            "তুমি কেমন আছো",
            "আজকের খবর বলো",
            "Open YouTube please",
            "soni",
            "sooni",
            "zone",
            "tony",
            "sony",
            "pony",
            "sunny",
            "honey",
            "money",
            "journey"
        )
        for (phrase in unrelatedAndConfusable) {
            val res = WakeWordMatcher.evaluateCandidate(phrase, 0.99f)
            assertFalse("Must NOT wake on '$phrase'", res.matched)
            assertEquals("wake_phrase_not_present", res.rejectedReason)
        }

        // Low confidence rejected on a valid variant
        val lowConf = WakeWordMatcher.evaluateCandidate(
            rawTranscript = "johny",
            recognizerConfidence = 0.25f,
            config = WakeWordConfig(confidenceThreshold = 0.72f)
        )
        assertFalse(lowConf.matched)
        assertEquals("below_confidence_threshold", lowConf.rejectedReason)

        // Cooldown prevents duplicate triggers
        val duringCooldown = WakeWordMatcher.evaluateCandidate(
            rawTranscript = "Johnny",
            recognizerConfidence = 0.95f,
            config = WakeWordConfig(cooldownMs = 2500L),
            lastTriggerAtMs = 10_000L,
            nowMs = 11_200L
        )
        assertFalse(duringCooldown.matched)
        assertEquals("cooldown_active", duringCooldown.rejectedReason)

        // Allowed once cooldown expires
        val afterCooldown = WakeWordMatcher.evaluateCandidate(
            rawTranscript = "Johnny",
            recognizerConfidence = 0.95f,
            config = WakeWordConfig(cooldownMs = 2500L),
            lastTriggerAtMs = 10_000L,
            nowMs = 13_000L
        )
        assertTrue(afterCooldown.matched)
    }

    @Test
    fun wakeWordMatcherSupportsFutureCustomPhraseAndStripsWakePhrase() {
        val customConfig = WakeWordConfig(wakePhrase = "Jarvis")
        assertTrue(WakeWordMatcher.evaluateCandidate("Jarvis", 0.95f, customConfig).matched)
        assertFalse(WakeWordMatcher.evaluateCandidate("Johnny", 0.95f, customConfig).matched)
        assertFalse(WakeWordMatcher.evaluateCandidate("Zoni", 0.95f, customConfig).matched)

        val explicitZoniConfig = WakeWordConfig(wakePhrase = "Zoni")
        assertTrue(WakeWordMatcher.evaluateCandidate("Zoni", 0.95f, explicitZoniConfig).matched)
        assertTrue(WakeWordMatcher.evaluateCandidate("Hey Johnny", 0.95f, explicitZoniConfig).matched)

        // Bare wake phrase strips to empty so it is NEVER executed as an ordinary command
        assertEquals("", WakeWordMatcher.stripWakePhrase("Johnny"))
        assertEquals("", WakeWordMatcher.stripWakePhrase("JOHN-NY"))
        assertEquals("", WakeWordMatcher.stripWakePhrase("Hey Johnny"))
        assertEquals("", WakeWordMatcher.stripWakePhrase("Hey Zoni"))
        assertEquals("call mom", WakeWordMatcher.stripWakePhrase("Johnny call mom"))
        assertEquals("call mom", WakeWordMatcher.stripWakePhrase("Hey Johnny call mom"))
        assertEquals("", WakeWordMatcher.stripWakePhrase("জনি", "জনি"))
        assertEquals("", WakeWordMatcher.stripWakePhrase("হে জনি", "জনি"))
    }

    @Test
    fun acousticWakeGateRejectsSilenceAndDetectsShortVoiceBurst() {
        val gate = AcousticWakeGate(WakeWordConfig())
        val frameSize = 320 // 20ms at 16kHz
        val silence = ShortArray(frameSize) { 0 }

        // 300ms of pure silence should never trigger
        for (i in 0 until 15) {
            val analysis = gate.processPcm16Frame(silence)
            assertFalse(analysis.candidateReady)
        }

        // Synthesize a 440Hz speech-like tone (ZCR ~0.055 at 16kHz, well inside 0.012..0.42)
        val voiceFrame = ShortArray(frameSize) { idx ->
            (sin(2.0 * PI * 440.0 * idx / 16000.0) * 14000.0).toInt().toShort()
        }

        // Feed 400ms of voiced frames (20 frames x 20ms)
        var detected = false
        for (i in 0 until 20) {
            val a = gate.processPcm16Frame(voiceFrame)
            assertTrue("Expected voiced frame", a.isVoiceFrame)
            if (a.candidateReady) detected = true
        }
        assertFalse("Should wait for trailing silence before firing candidate", detected)

        // Feed 320ms of trailing silence (16 frames x 20ms >= 260ms)
        for (i in 0 until 16) {
            val a = gate.processPcm16Frame(silence)
            if (a.candidateReady) detected = true
        }
        assertTrue("Expected wake-length voice burst + trailing silence to trigger candidate", detected)
    }

    @Test
    fun voiceLifecycleStateDeclaresAll14UnifiedStates() {
        assertEquals(14, VoiceLifecycleState.entries.size)
        assertEquals(VoiceLifecycleState.GREETING, VoiceLifecycleState.fromString("greeting"))
        assertEquals(VoiceLifecycleState.WAKE_WORD_LISTENING, VoiceLifecycleState.fromString("wake_word_listening"))
        assertEquals(VoiceLifecycleState.IDLE, VoiceLifecycleState.fromString("unknown_state"))
    }

    @Test
    fun commandDispatcherAndValidatorHandleCallControlSafely() {
        // Answer incoming call
        assertTrue(dispatcher.parseCommand("কল রিসিভ করো") is VoiceCommand.AnswerIncomingCall)
        assertTrue(dispatcher.parseCommand("ফোন ধরো") is VoiceCommand.AnswerIncomingCall)
        assertTrue(dispatcher.parseCommand("Answer the call") is VoiceCommand.AnswerIncomingCall)
        assertTrue(dispatcher.parseCommand("कॉल उठाओ") is VoiceCommand.AnswerIncomingCall)

        // Reject incoming call
        assertTrue(dispatcher.parseCommand("ইনকামিং কল কেটে দাও") is VoiceCommand.RejectIncomingCall)
        assertTrue(dispatcher.parseCommand("Reject the call") is VoiceCommand.RejectIncomingCall)
        assertTrue(dispatcher.parseCommand("इनकमिंग कॉल काट दो") is VoiceCommand.RejectIncomingCall)

        // End active call
        assertTrue(dispatcher.parseCommand("কল কেটে দাও") is VoiceCommand.EndActiveCall)
        assertTrue(dispatcher.parseCommand("End the call") is VoiceCommand.EndActiveCall)
        assertTrue(dispatcher.parseCommand("Hang up") is VoiceCommand.EndActiveCall)

        // Unrelated speech must NOT trigger call control
        assertTrue(dispatcher.parseCommand("Tell me about phone calls") is VoiceCommand.GeminiGeneralQuery)
        assertTrue(dispatcher.parseCommand("আজকে অনেক কল এসেছে") is VoiceCommand.GeminiGeneralQuery)

        // ActionProtocolValidator allowlists all 3 call-control actions without routine confirmation
        for (toolName in listOf("answer_incoming_call", "reject_incoming_call", "end_active_call")) {
            assertNotNull(AllowedActionType.fromToolName(toolName))
            val (req, err) = ActionProtocolValidator.validate(toolName, emptyMap())
            assertNull(err)
            assertNotNull(req)
            assertFalse(req!!.requiresConfirmation)
        }
    }

    @Test
    fun wakeWordMatcherSupportsRepeatedJohnnyAndBengaliPhrasesWithoutLeakingRemainder() {
        val enRepeat = WakeWordMatcher.evaluateCandidate("Johnny, Johnny", 0.92f)
        assertTrue(enRepeat.matched)
        assertEquals("", enRepeat.remainingCommand)

        val enRepeatWithCmd = WakeWordMatcher.evaluateCandidate("Johnny Johnny open YouTube", 0.92f)
        assertTrue(enRepeatWithCmd.matched)
        assertEquals("open youtube", enRepeatWithCmd.remainingCommand)

        val bnConfig = WakeWordConfig(wakePhrase = "জনি")
        val bnRepeat = WakeWordMatcher.evaluateCandidate("জনি জনি", 0.92f, bnConfig)
        assertTrue(bnRepeat.matched)
        assertEquals("", bnRepeat.remainingCommand)

        val bnRepeatWithCmd = WakeWordMatcher.evaluateCandidate("জনি জনি ইউটিউব খোলো", 0.92f, bnConfig)
        assertTrue(bnRepeatWithCmd.matched)
        assertEquals("ইউটিউব খোলো", bnRepeatWithCmd.remainingCommand)

        // Duplicate wake prevention during cooldown window
        val now = 10_000L
        val dup = WakeWordMatcher.evaluateCandidate("Johnny", 0.95f, WakeWordConfig(), lastTriggerAtMs = now - 500L, nowMs = now)
        assertFalse(dup.matched)
        assertEquals("cooldown_active", dup.rejectedReason)

        // Unrelated conversation must be rejected
        assertFalse(WakeWordMatcher.evaluateCandidate("আজকের আবহাওয়া খুব সুন্দর", 0.95f).matched)
        assertFalse(WakeWordMatcher.evaluateCandidate("Good morning everyone how are you", 0.95f).matched)
    }

    @Test
    fun commandDispatcherParsesBengaliAndEnglishRemindersTasksAndSafeAppGuard() {
        // Bengali generic reminder -> CreateReminder with blank note so assistant asks follow-up instead of faking
        val genericReminder = dispatcher.parseCommand("একটা Reminder তৈরি করো।")
        assertTrue(genericReminder is VoiceCommand.CreateReminder)
        assertEquals("", (genericReminder as VoiceCommand.CreateReminder).note)

        // Detailed Bengali reminder
        val bnReminder = dispatcher.parseCommand("ওষুধ খাওয়ার একটা রিমাইন্ডার তৈরি করো")
        assertTrue(bnReminder is VoiceCommand.CreateReminder)
        assertTrue((bnReminder as VoiceCommand.CreateReminder).note.isNotBlank())

        // English reminder with time
        val enReminder = dispatcher.parseCommand("Remind me to call mom at 7 PM")
        assertTrue(enReminder is VoiceCommand.CreateReminder)
        assertEquals("call mom", (enReminder as VoiceCommand.CreateReminder).note.lowercase())
        assertEquals("7 pm", enReminder.timeLabel.lowercase())

        // Upcoming tasks in Bengali and English
        assertTrue(dispatcher.parseCommand("আমার পরবর্তী কাজগুলো বলো।") is VoiceCommand.ListUpcomingTasks)
        assertTrue(dispatcher.parseCommand("What are my upcoming tasks?") is VoiceCommand.ListUpcomingTasks)

        // Generic "open an app" asks which app instead of searching literally for "একটি অ্যাপ"
        val genericOpen = dispatcher.parseCommand("একটি অ্যাপ খোলো।")
        assertTrue(genericOpen is VoiceCommand.OpenApp)
        assertEquals("", (genericOpen as VoiceCommand.OpenApp).appQuery)

        // Specific app still resolves properly (raw Bengali query resolved later by AppNameResolver)
        val ytOpen = dispatcher.parseCommand("ইউটিউব খোলো")
        assertTrue(ytOpen is VoiceCommand.OpenApp)
        assertEquals("ইউটিউব", (ytOpen as VoiceCommand.OpenApp).appQuery)

        val enYtOpen = dispatcher.parseCommand("Open YouTube")
        assertTrue(enYtOpen is VoiceCommand.OpenApp)
        assertEquals("youtube", (enYtOpen as VoiceCommand.OpenApp).appQuery.lowercase())

        // Permission validation check for CREATE_REMINDER and disallowed action rejection
        val (remReq, remErr) = ActionProtocolValidator.validate("create_reminder", mapOf("note" to "Drink water"))
        assertNull(remErr)
        assertNotNull(remReq)
        assertTrue(remReq!!.requiredPermissions.contains("POST_NOTIFICATIONS"))

        val (blockedReq, blockedErr) = ActionProtocolValidator.validate("run_shell_command", mapOf("cmd" to "rm -rf /"))
        assertNull(blockedReq)
        assertNotNull(blockedErr)
        assertFalse(blockedErr!!.success)
        assertEquals("action_not_allowlisted", blockedErr.failureReason)
    }

    @Test
    fun wakeWordMatcherHandlesPrefixesTyposAndCalibratedSingleWordConfidence() {
        for (transcript in listOf("Johny", "Jonny", "Hi Johnny", "OK Johnny", "Hey Johnny")) {
            val res = WakeWordMatcher.evaluateCandidate(transcript, 0.94f)
            assertTrue("Expected variant '$transcript' to match", res.matched)
        }

        val bnConfig = WakeWordConfig(wakePhrase = "জনি")
        for (transcript in listOf("এই জনি", "ও জনি", "হ্যালো জনি", "হে জনি")) {
            val res = WakeWordMatcher.evaluateCandidate(transcript, 0.90f, bnConfig)
            assertTrue("Expected Bengali variant '$transcript' to match", res.matched)
        }

        // Single-word rank-0 confidence calibration rescues realistic 0.42f Android ASR score on configured phrase
        val calibratedRank0 = WakeListeningStrategyPolicy.calibrateRecognizerConfidence(0.42f, 0)
        assertEquals(0.52f, calibratedRank0, 0.001f)
        assertTrue(WakeWordMatcher.evaluateCandidate("জনি", calibratedRank0, bnConfig).matched)

        // Genuinely low confidence (< 0.40f) is NOT lifted and remains rejected
        val lowScore = WakeListeningStrategyPolicy.calibrateRecognizerConfidence(0.25f, 0)
        assertEquals(0.25f, lowScore, 0.001f)
        assertFalse(WakeWordMatcher.evaluateCandidate("johny", lowScore).matched)

        // Missing/zero score defaults to 0.85f
        assertEquals(0.85f, WakeListeningStrategyPolicy.calibrateRecognizerConfidence(null, 0), 0.001f)
        assertEquals(0.85f, WakeListeningStrategyPolicy.calibrateRecognizerConfidence(0f, 0), 0.001f)

        // Mode selection policy
        assertEquals(
            WakeListeningMode.CONTINUOUS_SPEECH_RECOGNIZER,
            WakeListeningStrategyPolicy.selectMode(
                sdkInt = 34,
                onDeviceRecognizerAvailable = true,
                audioSourcePipeUnsupported = false,
                offlineLanguagePackUnavailable = false,
                preferDirectContinuous = true
            )
        )
        assertEquals(
            WakeListeningMode.TWO_STAGE_AUDIO_PIPE,
            WakeListeningStrategyPolicy.selectMode(
                sdkInt = 34,
                onDeviceRecognizerAvailable = true,
                audioSourcePipeUnsupported = false,
                offlineLanguagePackUnavailable = false,
                preferDirectContinuous = false
            )
        )
        assertEquals(
            WakeListeningMode.CONTINUOUS_SPEECH_RECOGNIZER,
            WakeListeningStrategyPolicy.selectMode(
                sdkInt = 34,
                onDeviceRecognizerAvailable = true,
                audioSourcePipeUnsupported = false,
                offlineLanguagePackUnavailable = true,
                preferDirectContinuous = false
            )
        )
    }

    @Test
    fun acousticWakeGateDetectsSoftArmsLengthVoiceBurst() {
        val gate = AcousticWakeGate(WakeWordConfig())
        val frameSize = 320 // 20ms at 16kHz
        val quietAmbient = ShortArray(frameSize) { 0 }
        for (i in 0 until 10) {
            assertFalse(gate.processPcm16Frame(quietAmbient).candidateReady)
        }

        // Soft arm's-length voice (amplitude ~520 -> RMS ~0.0112, typical when VOICE_RECOGNITION AGC is off)
        val softVoice = ShortArray(frameSize) { idx ->
            (sin(2.0 * PI * 380.0 * idx / 16000.0) * 520.0).toInt().toShort()
        }
        var triggered = false
        // 160ms short single-word "জনি" burst (8 frames x 20ms)
        for (i in 0 until 8) {
            if (gate.processPcm16Frame(softVoice).candidateReady) triggered = true
        }
        // 240ms trailing silence (12 frames x 20ms >= 200ms)
        for (i in 0 until 12) {
            if (gate.processPcm16Frame(quietAmbient).candidateReady) triggered = true
        }
        assertTrue("Expected soft arm's-length 160ms 'জনি' burst to pass AcousticWakeGate", triggered)
    }
}
