package com.zoni.jarvis.assistant

import com.zoni.jarvis.assistant.action.ActionProtocolValidator
import com.zoni.jarvis.assistant.action.AllowedActionType
import com.zoni.jarvis.assistant.domain.CommandDispatcher
import com.zoni.jarvis.assistant.domain.VoiceCommand
import com.zoni.jarvis.assistant.wakeword.AcousticWakeGate
import com.zoni.jarvis.assistant.wakeword.VoiceLifecycleState
import com.zoni.jarvis.assistant.wakeword.WakeWordAliasIds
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
 * 1. On-Device JARVIS-style Wake Word Matcher ("Johnny" / "জনি" / "Hey Johnny" / "হে জনি", alias toggles, false-trigger rejection, cooldown, wake stripping)
 * 2. On-Device Stage-1 AcousticWakeGate (silence rejection, wake burst detection, long monologue rejection)
 * 3. Unified 13-State VoiceLifecycleState
 * 4. Incoming & Active Phone Call Control parsing and action allowlist validation
 */
class WakeWordAndCallControlTest {

    private val dispatcher = CommandDispatcher()

    @Test
    fun wakeWordMatcherAcceptsDefaultJohnnyPrimaryAndSecondaryAliases() {
        val en = WakeWordMatcher.evaluateCandidate("Johnny", 0.92f)
        assertTrue(en.matched)
        assertTrue(en.confidence >= 0.72f)
        assertEquals(WakeWordAliasIds.JOHNNY_EN, en.matchedAliasId)
        assertEquals("", en.remainingCommand)

        val enLower = WakeWordMatcher.evaluateCandidate("johnny", 0.90f)
        assertTrue(enLower.matched)
        assertEquals(WakeWordAliasIds.JOHNNY_EN, enLower.matchedAliasId)

        val enHyphen = WakeWordMatcher.evaluateCandidate("JOHN-NY", 0.90f)
        assertTrue("Expected JOHN-NY to normalize to johnny", enHyphen.matched)
        assertEquals(WakeWordAliasIds.JOHNNY_EN, enHyphen.matchedAliasId)

        val bn = WakeWordMatcher.evaluateCandidate("জনি", 0.90f)
        assertTrue(bn.matched)
        assertEquals(WakeWordAliasIds.JOHNNY_BN, bn.matchedAliasId)
        assertEquals("", bn.remainingCommand)

        val bnLong = WakeWordMatcher.evaluateCandidate("জনী", 0.90f)
        assertTrue(bnLong.matched)
        assertEquals(WakeWordAliasIds.JOHNNY_BN, bnLong.matchedAliasId)

        val bnWithCmd = WakeWordMatcher.evaluateCandidate("জনি, ইউটিউব খোলো", 0.90f)
        assertTrue(bnWithCmd.matched)
        assertEquals("ইউটিউব খোলো", bnWithCmd.remainingCommand)

        val heyEn = WakeWordMatcher.evaluateCandidate("Hey Johnny", 0.92f)
        assertTrue(heyEn.matched)
        assertEquals(WakeWordAliasIds.HEY_JOHNNY_EN, heyEn.matchedAliasId)
        assertEquals("", heyEn.remainingCommand)

        val heyEnLower = WakeWordMatcher.evaluateCandidate("hey johnny open WhatsApp", 0.92f)
        assertTrue(heyEnLower.matched)
        assertEquals(WakeWordAliasIds.HEY_JOHNNY_EN, heyEnLower.matchedAliasId)
        assertEquals("open whatsapp", heyEnLower.remainingCommand)

        val heyBn = WakeWordMatcher.evaluateCandidate("হে জনি", 0.92f)
        assertTrue(heyBn.matched)
        assertEquals(WakeWordAliasIds.HEY_JOHNNY_BN, heyBn.matchedAliasId)
        assertEquals("", heyBn.remainingCommand)

        val heyBnWithCmd = WakeWordMatcher.evaluateCandidate("হে জনি, টর্চ জ্বালাও", 0.92f)
        assertTrue(heyBnWithCmd.matched)
        assertEquals(WakeWordAliasIds.HEY_JOHNNY_BN, heyBnWithCmd.matchedAliasId)
        assertEquals("টর্চ জ্বালাও", heyBnWithCmd.remainingCommand)
    }

