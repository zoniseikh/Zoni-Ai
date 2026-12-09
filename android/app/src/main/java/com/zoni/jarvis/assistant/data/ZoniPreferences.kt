package com.zoni.jarvis.assistant.data

import android.content.Context
import android.content.SharedPreferences
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.zoni.jarvis.assistant.domain.CompanionMode
import com.zoni.jarvis.assistant.domain.SupportedLanguage
import com.zoni.jarvis.assistant.domain.VoiceProfile
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.zoniDataStore: DataStore<Preferences> by preferencesDataStore(name = "zoni_ai_prefs")

data class ZoniUserSettings(
    val selectedAffectionName: String = "Boss",
    val activeLanguage: SupportedLanguage = SupportedLanguage.BENGALI,
    val activeMode: CompanionMode = CompanionMode.ROMANTIC,
    val selectedVoice: VoiceProfile = VoiceProfile.KORE,
    val voiceAutoPlay: Boolean = true,
    val voiceMuted: Boolean = false,
    val soundFxEnabled: Boolean = true,
    val onboardingCompleted: Boolean = false,
    val floatingOrbEnabled: Boolean = false,
    val wakeWordEnabled: Boolean = true,
    val backgroundListeningEnabled: Boolean = true,
    val wakePhrase: String = com.zoni.jarvis.assistant.wakeword.WakeWordConfig.DEFAULT_WAKE_PHRASE,
    val strictAnswerMode: Boolean = true,
    val volumeButtonGestureEnabled: Boolean = true,
    val volumeButtonGestureType: String = ZoniPreferences.DEFAULT_VOLUME_GESTURE_TYPE,
    val halfDuplexEnabled: Boolean = true,
    val responseSpeed: String = ZoniPreferences.DEFAULT_RESPONSE_SPEED,
    val echoSettleMs: Int = ZoniPreferences.DEFAULT_ECHO_SETTLE_MS
)

class ZoniPreferences(private val context: Context) {

    private object Keys {
        val AFFECTION_NAME = stringPreferencesKey("zoni_selected_affection_name")
        val ACTIVE_LANGUAGE = stringPreferencesKey("zoni_active_language")
        val ACTIVE_MODE = stringPreferencesKey("zoni_companion_mode")
        val SELECTED_VOICE = stringPreferencesKey("zoni_selected_voice")
        val VOICE_AUTO_PLAY = booleanPreferencesKey("zoni_voice_autoplay")
        val VOICE_MUTED = booleanPreferencesKey("zoni_voice_muted")
        val SOUND_FX = booleanPreferencesKey("zoni_sound_fx")
        val ONBOARDING_DONE = booleanPreferencesKey("zoni_onboarding_completed")
        val FLOATING_ORB = booleanPreferencesKey("zoni_floating_orb_enabled")
        val WAKE_WORD_ENABLED = booleanPreferencesKey("zoni_wake_word_enabled")
        val BACKGROUND_LISTENING_ENABLED = booleanPreferencesKey("zoni_background_listening_enabled")
        val WAKE_PHRASE = stringPreferencesKey("zoni_wake_phrase")
        val STRICT_ANSWER_MODE = booleanPreferencesKey("zoni_strict_answer_mode")
        val VOLUME_GESTURE_ENABLED = booleanPreferencesKey("zoni_volume_gesture_enabled")
        val VOLUME_GESTURE_TYPE = stringPreferencesKey("zoni_volume_gesture_type")
        val HALF_DUPLEX_ENABLED = booleanPreferencesKey("zoni_half_duplex_enabled")
        val RESPONSE_SPEED = stringPreferencesKey("zoni_response_speed")
        val ECHO_SETTLE_MS = intPreferencesKey("zoni_echo_settle_ms")
    }

    private val syncPrefs: SharedPreferences by lazy {
        context.getSharedPreferences("zoni_wake_sync_prefs", Context.MODE_PRIVATE)
    }

