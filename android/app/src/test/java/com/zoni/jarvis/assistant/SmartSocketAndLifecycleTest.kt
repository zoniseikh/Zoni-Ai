package com.zoni.jarvis.assistant

import com.zoni.jarvis.assistant.action.AllowedActionType
import com.zoni.jarvis.assistant.domain.CommandDispatcher
import com.zoni.jarvis.assistant.domain.LocalCommandRouter
import com.zoni.jarvis.assistant.domain.VoiceCommand
import com.zoni.jarvis.assistant.iot.SmartSocketCommandParser
import com.zoni.jarvis.assistant.iot.SmartSocketDeviceRecord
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

class SmartSocketAndLifecycleTest {

    private val dispatcher = CommandDispatcher()

    @Test
    fun smartSocketParser_handlesBengaliEnglishHindiAndRoomTargets() {
        val bnOn = SmartSocketCommandParser.parse("আমার ঘরের লাইট অন করো")
        assertNotNull(bnOn)
        assertEquals("smart_socket_control", bnOn!!.toolName)
        assertEquals("on", bnOn.action)
        assertEquals("my_room", bnOn.room)
        assertFalse(bnOn.allDevices)

        val bnOff = SmartSocketCommandParser.parse("বেডরুমের বাতি বন্ধ করো")
        assertNotNull(bnOff)
        assertEquals("smart_socket_control", bnOff!!.toolName)
        assertEquals("off", bnOff.action)
        assertEquals("bedroom", bnOff.room)

        val enSocketOn = SmartSocketCommandParser.parse("Turn on bedroom light")
        assertNotNull(enSocketOn)
        assertEquals("smart_socket_control", enSocketOn!!.toolName)
        assertEquals("on", enSocketOn.action)
        assertEquals("bedroom", enSocketOn.room)

        val enAllOff = SmartSocketCommandParser.parse("Turn off all smart sockets")
        assertNotNull(enAllOff)
        assertEquals("smart_socket_control", enAllOff!!.toolName)
        assertEquals("off", enAllOff.action)
        assertTrue(enAllOff.allDevices)

        val hiOn = SmartSocketCommandParser.parse("बेडरूम लाइट चालू करो")
        assertNotNull(hiOn)
        assertEquals("smart_socket_control", hiOn!!.toolName)
        assertEquals("on", hiOn.action)
        assertEquals("bedroom", hiOn.room)

        val status = SmartSocketCommandParser.parse("রুমের লাইট এর অবস্থা কী")
        assertNotNull(status)
        assertEquals("smart_socket_status", status!!.toolName)
        assertEquals("status", status.action)

        val discover = SmartSocketCommandParser.parse("discover smart sockets")
        assertNotNull(discover)
        assertEquals("smart_socket_discover", discover!!.toolName)
        assertEquals("discover", discover.action)
    }

    @Test
    fun smartSocketParser_strictlySeparatesPhoneFlashlightFromRoomLights() {
        assertNull(SmartSocketCommandParser.parse("টর্চ জ্বালাও"))
        assertNull(SmartSocketCommandParser.parse("ফোনের ফ্ল্যাশলাইট অন করো"))
        assertNull(SmartSocketCommandParser.parse("Turn on flashlight"))
        assertNull(SmartSocketCommandParser.parse("Turn off phone torch"))
        assertNull(SmartSocketCommandParser.parse("লাইট অন করো"))

        val flashlightCmd = dispatcher.parseCommand("ফোনের ফ্ল্যাশলাইট অন করো")
        assertTrue(flashlightCmd is VoiceCommand.ToggleFlashlight)
        assertTrue((flashlightCmd as VoiceCommand.ToggleFlashlight).enable)

        val roomLightCmd = dispatcher.parseCommand("আমার ঘরের লাইট অন করো")
        assertTrue(roomLightCmd is VoiceCommand.ControlSmartSocket)
        val socketCmd = roomLightCmd as VoiceCommand.ControlSmartSocket
        assertEquals("on", socketCmd.action)
        assertEquals("my_room", socketCmd.room)
        assertTrue(LocalCommandRouter.isLocalDirectCommand(socketCmd))
    }

    @Test
    fun smartSocketResolver_matchesRoomSynonymsAndFallsBackForSingleSocket() {
        val devices = listOf(
            SmartSocketDeviceRecord(
                id = "dev_bed",
                name = "Bedroom Main Light",
                room = "bedroom",
                aliases = listOf("বেডরুম", "শোবার ঘর"),
                entityType = "light",
                externalId = "light.bedroom_main"
            ),
            SmartSocketDeviceRecord(
                id = "dev_kit",
                name = "Kitchen Smart Plug",
                room = "kitchen",
                aliases = listOf("রান্নাঘর"),
                entityType = "switch",
                externalId = "switch.kitchen_plug"
            )
        )

        val bedMatch = SmartSocketCommandParser.resolveTargets(devices, "bedroom", "bedroom", false)
        assertEquals(1, bedMatch.size)
        assertEquals("dev_bed", bedMatch.first().id)

        val myRoomMatch = SmartSocketCommandParser.resolveTargets(devices, "my_room", "my_room", false)
        assertEquals(1, myRoomMatch.size)
        assertEquals("dev_bed", myRoomMatch.first().id)

        val allMatch = SmartSocketCommandParser.resolveTargets(devices, "all", "", true)
        assertEquals(2, allMatch.size)
    }

