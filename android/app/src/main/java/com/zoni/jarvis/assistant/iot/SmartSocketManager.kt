package com.zoni.jarvis.assistant.iot

import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.net.URLEncoder
import java.security.MessageDigest
import java.text.Normalizer
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Zoni AI — Native Android Smart Light Socket / IoT Control Manager.
 *
 * Strictly separated from phone hardware [com.zoni.jarvis.assistant.device.FlashlightController].
 * Supports:
 * - Home Assistant REST API (discovery, turn_on/turn_off, mandatory post-action GET verification)
 * - Sonoff / eWeLink DIY LAN REST (`/zeroconf/switch` + `/zeroconf/info` verification)
 * - Tuya / Smart Life Cloud OpenAPI v2.0 (HMAC-SHA256 signing + status verification)
 * - Honest unconfigured / bridge-required reporting for Tapo, MQTT, Matter, or missing credentials
 *
 * NEVER fabricates devices, NEVER fakes ON/OFF success without verified post-action state.
 */
data class ParsedSmartSocketIntent(
    val toolName: String,
    val action: String,
    val target: String,
    val room: String,
    val allDevices: Boolean
)

data class SmartSocketDeviceRecord(
    val id: String,
    val name: String,
    val room: String,
    val aliases: List<String>,
    val entityType: String,
    val externalId: String,
    val deviceHost: String = "",
    var powerState: String = "unknown",
    var reachable: Boolean = false
) {
    fun toJson(): JSONObject {
        val aliasArr = JSONArray()
        aliases.forEach { aliasArr.put(it) }
        return JSONObject()
            .put("id", id)
            .put("name", name)
            .put("room", room)
            .put("aliases", aliasArr)
            .put("entityType", entityType)
            .put("externalId", externalId)
            .put("deviceHost", deviceHost)
            .put("powerState", powerState)
            .put("reachable", reachable)
    }
}

data class SmartSocketOutcome(
    val success: Boolean,
    val verified: Boolean,
    val status: String,
    val message: String,
    val data: JSONObject = JSONObject()
)

object SmartSocketCommandParser {

    private val PHONE_FLASHLIGHT_EXCLUSION = Regex(
        "(?:ফ্ল্যাশ\\s*লাইট|ফ্লাস\\s*লাইট|টর্চ|টরচ|মোবাইলের\\s*লাইট|ফোনের\\s*লাইট|phone\\s*light|mobile\\s*light|flashlight|torch|फ़्लैशलाइट|टॉर्च)",
        RegexOption.IGNORE_CASE
    )

    private val ALL_DEVICES_REGEX = Regex(
        "(?:সব\\s*(?:গুলো\\s*)?(?:স্মার্ট\\s*)?(?:লাইট|বাতি|সকেট|প্লাগ|সুইচ)|সকল\\s*(?:স্মার্ট\\s*)?(?:লাইট|সকেট)|all\\s+(?:the\\s+)?(?:smart\\s+)?(?:lights?|sockets?|plugs?|switches?)|every\\s+(?:smart\\s+)?(?:light|socket|plug)|सभी\\s*(?:स्मार्ट\\s*)?(?:लाइट|बल्ब|सॉकेट|प्लग)|सारी\\s*लाइट)",
        RegexOption.IGNORE_CASE
    )

    private val SOCKET_NOUN_REGEX = Regex(
        "(?:সকেট|সকেটটা|সকেটের|প্লাগ|প্লাগটা|স্মার্ট\\s*প্লাগ|স্মার্ট\\s*সকেট|স্মার্ট\\s*লাইট|বাতি|বাতিটা|বাল্ব|বাল্বটা|সুইচ|লাইট|লাইটটা|light|lights|bulb|lamp|socket|sockets|smart\\s+plug|smart\\s+socket|plug|plugs|switch|लाइट|बल्ब|सॉकेट|प्लग|स्विच)",
        RegexOption.IGNORE_CASE
    )

    private val EXPLICIT_SOCKET_WORD_REGEX = Regex(
        "(?:সকেট|প্লাগ|স্মার্ট\\s*প্লাগ|স্মার্ট\\s*সকেট|স্মার্ট\\s*লাইট|বাতি|বাল্ব|সুইচ|socket|plug|smart\\s+light|bulb|lamp|switch|सॉकेट|प्लग|बल्ब)",
        RegexOption.IGNORE_CASE
    )