    @Test
    fun wakeWordMatcherRespectsIndividualAliasToggles() {
        val withoutHeyEn = WakeWordConfig(
            enabledAliases = setOf(
                WakeWordAliasIds.JOHNNY_EN,
                WakeWordAliasIds.JOHNNY_BN,
                WakeWordAliasIds.HEY_JOHNNY_BN
            )
        )
        assertFalse(WakeWordMatcher.evaluateCandidate("Hey Johnny", 0.95f, withoutHeyEn).matched)
        assertTrue(WakeWordMatcher.evaluateCandidate("Johnny", 0.95f, withoutHeyEn).matched)
        assertTrue(WakeWordMatcher.evaluateCandidate("জনি", 0.95f, withoutHeyEn).matched)
        assertTrue(WakeWordMatcher.evaluateCandidate("হে জনি", 0.95f, withoutHeyEn).matched)

        val allDisabled = WakeWordConfig(enabledAliases = emptySet())
        val disabledRes = WakeWordMatcher.evaluateCandidate("Johnny", 0.95f, allDisabled)
        assertFalse(disabledRes.matched)
        assertEquals("all_aliases_disabled", disabledRes.rejectedReason)
    }

    @Test
    fun wakeWordMatcherRejectsZoniUnrelatedSpeechLowConfidenceAndCooldownDuplicates() {
        val unrelatedAndConfusable = listOf(
            "Hello how are you today",
            "What is the weather in Dhaka",
            "তুমি কেমন আছো",
            "আজকের খবর বলো",
            "Open YouTube please",
            "Zoni",
            "zoni",
            "জোনি",
            "জোনী",
            "Hey Zoni",
            "Hey Zoni open YouTube",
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

        val explicitZoniConfig = WakeWordConfig(wakePhrase = "Zoni")
        assertTrue(WakeWordMatcher.evaluateCandidate("Zoni", 0.95f, explicitZoniConfig).matched)
        assertFalse(WakeWordMatcher.evaluateCandidate("Johnny", 0.95f, explicitZoniConfig).matched)

        // Bare wake phrase strips to empty so it is NEVER executed as an ordinary command
        assertEquals("", WakeWordMatcher.stripWakePhrase("Johnny"))
        assertEquals("", WakeWordMatcher.stripWakePhrase("JOHN-NY"))
        assertEquals("", WakeWordMatcher.stripWakePhrase("জনি"))
        assertEquals("", WakeWordMatcher.stripWakePhrase("Hey Johnny"))
        assertEquals("", WakeWordMatcher.stripWakePhrase("হে জনি"))
        assertEquals("call mom", WakeWordMatcher.stripWakePhrase("Johnny call mom"))
        assertEquals("call mom", WakeWordMatcher.stripWakePhrase("Hey Johnny call mom"))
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
    fun voiceLifecycleStateDeclaresAll13UnifiedStates() {
        assertEquals(13, VoiceLifecycleState.entries.size)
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
        assertEquals(WakeWordAliasIds.JOHNNY_EN, enRepeat.matchedAliasId)
        assertEquals("", enRepeat.remainingCommand)

        val enRepeatWithCmd = WakeWordMatcher.evaluateCandidate("Johnny Johnny open YouTube", 0.92f)
        assertTrue(enRepeatWithCmd.matched)
        assertEquals("open youtube", enRepeatWithCmd.remainingCommand)

        val bnRepeat = WakeWordMatcher.evaluateCandidate("জনি জনি", 0.92f)
        assertTrue(bnRepeat.matched)
        assertEquals(WakeWordAliasIds.JOHNNY_BN, bnRepeat.matchedAliasId)
        assertEquals("", bnRepeat.remainingCommand)

        val bnRepeatWithCmd = WakeWordMatcher.evaluateCandidate("জনি জনি ইউটিউব খোলো", 0.92f)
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
}