    @Test
    fun smartSocketUrlValidator_blocksUnsafeEndpointsAndAllowsLocalLanAndHttps() {
        assertFalse(SmartSocketCommandParser.validateEndpointUrl("").first)
        assertFalse(SmartSocketCommandParser.validateEndpointUrl("file:///etc/passwd").first)
        assertFalse(SmartSocketCommandParser.validateEndpointUrl("http://169.254.169.254/latest/meta-data").first)
        assertFalse(SmartSocketCommandParser.validateEndpointUrl("http://127.0.0.1:8123").first)
        assertFalse(SmartSocketCommandParser.validateEndpointUrl("http://localhost:8123").first)
        assertFalse(SmartSocketCommandParser.validateEndpointUrl("http://user:pass@192.168.1.50:8123").first)

        val lanOk = SmartSocketCommandParser.validateEndpointUrl("http://192.168.1.50:8123/")
        assertTrue(lanOk.first)
        assertEquals("http://192.168.1.50:8123", lanOk.second)

        val httpsOk = SmartSocketCommandParser.validateEndpointUrl("https://ha.myhome.example")
        assertTrue(httpsOk.first)
        assertEquals("https://ha.myhome.example", httpsOk.second)
    }

    @Test
    fun voiceCommandActionMapper_mapsSmartSocketCommandsToAllowlistedTypes() {
        val controlReq = VoiceCommandActionMapper.toTypedActionRequest(
            VoiceCommand.ControlSmartSocket(
                action = "on",
                target = "bedroom",
                room = "bedroom",
                allDevices = false
            )
        )
        assertNotNull(controlReq)
        assertEquals(AllowedActionType.SMART_SOCKET_CONTROL, controlReq!!.actionType)
        assertEquals("on", controlReq.arguments["action"])
        assertEquals("bedroom", controlReq.arguments["room"])

        val statusReq = VoiceCommandActionMapper.toTypedActionRequest(
            VoiceCommand.QuerySmartSocketStatus(target = "all", room = "", allDevices = true)
        )
        assertNotNull(statusReq)
        assertEquals(AllowedActionType.SMART_SOCKET_STATUS, statusReq!!.actionType)

        val discoverReq = VoiceCommandActionMapper.toTypedActionRequest(
            VoiceCommand.DiscoverSmartSockets
        )
        assertNotNull(discoverReq)
        assertEquals(AllowedActionType.SMART_SOCKET_DISCOVER, discoverReq!!.actionType)
    }

    @Test
    fun backgroundPolicy_staysContinuousAcrossConsecutiveCommandsAndUsesBengaliGreeting() {
        assertEquals("হ্যাঁ বলো, শুনছি।", BackgroundCommandPolicy.localizedWakeGreetingText("bn-BD"))

        val afterWake = BackgroundCommandPolicy.reduce(
            BackgroundAssistantMode.WAKE_WORD_LISTENING,
            BackgroundAssistantEvent.WakeWordDetected()
        )
        assertEquals(BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE, afterWake.nextMode)
        assertFalse(afterWake.shouldOpenActivity)
        assertFalse(afterWake.shouldPostWakeNotification)
        assertTrue(afterWake.shouldStartContinuousMic)

        // Consecutive commands stay in CONTINUOUS_COMMAND_MODE without returning to wake word
        val afterFirstCommand = BackgroundCommandPolicy.reduce(
            afterWake.nextMode,
            BackgroundAssistantEvent.CommandCompleted
        )
        assertEquals(BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE, afterFirstCommand.nextMode)
        assertTrue(afterFirstCommand.shouldStartContinuousMic)
        assertFalse(afterFirstCommand.shouldResumeWakeWord)

        val afterSecondTurn = BackgroundCommandPolicy.reduce(
            afterFirstCommand.nextMode,
            BackgroundAssistantEvent.GeminiTurnCompleted
        )
        assertEquals(BackgroundAssistantMode.CONTINUOUS_COMMAND_MODE, afterSecondTurn.nextMode)
        assertTrue(afterSecondTurn.shouldStartContinuousMic)

        // Explicit Bengali or English stop phrase returns cleanly to WAKE_WORD_LISTENING
        assertTrue(BackgroundCommandPolicy.isStopCommandModePhrase("ধন্যবাদ জোনি"))
        assertTrue(BackgroundCommandPolicy.isStopCommandModePhrase("Stop Listening"))
        assertFalse(BackgroundCommandPolicy.isStopCommandModePhrase("রুমের লাইট বন্ধ করো"))

        val afterStop = BackgroundCommandPolicy.reduce(
            afterSecondTurn.nextMode,
            BackgroundAssistantEvent.StopPhraseDetected
        )
        assertEquals(BackgroundAssistantMode.WAKE_WORD_LISTENING, afterStop.nextMode)
        assertTrue(afterStop.shouldResumeWakeWord)
        assertEquals(BackgroundCommandPolicy.STOP_ACK_PHRASE, afterStop.spokenFarewell)
    }
}