    private val ROOM_CONTEXT_REGEX = Regex(
        "(?:আমার\\s*ঘর|ঘরের|ঘরটা|রুমের|আমার\\s*রুম|বেডরুম|বেডরুমের|শোবার\\s*ঘর|রান্নাঘর|রান্নাঘরের|কিচেন|ড্রইংরুম|লিভিং\\s*রুম|বসার\\s*ঘর|পড়ার\\s*ঘর|পড়ার\\s*ঘর|বাথরুম|বারান্দা|অফিস|হলরুম|bedroom|kitchen|living\\s+room|drawing\\s+room|study\\s+room|bathroom|balcony|hall|my\\s+room|room\\s+light|office\\s+light|बेडरूम|रसोई|किचन|कमरे|हॉल)",
        RegexOption.IGNORE_CASE
    )

    private val TURN_ON_REGEX = Regex(
        "(?:অন\\s*করো|অন\\s*কর|অন\\s*করে\\s*দাও|চালু\\s*করো|চালু\\s*কর|চালু\\s*করে\\s*দাও|জ্বালাও|জ্বালিয়ে\\s*দাও|জ্বালিয়ে\\s*দাও|turn\\s+on|switch\\s+on|power\\s+on|enable|\\bon\\b|ऑन\\s*करो|चालू\\s*करो|जलाओ|जला\\s*दो)",
        RegexOption.IGNORE_CASE
    )

    private val TURN_OFF_REGEX = Regex(
        "(?:অফ\\s*করো|অফ\\s*কর|অফ\\s*করে\\s*দাও|বন্ধ\\s*করো|বন্ধ\\s*কর|বন্ধ\\s*করে\\s*দাও|নিভিয়ে\\s*দাও|নিভিয়ে\\s*দাও|নেভাও|turn\\s+off|switch\\s+off|power\\s+off|shut\\s+off|disable|\\boff\\b|ऑफ\\s*करो|बंद\\s*करो|बंद\\s*कर\\s*दो|बुझाओ)",
        RegexOption.IGNORE_CASE
    )

    private val STATUS_QUERY_REGEX = Regex(
        "(?:অবস্থা\\s*কী|স্ট্যাটাস|কি\\s*অবস্থা|কী\\s*অবস্থা|অন\\s*আছে\\s*না\\s*অফ|চালু\\s*আছে\\s*কি|status|state|check\\s+(?:all\\s+)?(?:sockets?|lights?|plugs?)|स्थिति|स्टेटस)",
        RegexOption.IGNORE_CASE
    )

    private val DISCOVER_REGEX = Regex(
        "(?:সকেট\\s*খুঁজো|ডিভাইস\\s*খুঁজো|স্মার্ট\\s*ডিভাইস\\s*খুঁজো|discover\\s+(?:smart\\s+)?(?:sockets?|devices?|lights?|plugs?)|scan\\s+(?:smart\\s+)?(?:sockets?|devices?))",
        RegexOption.IGNORE_CASE
    )

    private val ORDERED_ROOMS: List<Pair<String, List<String>>> = listOf(
        "bedroom" to listOf("bedroom", "bed room", "বেডরুম", "বেডরুমের", "শোবার ঘর", "बेडरूम"),
        "kitchen" to listOf("kitchen", "রান্নাঘর", "রান্নাঘরের", "কিচেন", "রসুইঘর", "रसोई", "किचन"),
        "living_room" to listOf("living room", "drawing room", "hall", "ড্রইংরুম", "লিভিং রুম", "বসার ঘর", "হলরুম", "लिविंग रूम", "हॉल"),
        "study_room" to listOf("study room", "office", "desk", "পড়ার ঘর", "পড়ার ঘর", "অফিস", "স্টাডি রুম", "स्टडी रूम"),
        "bathroom" to listOf("bathroom", "washroom", "বাথরুম", "টয়লেট", "बाथरूम"),
        "balcony" to listOf("balcony", "veranda", "বারান্দা", "बालकनी"),
        "my_room" to listOf("my room", "room", "আমার ঘর", "আমার ঘরের", "আমার রুম", "আমার রুমের", "ঘর", "ঘরের", "রুম", "রুমের", "कमरे")
    )

    fun normalizeRoomKey(raw: String): String {
        val clean = Normalizer.normalize(raw, Normalizer.Form.NFC).trim().lowercase()
        if (clean.isEmpty()) return ""
        for ((canonical, synonyms) in ORDERED_ROOMS) {
            if (synonyms.any { clean == it || clean.contains(it) }) {
                return canonical
            }
        }
        return clean.replace(Regex("(?:ের|টা|টি|গুলো|র)$"), "").replace(Regex("\\s+"), "_").trim()
    }

