package com.zoni.jarvis.assistant

import com.zoni.jarvis.assistant.action.ActionProtocolValidator
import com.zoni.jarvis.assistant.action.AllowedActionType
import com.zoni.jarvis.assistant.data.WeatherRepository
import com.zoni.jarvis.assistant.domain.CommandDispatcher
import com.zoni.jarvis.assistant.domain.NumberNormalizer
import com.zoni.jarvis.assistant.domain.VoiceCommand
import com.zoni.jarvis.assistant.service.VolumeButtonGestureDetector
import com.zoni.jarvis.assistant.service.VolumeButtonGestureType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MasterJarvisAuditUpgradeTest {

    @Test
    fun volumeButtonDoubleVolumeUpTriggersSilentBackgroundCommandAndRespectsCooldown() {
        val detector = VolumeButtonGestureDetector()

        // First press does not trigger
        assertFalse(
            detector.onKeyEvent(
                keyCode = VolumeButtonGestureDetector.KEYCODE_VOLUME_UP,
                action = VolumeButtonGestureDetector.ACTION_DOWN,
                repeatCount = 0,
                nowMs = 1000L,
                enabled = true,
                gestureType = VolumeButtonGestureType.DOUBLE_VOLUME_UP
            )
        )
        // Second press within 480ms triggers background command mode
        assertTrue(
            detector.onKeyEvent(
                keyCode = VolumeButtonGestureDetector.KEYCODE_VOLUME_UP,
                action = VolumeButtonGestureDetector.ACTION_DOWN,
                repeatCount = 0,
                nowMs = 1260L,
                enabled = true,
                gestureType = VolumeButtonGestureType.DOUBLE_VOLUME_UP
            )
        )
        // Immediate press during 1800ms cooldown is suppressed
        assertFalse(
            detector.onKeyEvent(
                keyCode = VolumeButtonGestureDetector.KEYCODE_VOLUME_UP,
                action = VolumeButtonGestureDetector.ACTION_DOWN,
                repeatCount = 0,
                nowMs = 1500L,
                enabled = true,
                gestureType = VolumeButtonGestureType.DOUBLE_VOLUME_UP
            )
        )
    }

    @Test
    fun volumeButtonChordAndLongPressDownAndDisabledFlagWorkCorrectly() {
        val detector = VolumeButtonGestureDetector()

        // Disabled returns false
        assertFalse(
            detector.onKeyEvent(
                keyCode = VolumeButtonGestureDetector.KEYCODE_VOLUME_UP,
                action = VolumeButtonGestureDetector.ACTION_DOWN,
                repeatCount = 0,
                nowMs = 2000L,
                enabled = false,
                gestureType = VolumeButtonGestureType.VOLUME_UP_DOWN_CHORD
            )
        )

        // Volume Up + Volume Down chord within 300ms
        assertFalse(
            detector.onKeyEvent(
                keyCode = VolumeButtonGestureDetector.KEYCODE_VOLUME_UP,
                action = VolumeButtonGestureDetector.ACTION_DOWN,
                repeatCount = 0,
                nowMs = 5000L,
                enabled = true,
                gestureType = VolumeButtonGestureType.VOLUME_UP_DOWN_CHORD
            )
        )
        assertTrue(
            detector.onKeyEvent(
                keyCode = VolumeButtonGestureDetector.KEYCODE_VOLUME_DOWN,
                action = VolumeButtonGestureDetector.ACTION_DOWN,
                repeatCount = 0,
                nowMs = 5120L,
                enabled = true,
                gestureType = VolumeButtonGestureType.VOLUME_UP_DOWN_CHORD
            )
        )

        // Long press volume down after cooldown
        val lpDetector = VolumeButtonGestureDetector()
        assertFalse(
            lpDetector.onKeyEvent(
                keyCode = VolumeButtonGestureDetector.KEYCODE_VOLUME_DOWN,
                action = VolumeButtonGestureDetector.ACTION_DOWN,
                repeatCount = 0,
                nowMs = 10000L,
                enabled = true,
                gestureType = VolumeButtonGestureType.LONG_PRESS_VOLUME_DOWN
            )
        )
        assertTrue(
            lpDetector.onKeyEvent(
                keyCode = VolumeButtonGestureDetector.KEYCODE_VOLUME_DOWN,
                action = VolumeButtonGestureDetector.ACTION_DOWN,
                repeatCount = 3,
                nowMs = 10750L,
                enabled = true,
                gestureType = VolumeButtonGestureType.LONG_PRESS_VOLUME_DOWN
            )
        )
    }

    @Test
    fun phoneNumberSpeechFormatterStripsPlus91AndNeverSpeaksCountryCode() {
        val originalStored = "+91 98301 23456"
        val spokenEn = NumberNormalizer.formatPhoneNumberForSpeech(originalStored, "en-US")
        val spokenBn = NumberNormalizer.formatPhoneNumberForSpeech(originalStored, "bn-BD")

        assertEquals("+91 98301 23456", originalStored)
        assertFalse(spokenEn.contains("+91"))
        assertFalse(spokenEn.lowercase().contains("plus nine one"))
        assertTrue(spokenEn.contains("98301 23456"))

        assertFalse(spokenBn.contains("+91"))
        assertTrue(spokenBn.contains("৯৮৩০১ ২৩৪৫৬"))
    }

    @Test
    fun actionProtocolEnforcesConfirmationOnDestructiveWhatsAppDeletes() {
        val (msgReq, msgErr) = ActionProtocolValidator.validate(
            rawActionType = "whatsapp_delete_message",
            rawArgs = mapOf("target_message" to "wrong message", "delete_scope" to "delete_for_me")
        )
        assertNotNull(msgReq)
        assertEquals(null, msgErr)
        assertEquals(AllowedActionType.WHATSAPP_DELETE_MESSAGE, msgReq!!.actionType)
        assertTrue(msgReq.requiresConfirmation)

        val (chatReq, chatErr) = ActionProtocolValidator.validate(
            rawActionType = "whatsapp_delete_chat",
            rawArgs = mapOf("contact_name" to "Rahul")
        )
        assertNotNull(chatReq)
        assertEquals(null, chatErr)
        assertEquals(AllowedActionType.WHATSAPP_DELETE_CHAT, chatReq!!.actionType)
        assertTrue(chatReq.requiresConfirmation)
    }

    @Test
    fun commandDispatcherSeparatesSingleWhatsAppMessageDeleteFromWholeChatDelete() {
        val dispatcher = CommandDispatcher()
        val singleMsg = dispatcher.parseCommand("Delete last message on WhatsApp for me")
        assertTrue(singleMsg is VoiceCommand.DeleteWhatsAppMessage)

        val wholeChat = dispatcher.parseCommand("Delete Rahul WhatsApp chat")
        assertTrue(wholeChat is VoiceCommand.DeleteWhatsAppChat)
        assertEquals("Rahul", (wholeChat as VoiceCommand.DeleteWhatsAppChat).contactName)

        val screenshot = dispatcher.parseCommand("Take a screenshot and save")
        assertTrue(screenshot is VoiceCommand.TakeScreenshot)

        val weather = dispatcher.parseCommand("What is tomorrow weather in Kolkata?")
        assertTrue(weather is VoiceCommand.GetWeather)
    }

    @Test
    fun weatherRepositoryDecodesSevereThunderstormWmoCodes() {
        val (en, bn, hi) = WeatherRepository.decodeWmoCode(95)
        assertTrue(en.contains("Thunderstorm", ignoreCase = true))
        assertTrue(bn.isNotEmpty())
        assertTrue(hi.isNotEmpty())
    }
}