    private val secureKeyManager: SecureKeyManager by lazy {
        SecureKeyManager(context.applicationContext)
    }

    val settingsFlow: Flow<ZoniUserSettings> = context.zoniDataStore.data.map { prefs ->
        ZoniUserSettings(
            selectedAffectionName = prefs[Keys.AFFECTION_NAME]?.takeIf { it.isNotBlank() } ?: "Boss",
            activeLanguage = SupportedLanguage.fromCode(prefs[Keys.ACTIVE_LANGUAGE]),
            activeMode = CompanionMode.fromId(prefs[Keys.ACTIVE_MODE]),
            selectedVoice = VoiceProfile.fromId(prefs[Keys.SELECTED_VOICE]),
            voiceAutoPlay = prefs[Keys.VOICE_AUTO_PLAY] ?: true,
            voiceMuted = prefs[Keys.VOICE_MUTED] ?: false,
            soundFxEnabled = prefs[Keys.SOUND_FX] ?: true,
            onboardingCompleted = prefs[Keys.ONBOARDING_DONE] ?: false,
            floatingOrbEnabled = prefs[Keys.FLOATING_ORB] ?: false,
            wakeWordEnabled = prefs[Keys.WAKE_WORD_ENABLED] ?: isWakeWordEnabledSync(),
            backgroundListeningEnabled = prefs[Keys.BACKGROUND_LISTENING_ENABLED] ?: isBackgroundListeningEnabledSync(),
            wakePhrase = prefs[Keys.WAKE_PHRASE]?.takeIf { it.isNotBlank() } ?: getWakePhraseSync(),
            strictAnswerMode = prefs[Keys.STRICT_ANSWER_MODE] ?: isStrictAnswerModeSync(),
            volumeButtonGestureEnabled = prefs[Keys.VOLUME_GESTURE_ENABLED] ?: isVolumeButtonGestureEnabledSync(),
            volumeButtonGestureType = prefs[Keys.VOLUME_GESTURE_TYPE]?.takeIf { it.isNotBlank() } ?: getVolumeButtonGestureTypeSync(),
            halfDuplexEnabled = prefs[Keys.HALF_DUPLEX_ENABLED] ?: isHalfDuplexEnabledSync(),
            responseSpeed = prefs[Keys.RESPONSE_SPEED]?.takeIf { it.isNotBlank() } ?: getResponseSpeedSync(),
            echoSettleMs = (prefs[Keys.ECHO_SETTLE_MS] ?: getEchoSettleMsSync()).coerceIn(150, 400)
        )
    }

    suspend fun setAffectionName(name: String) {
        val clean = name.trim().ifEmpty { return }
        syncPrefs.edit().putString(SYNC_AFFECTION_NAME, clean).apply()
        context.zoniDataStore.edit { it[Keys.AFFECTION_NAME] = clean }
    }

    suspend fun setLanguage(lang: SupportedLanguage) {
        syncPrefs.edit().putString(SYNC_ACTIVE_LANGUAGE, lang.code).apply()
        context.zoniDataStore.edit { it[Keys.ACTIVE_LANGUAGE] = lang.code }
    }

    suspend fun setMode(mode: CompanionMode) {
        syncPrefs.edit().putString(SYNC_ACTIVE_MODE, mode.id).apply()
        context.zoniDataStore.edit { it[Keys.ACTIVE_MODE] = mode.id }
    }

    suspend fun setVoice(voice: VoiceProfile) {
        syncPrefs.edit().putString(SYNC_SELECTED_VOICE, voice.id).apply()
        context.zoniDataStore.edit { it[Keys.SELECTED_VOICE] = voice.id }
    }

    suspend fun setVoiceAutoPlay(enabled: Boolean) {
        context.zoniDataStore.edit { it[Keys.VOICE_AUTO_PLAY] = enabled }
    }