    fun parse(rawText: String): ParsedSmartSocketIntent? {
        val cleaned = Normalizer.normalize(rawText, Normalizer.Form.NFC).trim()
        if (cleaned.isEmpty()) return null

        // Hard separation: phone torch/flashlight ALWAYS belongs to FlashlightController
        if (PHONE_FLASHLIGHT_EXCLUSION.containsMatchIn(cleaned)) {
            return null
        }

        if (DISCOVER_REGEX.containsMatchIn(cleaned)) {
            return ParsedSmartSocketIntent(
                toolName = "smart_socket_discover",
                action = "discover",
                target = "all",
                room = "",
                allDevices = true
            )
        }

        if (!SOCKET_NOUN_REGEX.containsMatchIn(cleaned)) {
            return null
        }

        val isExplicitSocket = EXPLICIT_SOCKET_WORD_REGEX.containsMatchIn(cleaned)
        val hasRoomContext = ROOM_CONTEXT_REGEX.containsMatchIn(cleaned)
        val isAll = ALL_DEVICES_REGEX.containsMatchIn(cleaned)

        // Bare "লাইট অন করো" without room/socket/all remains with phone flashlight
        if (!isExplicitSocket && !hasRoomContext && !isAll) {
            return null
        }

        val room = extractRoom(cleaned)

        if (STATUS_QUERY_REGEX.containsMatchIn(cleaned)) {
            return ParsedSmartSocketIntent(
                toolName = "smart_socket_status",
                action = "status",
                target = if (isAll) "all" else room.ifBlank { cleaned },
                room = if (isAll) "" else room,
                allDevices = isAll || room.isBlank()
            )
        }

        val wantsOff = TURN_OFF_REGEX.containsMatchIn(cleaned)
        val wantsOn = TURN_ON_REGEX.containsMatchIn(cleaned)
        if (!wantsOn && !wantsOff) {
            return null
        }

        val action = if (wantsOff) "off" else "on"
        return ParsedSmartSocketIntent(
            toolName = "smart_socket_control",
            action = action,
            target = if (isAll) "all" else room.ifBlank { cleaned },
            room = if (isAll) "" else room,
            allDevices = isAll
        )
    }

    fun resolveTargets(
        devices: List<SmartSocketDeviceRecord>,
        target: String,
        room: String,
        allDevices: Boolean
    ): List<SmartSocketDeviceRecord> {
        if (devices.isEmpty()) return emptyList()
        val rawTarget = Normalizer.normalize(target, Normalizer.Form.NFC).trim().lowercase()
        if (allDevices || rawTarget == "all") return devices

        if (rawTarget.isNotEmpty()) {
            val exact = devices.filter {
                it.id.equals(rawTarget, ignoreCase = true) ||
                    it.externalId.equals(rawTarget, ignoreCase = true) ||
                    it.name.equals(rawTarget, ignoreCase = true)
            }
            if (exact.isNotEmpty()) return exact

            val partial = devices.filter { dev ->
                val cands = (listOf(dev.name, dev.room) + dev.aliases)
                    .map { Normalizer.normalize(it, Normalizer.Form.NFC).trim().lowercase() }
                cands.any { it.isNotEmpty() && (it == rawTarget || rawTarget.contains(it) || it.contains(rawTarget)) }
            }
            if (partial.isNotEmpty()) return partial
        }

        val roomKey = normalizeRoomKey(room.ifBlank { target })
        if (roomKey.isNotEmpty()) {
            val byRoom = devices.filter { dev ->
                normalizeRoomKey(dev.room) == roomKey ||
                    dev.aliases.any { normalizeRoomKey(it) == roomKey }
            }
            if (byRoom.isNotEmpty()) return byRoom
            if (roomKey == "my_room") {
                val bedroom = devices.filter { normalizeRoomKey(it.room) == "bedroom" }
                if (bedroom.isNotEmpty()) return bedroom
                if (devices.size == 1) return listOf(devices.first())
            }
        }
        return emptyList()
    }

    fun validateEndpointUrl(rawUrl: String): Pair<Boolean, String> {
        val clean = rawUrl.trim()
        if (clean.isEmpty()) return false to "Endpoint URL is required."
        return try {
            val uri = URI(clean)
            val scheme = uri.scheme?.lowercase().orEmpty()
            if (scheme != "http" && scheme != "https") {
                return false to "Only http:// and https:// endpoints are permitted."
            }
            if (!uri.userInfo.isNullOrBlank()) {
                return false to "Do not embed credentials in endpoint URLs."
            }
            val host = uri.host?.lowercase()?.trim('[', ']').orEmpty()
            if (host.isEmpty() ||
                host == "localhost" ||
                host == "127.0.0.1" ||
                host == "::1" ||
                host == "0.0.0.0" ||
                host == "169.254.169.254" ||
                host == "169.254.170.2" ||
                host == "metadata.google.internal" ||
                host == "metadata.goog" ||
                host.startsWith("127.") ||
                host.startsWith("169.254.")
            ) {
                return false to "Blocked unsafe loopback or cloud metadata host ($host)."
            }
            true to clean.trimEnd('/')
        } catch (_: Exception) {
            false to "Malformed Smart Home endpoint URL."
        }
    }