    suspend fun setVoiceMuted(muted: Boolean) {
        syncPrefs.edit().putBoolean(SYNC_VOICE_MUTED, muted).apply()
        context.zoniDataStore.edit { it[Keys.VOICE_MUTED] = muted }
    }

    suspend fun setSoundFxEnabled(enabled: Boolean) {
        context.zoniDataStore.edit { it[Keys.SOUND_FX] = enabled }
    }

    suspend fun setOnboardingCompleted(completed: Boolean) {
        context.zoniDataStore.edit { it[Keys.ONBOARDING_DONE] = completed }
    }

    suspend fun setFloatingOrbEnabled(enabled: Boolean) {
        context.zoniDataStore.edit { it[Keys.FLOATING_ORB] = enabled }
    }

    suspend fun setWakeWordEnabled(enabled: Boolean) {
        setWakeWordEnabledSync(enabled)
        context.zoniDataStore.edit { it[Keys.WAKE_WORD_ENABLED] = enabled }
    }

    suspend fun setBackgroundListeningEnabled(enabled: Boolean) {
        setBackgroundListeningEnabledSync(enabled)
        context.zoniDataStore.edit { it[Keys.BACKGROUND_LISTENING_ENABLED] = enabled }
    }

    suspend fun setWakePhrase(phrase: String) {
        val clean = phrase.trim().ifBlank { com.zoni.jarvis.assistant.wakeword.WakeWordConfig.DEFAULT_WAKE_PHRASE }
        setWakePhraseSync(clean)
        context.zoniDataStore.edit { it[Keys.WAKE_PHRASE] = clean }
    }

    fun isWakeWordEnabledSync(): Boolean = syncPrefs.getBoolean(SYNC_WAKE_WORD_ENABLED, true)

    fun setWakeWordEnabledSync(enabled: Boolean) {
        syncPrefs.edit().putBoolean(SYNC_WAKE_WORD_ENABLED, enabled).commit()
    }

    fun isBackgroundListeningEnabledSync(): Boolean = syncPrefs.getBoolean(SYNC_BG_LISTENING_ENABLED, true)

    fun setBackgroundListeningEnabledSync(enabled: Boolean) {
        syncPrefs.edit().putBoolean(SYNC_BG_LISTENING_ENABLED, enabled).commit()
    }

    fun getWakePhraseSync(): String {
        val defaultPhrase = com.zoni.jarvis.assistant.wakeword.WakeWordConfig.DEFAULT_WAKE_PHRASE
        return syncPrefs.getString(SYNC_WAKE_PHRASE, defaultPhrase)
            ?.trim()
            ?.ifBlank { defaultPhrase }
            ?: defaultPhrase
    }

    fun setWakePhraseSync(phrase: String): Boolean {
        val defaultPhrase = com.zoni.jarvis.assistant.wakeword.WakeWordConfig.DEFAULT_WAKE_PHRASE
        val clean = phrase.trim().take(32).ifBlank { defaultPhrase }
        return syncPrefs.edit().putString(SYNC_WAKE_PHRASE, clean).commit()
    }

    fun isStrictAnswerModeSync(): Boolean = syncPrefs.getBoolean(SYNC_STRICT_ANSWER_MODE, true)

    fun setStrictAnswerModeSync(enabled: Boolean): Boolean {
        return syncPrefs.edit().putBoolean(SYNC_STRICT_ANSWER_MODE, enabled).commit()
    }

    fun isVolumeButtonGestureEnabledSync(): Boolean = syncPrefs.getBoolean(SYNC_VOLUME_GESTURE_ENABLED, true)

    fun setVolumeButtonGestureEnabledSync(enabled: Boolean): Boolean {
        return syncPrefs.edit().putBoolean(SYNC_VOLUME_GESTURE_ENABLED, enabled).commit()
    }

    fun getVolumeButtonGestureTypeSync(): String {
        val raw = syncPrefs.getString(SYNC_VOLUME_GESTURE_TYPE, DEFAULT_VOLUME_GESTURE_TYPE)
            ?.trim()?.lowercase()
        return when (raw) {
            "double_volume_up", "volume_up_down_chord", "long_press_volume_down" -> raw
            else -> DEFAULT_VOLUME_GESTURE_TYPE
        }
    }

    fun setVolumeButtonGestureTypeSync(type: String): Boolean {
        val normalized = when (type.trim().lowercase()) {
            "double_volume_up", "volume_up_down_chord", "long_press_volume_down" -> type.trim().lowercase()
            else -> DEFAULT_VOLUME_GESTURE_TYPE
        }
        return syncPrefs.edit().putString(SYNC_VOLUME_GESTURE_TYPE, normalized).commit()
    }

    fun isHalfDuplexEnabledSync(): Boolean = syncPrefs.getBoolean(SYNC_HALF_DUPLEX_ENABLED, true)

    fun setHalfDuplexEnabledSync(enabled: Boolean): Boolean {
        return syncPrefs.edit().putBoolean(SYNC_HALF_DUPLEX_ENABLED, enabled).commit()
    }

    fun getResponseSpeedSync(): String {
        val raw = syncPrefs.getString(SYNC_RESPONSE_SPEED, DEFAULT_RESPONSE_SPEED)
            ?.trim()?.lowercase()
        return when (raw) {
            "fast", "balanced", "careful" -> raw
            else -> DEFAULT_RESPONSE_SPEED
        }
    }

    fun setResponseSpeedSync(speed: String): Boolean {
        val normalized = when (speed.trim().lowercase()) {
            "fast", "balanced", "careful" -> speed.trim().lowercase()
            else -> DEFAULT_RESPONSE_SPEED
        }
        return syncPrefs.edit().putString(SYNC_RESPONSE_SPEED, normalized).commit()
    }

    fun getEchoSettleMsSync(): Int {
        return syncPrefs.getInt(SYNC_ECHO_SETTLE_MS, DEFAULT_ECHO_SETTLE_MS).coerceIn(150, 400)
    }

    fun setEchoSettleMsSync(ms: Int): Boolean {
        return syncPrefs.edit().putInt(SYNC_ECHO_SETTLE_MS, ms.coerceIn(150, 400)).commit()
    }

    fun getUserSettingsSync(): ZoniUserSettings {
        return ZoniUserSettings(
            selectedAffectionName = syncPrefs.getString(SYNC_AFFECTION_NAME, "Boss")
                ?.trim()?.ifBlank { "Boss" } ?: "Boss",
            activeLanguage = SupportedLanguage.fromCode(syncPrefs.getString(SYNC_ACTIVE_LANGUAGE, null)),
            activeMode = CompanionMode.fromId(syncPrefs.getString(SYNC_ACTIVE_MODE, null)),
            selectedVoice = VoiceProfile.fromId(syncPrefs.getString(SYNC_SELECTED_VOICE, null)),
            voiceMuted = syncPrefs.getBoolean(SYNC_VOICE_MUTED, false),
            wakeWordEnabled = isWakeWordEnabledSync(),
            backgroundListeningEnabled = isBackgroundListeningEnabledSync(),
            wakePhrase = getWakePhraseSync(),
            strictAnswerMode = isStrictAnswerModeSync(),
            volumeButtonGestureEnabled = isVolumeButtonGestureEnabledSync(),
            volumeButtonGestureType = getVolumeButtonGestureTypeSync(),
            halfDuplexEnabled = isHalfDuplexEnabledSync(),
            responseSpeed = getResponseSpeedSync(),
            echoSettleMs = getEchoSettleMsSync()
        )
    }