    private fun extractRoom(cleaned: String): String {
        val lower = cleaned.lowercase()
        for ((canonical, synonyms) in ORDERED_ROOMS) {
            if (synonyms.any { lower.contains(it) }) {
                return canonical
            }
        }
        return ""
    }
}

class SmartSocketManager(context: Context) {

    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .writeTimeout(5, TimeUnit.SECONDS)
        .build()

    fun getProvider(): String = prefs.getString(KEY_PROVIDER, "unconfigured") ?: "unconfigured"
    fun getBaseUrl(): String = prefs.getString(KEY_BASE_URL, "") ?: ""
    fun getRegion(): String = prefs.getString(KEY_REGION, "in") ?: "in"
    fun getAccessId(): String = prefs.getString(KEY_ACCESS_ID, "") ?: ""
    private fun getAccessToken(): String = prefs.getString(KEY_ACCESS_TOKEN, "") ?: ""
    private fun getAccessSecret(): String = prefs.getString(KEY_ACCESS_SECRET, "") ?: ""

    fun loadDevices(): MutableList<SmartSocketDeviceRecord> {
        val raw = prefs.getString(KEY_DEVICES_JSON, "[]") ?: "[]"
        val list = mutableListOf<SmartSocketDeviceRecord>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val aliases = mutableListOf<String>()
                val aArr = obj.optJSONArray("aliases")
                if (aArr != null) {
                    for (j in 0 until aArr.length()) {
                        val a = aArr.optString(j).trim()
                        if (a.isNotEmpty()) aliases.add(a)
                    }
                }
                list.add(
                    SmartSocketDeviceRecord(
                        id = obj.optString("id", "sock_$i"),
                        name = obj.optString("name", "Smart Socket"),
                        room = obj.optString("room", "room"),
                        aliases = aliases,
                        entityType = obj.optString("entityType", "switch"),
                        externalId = obj.optString("externalId", ""),
                        deviceHost = obj.optString("deviceHost", ""),
                        powerState = obj.optString("powerState", "unknown"),
                        reachable = obj.optBoolean("reachable", false)
                    )
                )
            }
        } catch (_: Exception) {
        }
        return list
    }

    fun saveDevices(devices: List<SmartSocketDeviceRecord>) {
        val arr = JSONArray()
        devices.forEach { arr.put(it.toJson()) }
        prefs.edit().putString(KEY_DEVICES_JSON, arr.toString()).apply()
    }

    fun updateConfigFromJson(configJson: String): SmartSocketOutcome {
        return try {
            val root = JSONObject(configJson)
            val provider = root.optString("provider", "unconfigured").trim().lowercase()
            val baseUrlRaw = root.optString("baseUrl", "").trim()
            var normalizedBase = ""
            if (baseUrlRaw.isNotEmpty()) {
                val (valid, resultOrErr) = SmartSocketCommandParser.validateEndpointUrl(baseUrlRaw)
                if (!valid) {
                    return SmartSocketOutcome(false, false, "invalid_request", resultOrErr)
                }
                normalizedBase = resultOrErr
            }

            val editor = prefs.edit()
                .putString(KEY_PROVIDER, provider)
                .putString(KEY_BASE_URL, normalizedBase)
                .putString(KEY_REGION, root.optString("region", "in").trim().lowercase().ifBlank { "in" })
                .putString(KEY_ACCESS_ID, root.optString("accessId", "").trim())

            val token = root.optString("accessToken", "").trim()
            if (token.isNotEmpty()) editor.putString(KEY_ACCESS_TOKEN, token)
            val secret = root.optString("accessSecret", "").trim()
            if (secret.isNotEmpty()) editor.putString(KEY_ACCESS_SECRET, secret)
            editor.apply()

            val devArr = root.optJSONArray("devices")
            if (devArr != null) {
                val parsed = mutableListOf<SmartSocketDeviceRecord>()
                for (i in 0 until minOf(devArr.length(), 40)) {
                    val d = devArr.optJSONObject(i) ?: continue
                    val name = d.optString("name", "").trim()
                    val extId = d.optString("externalId", "").trim()
                    if (name.isEmpty() || extId.isEmpty()) continue
                    val hostRaw = d.optString("deviceHost", "").trim()
                    val safeHost = if (hostRaw.isNotEmpty()) {
                        val (ok, norm) = SmartSocketCommandParser.validateEndpointUrl(hostRaw)
                        if (ok) norm else ""
                    } else ""
                    parsed.add(
                        SmartSocketDeviceRecord(
                            id = d.optString("id", "").ifBlank { "sock_${i + 1}_${UUID.randomUUID().toString().take(6)}" },
                            name = name.take(80),
                            room = d.optString("room", "room").trim().take(60),
                            aliases = emptyList(),
                            entityType = d.optString("entityType", "switch"),
                            externalId = extId.take(120),
                            deviceHost = safeHost
                        )
                    )
                }
                saveDevices(parsed)
            }
            SmartSocketOutcome(true, true, "configured", "Smart Socket configuration saved.", getPublicConfigJson())
        } catch (e: Exception) {
            SmartSocketOutcome(false, false, "invalid_request", "Invalid Smart Socket JSON: ${e.message}")
        }
    }

    fun getPublicConfigJson(): JSONObject {
        val provider = getProvider()
        val missing = evaluateMissingRequirements()
        val devicesArr = JSONArray()
        loadDevices().forEach { devicesArr.put(it.toJson()) }
        return JSONObject()
            .put("provider", provider)
            .put("configured", provider != "unconfigured" && missing.isEmpty())
            .put("baseUrl", getBaseUrl())
            .put("region", getRegion())
            .put("tokenConfigured", getAccessToken().isNotEmpty() || getAccessSecret().isNotEmpty())
            .put("missingRequirements", JSONArray(missing))
            .put("devices", devicesArr)
    }

    fun evaluateMissingRequirements(): List<String> {
        val provider = getProvider()
        val missing = mutableListOf<String>()
        when (provider) {
            "unconfigured", "" -> missing.add("Select a Smart Socket provider in Settings.")
            "home_assistant" -> {
                if (getBaseUrl().isBlank()) missing.add("Home Assistant URL (e.g., http://192.168.1.50:8123)")
                if (getAccessToken().isBlank()) missing.add("Home Assistant Long-Lived Access Token")
            }
            "sonoff_ewelink" -> {
                val hasHost = getBaseUrl().isNotBlank() || loadDevices().any { it.deviceHost.isNotBlank() }
                if (!hasHost) missing.add("Sonoff DIY LAN device IP/URL (port 8081)")
            }
            "tuya_smartlife" -> {
                if (getAccessId().isBlank()) missing.add("Tuya Cloud Access ID")
                if (getAccessSecret().isBlank()) missing.add("Tuya Cloud Access Secret")
            }
            else -> {
                if (getBaseUrl().isBlank()) missing.add("Smart Home bridge URL for $provider")
            }
        }
        return missing
    }

    fun discoverDevicesBlocking(): SmartSocketOutcome {
        val missing = evaluateMissingRequirements()
        if (missing.isNotEmpty()) {
            return SmartSocketOutcome(
                success = false,
                verified = false,
                status = "not_configured",
                message = "স্মার্ট সকেট এখনো কনফিগার করা হয়নি: ${missing.joinToString("; ")}"
            )
        }
        val provider = getProvider()
        if (provider == "home_assistant") {
            return try {
                val req = Request.Builder()
                    .url("${getBaseUrl()}/api/states")
                    .header("Authorization", "Bearer ${getAccessToken()}")
                    .get()
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        return SmartSocketOutcome(
                            false, false, "connection_failed",
                            "Home Assistant HTTP ${resp.code} এরর দিয়েছে।"
                        )
                    }
                    val arr = JSONArray(resp.body?.string().orEmpty().ifBlank { "[]" })
                    val found = mutableListOf<SmartSocketDeviceRecord>()
                    for (i in 0 until arr.length()) {
                        val item = arr.optJSONObject(i) ?: continue
                        val entityId = item.optString("entity_id", "")
                        if (!entityId.startsWith("light.") && !entityId.startsWith("switch.")) continue
                        val attrs = item.optJSONObject("attributes")
                        val friendly = attrs?.optString("friendly_name", entityId)?.ifBlank { entityId } ?: entityId
                        val state = item.optString("state", "unknown").lowercase()
                        found.add(
                            SmartSocketDeviceRecord(
                                id = "ha_${entityId.replace(Regex("[^a-zA-Z0-9_]"), "_")}",
                                name = friendly,
                                room = attrs?.optString("area_name", "room")?.ifBlank { "room" } ?: "room",
                                aliases = listOf(entityId),
                                entityType = if (entityId.startsWith("light.")) "light" else "switch",
                                externalId = entityId,
                                powerState = if (state == "on" || state == "off") state else "unknown",
                                reachable = state != "unavailable"
                            )
                        )
                    }
                    if (found.isNotEmpty()) saveDevices(found)
                    SmartSocketOutcome(
                        success = true,
                        verified = true,
                        status = "executed_verified",
                        message = "Home Assistant থেকে ${found.size}টি স্মার্ট লাইট/সকেট পাওয়া গেছে।",
                        data = getPublicConfigJson()
                    )
                }
            } catch (e: Exception) {
                SmartSocketOutcome(
                    false, false, "connection_failed",
                    "Home Assistant-এর সাথে সংযোগ করা যায়নি: ${e.message ?: "network error"}"
                )
            }
        }
        return SmartSocketOutcome(
            success = false,
            verified = false,
            status = "provider_unsupported_direct",
            message = "$provider প্রোভাইডারের ডিভাইস সেটিংস থেকে ম্যানুয়ালি যোগ করুন বা Home Assistant ব্রিজ ব্যবহার করুন।"
        )
    }

    fun controlSocketsBlocking(action: String, target: String, room: String, allDevices: Boolean): SmartSocketOutcome {
        val cleanAction = action.trim().lowercase()
        if (cleanAction != "on" && cleanAction != "off") {
            return SmartSocketOutcome(false, false, "invalid_request", "Invalid smart socket action: $action")
        }
        val missing = evaluateMissingRequirements()
        if (missing.isNotEmpty()) {
            return SmartSocketOutcome(
                success = false,
                verified = false,
                status = "not_configured",
                message = "স্মার্ট সকেট এখনো কনফিগার করা হয়নি। সেটিংস থেকে প্রোভাইডার ও ক্রেডেনশিয়াল যোগ করুন (${missing.joinToString("; ")})।"
            )
        }

        val devices = loadDevices()
        val targets = SmartSocketCommandParser.resolveTargets(devices, target, room, allDevices)
        if (targets.isEmpty()) {
            return SmartSocketOutcome(
                success = false,
                verified = false,
                status = "device_not_found",
                message = if (devices.isEmpty()) {
                    "কোনো স্মার্ট সকেট এখনো যোগ করা হয়নি। সেটিংস থেকে আপনার রুমের সকেট যোগ বা ডিসকভার করুন।"
                } else {
                    "এই রুম বা নামে কোনো কনফিগার করা স্মার্ট সকেট খুঁজে পাওয়া যায়নি।"
                }
            )
        }

        val succeededNames = mutableListOf<String>()
        val failedDetails = mutableListOf<String>()

        for (dev in targets) {
            val (ok, actualState, errMsg) = executeSingleDeviceWithRetry(dev, cleanAction)
            dev.powerState = actualState
            dev.reachable = actualState != "unreachable"
            if (ok) {
                succeededNames.add(dev.name)
            } else {
                failedDetails.add("${dev.name}: ${errMsg.ifBlank { actualState }}")
            }
        }
        saveDevices(devices)

        return if (failedDetails.isEmpty()) {
            val verb = if (cleanAction == "on") "অন করা হয়েছে এবং যাচাই সম্পন্ন হয়েছে" else "বন্ধ করা হয়েছে এবং যাচাই সম্পন্ন হয়েছে"
            SmartSocketOutcome(
                success = true,
                verified = true,
                status = "executed_verified",
                message = "${succeededNames.joinToString(", ")} সফলভাবে $verb।",
                data = getPublicConfigJson()
            )
        } else {
            SmartSocketOutcome(
                success = false,
                verified = false,
                status = if (succeededNames.isNotEmpty()) "partial_failure" else "verification_failed",
                message = "স্মার্ট সকেট যাচাই সম্পন্ন হয়নি (${failedDetails.joinToString("; ")})।",
                data = getPublicConfigJson()
            )
        }
    }

    fun getStatusBlocking(target: String, room: String, allDevices: Boolean): SmartSocketOutcome {
        val missing = evaluateMissingRequirements()
        if (missing.isNotEmpty()) {
            return SmartSocketOutcome(
                false, false, "not_configured",
                "স্মার্ট সকেট এখনো কনফিগার করা হয়নি। সেটিংস থেকে প্রোভাইডার সেটআপ করুন।"
            )
        }
        val devices = loadDevices()
        val targets = SmartSocketCommandParser.resolveTargets(devices, target, room, allDevices || (target.isBlank() && room.isBlank()))
        if (targets.isEmpty()) {
            return SmartSocketOutcome(false, false, "device_not_found", "কোনো কনফিগার করা স্মার্ট সকেট পাওয়া যায়নি।")
        }
        val summaries = mutableListOf<String>()
        var allVerified = true
        for (dev in targets) {
            val (verified, state) = readDeviceStateBlocking(dev)
            dev.powerState = state
            dev.reachable = state != "unreachable"
            if (!verified) allVerified = false
            val bnState = when (state) {
                "on" -> "অন"
                "off" -> "অফ"
                else -> "সংযোগহীন"
            }
            summaries.add("${dev.name}: $bnState")
        }
        saveDevices(devices)
        return SmartSocketOutcome(
            success = allVerified,
            verified = allVerified,
            status = if (allVerified) "executed_verified" else "partial_failure",
            message = "স্মার্ট সকেটের বর্তমান অবস্থা — ${summaries.joinToString(", ")}।",
            data = getPublicConfigJson()
        )
    }

    private fun executeSingleDeviceWithRetry(dev: SmartSocketDeviceRecord, action: String): Triple<Boolean, String, String> {
        var lastResult = Triple(false, "unknown", "execution_failed")
        for (attempt in 1..2) {
            lastResult = executeSingleDeviceOnce(dev, action)
            if (lastResult.first) return lastResult
            if (lastResult.third == "provider_bridge_required") return lastResult
            try {
                Thread.sleep(250L * attempt)
            } catch (_: InterruptedException) {
            }
        }
        return lastResult
    }

    private fun executeSingleDeviceOnce(dev: SmartSocketDeviceRecord, action: String): Triple<Boolean, String, String> {
        val provider = getProvider()
        if (provider == "home_assistant") {
            val domain = if (dev.externalId.contains(".")) dev.externalId.substringBefore(".") else if (dev.entityType == "light") "light" else "switch"
            val service = if (action == "on") "turn_on" else "turn_off"
            return try {
                val body = JSONObject().put("entity_id", dev.externalId).toString().toRequestBody(JSON_MEDIA)
                val req = Request.Builder()
                    .url("${getBaseUrl()}/api/services/$domain/$service")
                    .header("Authorization", "Bearer ${getAccessToken()}")
                    .post(body)
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        return Triple(false, "unreachable", "HA HTTP ${resp.code}")
                    }
                }
                val (verified, actual) = readDeviceStateBlocking(dev)
                val matched = verified && actual == action
                Triple(matched, actual, if (matched) "" else "verified state=$actual")
            } catch (e: Exception) {
                Triple(false, "unreachable", e.message ?: "network_error")
            }
        }

        if (provider == "sonoff_ewelink") {
            val host = dev.deviceHost.ifBlank { getBaseUrl() }
            val (okUrl, cleanHost) = SmartSocketCommandParser.validateEndpointUrl(host)
            if (!okUrl) return Triple(false, "unreachable", cleanHost)
            return try {
                val payload = JSONObject()
                    .put("deviceid", dev.externalId)
                    .put("data", JSONObject().put("switch", action))
                val req = Request.Builder()
                    .url("$cleanHost/zeroconf/switch")
                    .post(payload.toString().toRequestBody(JSON_MEDIA))
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return Triple(false, "unreachable", "Sonoff HTTP ${resp.code}")
                }
                val (verified, actual) = readDeviceStateBlocking(dev)
                val matched = verified && actual == action
                Triple(matched, actual, if (matched) "" else "verified state=$actual")
            } catch (e: Exception) {
                Triple(false, "unreachable", e.message ?: "sonoff_network_error")
            }
        }

        if (provider == "tuya_smartlife") {
            val base = TUYA_HOSTS[getRegion()] ?: TUYA_HOSTS["in"]!!
            return try {
                val token = fetchTuyaTokenBlocking(base) ?: return Triple(false, "unreachable", "tuya_token_failed")
                val cmdPath = "/v1.0/iot-03/devices/${URLEncoder.encode(dev.externalId, "UTF-8")}/commands"
                val bodyStr = JSONObject()
                    .put("commands", JSONArray().put(JSONObject().put("code", "switch_1").put("value", action == "on")))
                    .toString()
                val (sign, t, nonce) = signTuyaV2("POST", cmdPath, bodyStr, token)
                val req = Request.Builder()
                    .url("$base$cmdPath")
                    .header("client_id", getAccessId())
                    .header("access_token", token)
                    .header("sign", sign)
                    .header("t", t)
                    .header("nonce", nonce)
                    .header("sign_method", "HMAC-SHA256")
                    .post(bodyStr.toRequestBody(JSON_MEDIA))
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    val json = JSONObject(resp.body?.string().orEmpty().ifBlank { "{}" })
                    if (!resp.isSuccessful || !json.optBoolean("success", false)) {
                        return Triple(false, "unknown", json.optString("msg", "Tuya HTTP ${resp.code}"))
                    }
                }
                val (verified, actual) = readDeviceStateBlocking(dev)
                val matched = verified && actual == action
                Triple(matched, actual, if (matched) "" else "verified state=$actual")
            } catch (e: Exception) {
                Triple(false, "unreachable", e.message ?: "tuya_error")
            }
        }

        return Triple(false, "unknown", "provider_bridge_required")
    }

    private fun readDeviceStateBlocking(dev: SmartSocketDeviceRecord): Pair<Boolean, String> {
        val provider = getProvider()
        if (provider == "home_assistant") {
            return try {
                val req = Request.Builder()
                    .url("${getBaseUrl()}/api/states/${URLEncoder.encode(dev.externalId, "UTF-8")}")
                    .header("Authorization", "Bearer ${getAccessToken()}")
                    .get()
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return false to "unreachable"
                    val state = JSONObject(resp.body?.string().orEmpty().ifBlank { "{}" }).optString("state", "unknown").lowercase()
                    val verified = state == "on" || state == "off"
                    verified to (if (state == "unavailable") "unreachable" else state)
                }
            } catch (_: Exception) {
                false to "unreachable"
            }
        }
        if (provider == "sonoff_ewelink") {
            val host = dev.deviceHost.ifBlank { getBaseUrl() }
            val (okUrl, cleanHost) = SmartSocketCommandParser.validateEndpointUrl(host)
            if (!okUrl) return false to "unreachable"
            return try {
                val payload = JSONObject().put("deviceid", dev.externalId).put("data", JSONObject())
                val req = Request.Builder()
                    .url("$cleanHost/zeroconf/info")
                    .post(payload.toString().toRequestBody(JSON_MEDIA))
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return false to "unreachable"
                    val json = JSONObject(resp.body?.string().orEmpty().ifBlank { "{}" })
                    val sw = json.optJSONObject("data")?.optString("switch", "unknown")?.lowercase().orEmpty()
                    (sw == "on" || sw == "off") to sw.ifBlank { "unknown" }
                }
            } catch (_: Exception) {
                false to "unreachable"
            }
        }
        if (provider == "tuya_smartlife") {
            val base = TUYA_HOSTS[getRegion()] ?: TUYA_HOSTS["in"]!!
            return try {
                val token = fetchTuyaTokenBlocking(base) ?: return false to "unreachable"
                val statusPath = "/v1.0/iot-03/devices/${URLEncoder.encode(dev.externalId, "UTF-8")}/status"
                val (sign, t, nonce) = signTuyaV2("GET", statusPath, "", token)
                val req = Request.Builder()
                    .url("$base$statusPath")
                    .header("client_id", getAccessId())
                    .header("access_token", token)
                    .header("sign", sign)
                    .header("t", t)
                    .header("nonce", nonce)
                    .header("sign_method", "HMAC-SHA256")
                    .get()
                    .build()
                httpClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return false to "unreachable"
                    val json = JSONObject(resp.body?.string().orEmpty().ifBlank { "{}" })
                    val arr = json.optJSONArray("result") ?: return false to "unknown"
                    for (i in 0 until arr.length()) {
                        val item = arr.optJSONObject(i) ?: continue
                        if (item.optString("code", "").startsWith("switch")) {
                            val onVal = item.optBoolean("value", false)
                            return true to (if (onVal) "on" else "off")
                        }
                    }
                    false to "unknown"
                }
            } catch (_: Exception) {
                false to "unreachable"
            }
        }
        return false to "unknown"
    }

    private fun fetchTuyaTokenBlocking(base: String): String? {
        val path = "/v1.0/token?grant_type=1"
        val (sign, t, nonce) = signTuyaV2("GET", path, "", "")
        val req = Request.Builder()
            .url("$base$path")
            .header("client_id", getAccessId())
            .header("sign", sign)
            .header("t", t)
            .header("nonce", nonce)
            .header("sign_method", "HMAC-SHA256")
            .get()
            .build()
        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return null
            val json = JSONObject(resp.body?.string().orEmpty().ifBlank { "{}" })
            return json.optJSONObject("result")?.optString("access_token", "")?.ifBlank { null }
        }
    }

    private fun signTuyaV2(method: String, pathAndQuery: String, body: String, token: String): Triple<String, String, String> {
        val t = System.currentTimeMillis().toString()
        val nonce = UUID.randomUUID().toString().replace("-", "")
        val bodyHash = MessageDigest.getInstance("SHA-256")
            .digest(body.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        val stringToSign = "$method\n$bodyHash\n\n$pathAndQuery"
        val payload = "${getAccessId()}$token$t$nonce$stringToSign"
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(getAccessSecret().toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val sig = mac.doFinal(payload.toByteArray(Charsets.UTF_8)).joinToString("") { "%02X".format(it) }
        return Triple(sig, t, nonce)
    }

    companion object {
        private const val PREFS_NAME = "zoni_smart_socket_prefs"
        private const val KEY_PROVIDER = "provider"
        private const val KEY_BASE_URL = "base_url"
        private const val KEY_REGION = "region"
        private const val KEY_ACCESS_ID = "access_id"
        private const val KEY_ACCESS_TOKEN = "access_token"
        private const val KEY_ACCESS_SECRET = "access_secret"
        private const val KEY_DEVICES_JSON = "devices_json"
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
        private val TUYA_HOSTS = mapOf(
            "in" to "https://openapi.tuyain.com",
            "us" to "https://openapi.tuyaus.com",
            "eu" to "https://openapi.tuyaeu.com",
            "cn" to "https://openapi.tuyacn.com"
        )
    }
}