    fun syncAssistantSettingsSync(
        affectionName: String? = null,
        languageCode: String? = null,
        modeId: String? = null,
        voiceId: String? = null,
        voiceMuted: Boolean? = null,
        strictAnswerMode: Boolean? = null,
        halfDuplexEnabled: Boolean? = null,
        responseSpeed: String? = null,
        echoSettleMs: Int? = null
    ) {
        val editor = syncPrefs.edit()
        affectionName?.trim()?.takeIf { it.isNotEmpty() }?.let { editor.putString(SYNC_AFFECTION_NAME, it) }
        languageCode?.trim()?.takeIf { it.isNotEmpty() }?.let { editor.putString(SYNC_ACTIVE_LANGUAGE, it) }
        modeId?.trim()?.takeIf { it.isNotEmpty() }?.let { editor.putString(SYNC_ACTIVE_MODE, it) }
        voiceId?.trim()?.takeIf { it.isNotEmpty() }?.let { editor.putString(SYNC_SELECTED_VOICE, it) }
        voiceMuted?.let { editor.putBoolean(SYNC_VOICE_MUTED, it) }
        strictAnswerMode?.let { editor.putBoolean(SYNC_STRICT_ANSWER_MODE, it) }
        halfDuplexEnabled?.let { editor.putBoolean(SYNC_HALF_DUPLEX_ENABLED, it) }
        responseSpeed?.trim()?.lowercase()?.takeIf { it in setOf("fast", "balanced", "careful") }?.let {
            editor.putString(SYNC_RESPONSE_SPEED, it)
        }
        echoSettleMs?.let { editor.putInt(SYNC_ECHO_SETTLE_MS, it.coerceIn(150, 400)) }
        editor.apply()
    }

    fun getGeminiApiKey(): String = secureKeyManager.getApiKey().orEmpty()

    fun saveGeminiApiKey(apiKey: String): Boolean = secureKeyManager.saveApiKey(apiKey)

    fun deleteGeminiApiKey(): Boolean = secureKeyManager.deleteApiKey()

    fun hasGeminiApiKey(): Boolean = secureKeyManager.hasApiKey()

    fun getMaskedGeminiApiKeyPreview(): String? = secureKeyManager.getMaskedApiKeyPreview()

    fun isKeystoreBacked(): Boolean = secureKeyManager.isUsingAndroidKeystore()

    // --- Optional Consent-Based On-Device Speaker Verification Profile (Encrypted at Rest) ---

    fun getSpeakerVerificationConfigSync(): com.zoni.jarvis.assistant.audio.SpeakerVerificationConfig {
        return com.zoni.jarvis.assistant.audio.SpeakerVerificationConfig(
            enabled = syncPrefs.getBoolean(SYNC_SPEAKER_VERIFY_ENABLED, false),
            strictMode = syncPrefs.getBoolean(SYNC_SPEAKER_VERIFY_STRICT, false),
            acceptThreshold = syncPrefs.getFloat(SYNC_SPEAKER_ACCEPT_THRESHOLD, 0.78f).coerceIn(0.55f, 0.95f),
            uncertainThreshold = syncPrefs.getFloat(SYNC_SPEAKER_UNCERTAIN_THRESHOLD, 0.56f).coerceIn(0.35f, 0.85f)
        )
    }

    fun setSpeakerVerificationConfigSync(
        enabled: Boolean,
        strictMode: Boolean = false,
        acceptThreshold: Float = 0.78f,
        uncertainThreshold: Float = 0.56f
    ) {
        syncPrefs.edit()
            .putBoolean(SYNC_SPEAKER_VERIFY_ENABLED, enabled)
            .putBoolean(SYNC_SPEAKER_VERIFY_STRICT, strictMode)
            .putFloat(SYNC_SPEAKER_ACCEPT_THRESHOLD, acceptThreshold.coerceIn(0.55f, 0.95f))
            .putFloat(SYNC_SPEAKER_UNCERTAIN_THRESHOLD, uncertainThreshold.coerceIn(0.35f, 0.85f))
            .apply()
    }

    fun saveSpeakerVoiceprintSync(voiceprint: com.zoni.jarvis.assistant.audio.SpeakerVoiceprint): Boolean {
        val rawJson = voiceprint.toJson()
        val (stored, encrypted) = secureKeyManager.encryptLocalMemoryText(rawJson)
        syncPrefs.edit()
            .putString(SYNC_SPEAKER_VOICEPRINT_PAYLOAD, stored)
            .putBoolean(SYNC_SPEAKER_VOICEPRINT_ENCRYPTED, encrypted)
            .apply()
        return true
    }

    fun getSpeakerVoiceprintSync(): com.zoni.jarvis.assistant.audio.SpeakerVoiceprint? {
        val stored = syncPrefs.getString(SYNC_SPEAKER_VOICEPRINT_PAYLOAD, null) ?: return null
        val isEncrypted = syncPrefs.getBoolean(SYNC_SPEAKER_VOICEPRINT_ENCRYPTED, false)
        val rawJson = secureKeyManager.decryptLocalMemoryText(stored, isEncrypted)
        return com.zoni.jarvis.assistant.audio.SpeakerVoiceprint.fromJson(rawJson)
    }

    fun clearSpeakerVoiceprintSync(): Boolean {
        syncPrefs.edit()
            .remove(SYNC_SPEAKER_VOICEPRINT_PAYLOAD)
            .remove(SYNC_SPEAKER_VOICEPRINT_ENCRYPTED)
            .putBoolean(SYNC_SPEAKER_VERIFY_ENABLED, false)
            .putBoolean(SYNC_SPEAKER_VERIFY_STRICT, false)
            .apply()
        return true
    }

    companion object {
        private const val SYNC_WAKE_WORD_ENABLED = "zoni_sync_wake_word_enabled"
        private const val SYNC_BG_LISTENING_ENABLED = "zoni_sync_bg_listening_enabled"
        private const val SYNC_WAKE_PHRASE = "zoni_sync_wake_phrase"
        private const val SYNC_AFFECTION_NAME = "zoni_sync_affection_name"
        private const val SYNC_ACTIVE_LANGUAGE = "zoni_sync_active_language"
        private const val SYNC_ACTIVE_MODE = "zoni_sync_active_mode"
        private const val SYNC_SELECTED_VOICE = "zoni_sync_selected_voice"
        private const val SYNC_VOICE_MUTED = "zoni_sync_voice_muted"
        private const val SYNC_SPEAKER_VERIFY_ENABLED = "zoni_sync_speaker_verify_enabled"
        private const val SYNC_SPEAKER_VERIFY_STRICT = "zoni_sync_speaker_verify_strict"
        private const val SYNC_SPEAKER_ACCEPT_THRESHOLD = "zoni_sync_speaker_accept_threshold"
        private const val SYNC_SPEAKER_UNCERTAIN_THRESHOLD = "zoni_sync_speaker_uncertain_threshold"
        private const val SYNC_SPEAKER_VOICEPRINT_PAYLOAD = "zoni_sync_speaker_voiceprint_payload"
        private const val SYNC_SPEAKER_VOICEPRINT_ENCRYPTED = "zoni_sync_speaker_voiceprint_encrypted"
        private const val SYNC_STRICT_ANSWER_MODE = "zoni_sync_strict_answer_mode"
        private const val SYNC_VOLUME_GESTURE_ENABLED = "zoni_sync_volume_gesture_enabled"
        private const val SYNC_VOLUME_GESTURE_TYPE = "zoni_sync_volume_gesture_type"
        const val DEFAULT_VOLUME_GESTURE_TYPE = "double_volume_up"
        private const val SYNC_HALF_DUPLEX_ENABLED = "zoni_sync_half_duplex_enabled"
        private const val SYNC_RESPONSE_SPEED = "zoni_sync_response_speed"
        private const val SYNC_ECHO_SETTLE_MS = "zoni_sync_echo_settle_ms"
        const val DEFAULT_RESPONSE_SPEED = "balanced"
        const val DEFAULT_ECHO_SETTLE_MS = 250
    }
}
