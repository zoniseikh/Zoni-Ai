package com.zoni.jarvis.assistant.audio

import org.json.JSONObject

/**
 * Lightweight, zero-overhead monotonic latency instrumentation for the Zoni AI voice pipeline.
 * Records real wall-clock monotonic timestamps (`System.nanoTime()`) for each pipeline stage —
 * never estimates or fabricates measurements.
 */
enum class VoicePipelineStage(val key: String) {
    MIC_CAPTURE("mic_capture"),
    AUDIO_PROCESSING("audio_processing"),
    WAKE_WORD_DETECTION("wake_word_detection"),
    SPEECH_ENDPOINT_DETECTION("speech_endpoint_detection"),
    SPEECH_RECOGNITION("speech_recognition"),
    INTENT_CLASSIFICATION("intent_classification"),
    COMMAND_CLASSIFICATION("command_classification"),
    LOCAL_ACTION_DISPATCH("local_action_dispatch"),
    APPLICATION_LAUNCH("application_launch"),
    ACCESSIBILITY_INTERACTION("accessibility_interaction"),
    ACTION_EXECUTION("action_execution"),
    GEMINI_FIRST_TOKEN("gemini_first_token"),
    NETWORK_TO_FIRST_BYTE("network_to_first_byte"),
    PLAYBACK_START("playback_start"),
    EOS_TO_FIRST_AUDIO("eos_to_first_audio"),
    FIRST_AUDIBLE_TTS("first_audible_tts"),
    VOICE_RESPONSE("voice_response")
}

data class VoicePipelineTurnMetrics(
    val turnId: Long,
    val stageDurationsMs: Map<String, Double>,
    val totalEndToEndMs: Double,
    val executedLocally: Boolean,
    val completedAtMs: Long
) {
    fun toJson(): String {
        val stagesObj = JSONObject()
        stageDurationsMs.forEach { (k, v) -> stagesObj.put(k, v) }
        return JSONObject()
            .put("turnId", turnId)
            .put("stageDurationsMs", stagesObj)
            .put("totalEndToEndMs", totalEndToEndMs)
            .put("executedLocally", executedLocally)
            .put("completedAtMs", completedAtMs)
            .toString()
    }
}

class VoiceLatencyTracker(
    private val maxHistory: Int = 20,
    private val nanoClock: () -> Long = { System.nanoTime() }
) {
    private var turnSeq: Long = 0L
    private var activeTurnId: Long = 0L
    private var turnStartNs: Long = 0L
    private val stageStartNs = LinkedHashMap<VoicePipelineStage, Long>()
    private val stageDurationsMs = LinkedHashMap<String, Double>()
    private val recentTurns = ArrayDeque<VoicePipelineTurnMetrics>()

    @Synchronized
    fun beginTurn(): Long {
        turnSeq++
        activeTurnId = turnSeq
        turnStartNs = nanoClock()
        stageStartNs.clear()
        stageDurationsMs.clear()
        return activeTurnId
    }

    @Synchronized
    fun markStageStart(stage: VoicePipelineStage) {
        if (activeTurnId == 0L) beginTurn()
        stageStartNs[stage] = nanoClock()
    }

    @Synchronized
    fun markStageEnd(stage: VoicePipelineStage): Double {
        val now = nanoClock()
        val start = stageStartNs.remove(stage) ?: return 0.0
        val elapsedMs = ((now - start).coerceAtLeast(0L)) / 1_000_000.0
        val existing = stageDurationsMs[stage.key] ?: 0.0
        val updated = existing + elapsedMs
        stageDurationsMs[stage.key] = updated
        return elapsedMs
    }

    @Synchronized
    fun recordStageDurationMs(stage: VoicePipelineStage, durationMs: Double) {
        if (activeTurnId == 0L) beginTurn()
        val safe = durationMs.coerceAtLeast(0.0)
        stageDurationsMs[stage.key] = (stageDurationsMs[stage.key] ?: 0.0) + safe
    }

    @Synchronized
    fun finishTurn(executedLocally: Boolean = false): VoicePipelineTurnMetrics {
        val now = nanoClock()
        val totalMs = if (turnStartNs > 0L) {
            ((now - turnStartNs).coerceAtLeast(0L)) / 1_000_000.0
        } else {
            stageDurationsMs.values.sum()
        }
        val metrics = VoicePipelineTurnMetrics(
            turnId = activeTurnId,
            stageDurationsMs = LinkedHashMap(stageDurationsMs),
            totalEndToEndMs = totalMs,
            executedLocally = executedLocally,
            completedAtMs = System.currentTimeMillis()
        )
        recentTurns.addLast(metrics)
        while (recentTurns.size > maxHistory) {
            recentTurns.removeFirst()
        }
        activeTurnId = 0L
        turnStartNs = 0L
        stageStartNs.clear()
        stageDurationsMs.clear()
        return metrics
    }

    @Synchronized
    fun getLastTurn(): VoicePipelineTurnMetrics? = recentTurns.lastOrNull()

    @Synchronized
    fun getRecentTurns(): List<VoicePipelineTurnMetrics> = recentTurns.toList()

    @Synchronized
    fun getMedianEndToEndMs(): Double =
        computePercentile(recentTurns.map { it.totalEndToEndMs }, 50.0)

    @Synchronized
    fun getP95EndToEndMs(): Double =
        computePercentile(recentTurns.map { it.totalEndToEndMs }, 95.0)

    @Synchronized
    fun getMedianEosToFirstAudioMs(): Double =
        computePercentile(
            recentTurns.mapNotNull { it.stageDurationsMs[VoicePipelineStage.EOS_TO_FIRST_AUDIO.key] },
            50.0
        )

    @Synchronized
    fun getP95EosToFirstAudioMs(): Double =
        computePercentile(
            recentTurns.mapNotNull { it.stageDurationsMs[VoicePipelineStage.EOS_TO_FIRST_AUDIO.key] },
            95.0
        )

    @Synchronized
    fun getSummaryJson(): String {
        val last = recentTurns.lastOrNull()
        val avgStages = JSONObject()
        val medianStages = JSONObject()
        val p95Stages = JSONObject()
        for (stage in VoicePipelineStage.entries) {
            val vals = recentTurns.mapNotNull { it.stageDurationsMs[stage.key] }
            if (vals.isNotEmpty()) {
                avgStages.put(stage.key, vals.average())
                medianStages.put(stage.key, computePercentile(vals, 50.0))
                p95Stages.put(stage.key, computePercentile(vals, 95.0))
            }
        }
        val totals = recentTurns.map { it.totalEndToEndMs }
        val avgTotal = if (totals.isNotEmpty()) totals.average() else 0.0
        val eosVals = recentTurns.mapNotNull { it.stageDurationsMs[VoicePipelineStage.EOS_TO_FIRST_AUDIO.key] }
        return JSONObject()
            .put("sampleCount", recentTurns.size)
            .put("averageEndToEndMs", avgTotal)
            .put("medianEndToEndMs", computePercentile(totals, 50.0))
            .put("p95EndToEndMs", computePercentile(totals, 95.0))
            .put("eosToFirstAudioSampleCount", eosVals.size)
            .put("medianEosToFirstAudioMs", computePercentile(eosVals, 50.0))
            .put("p95EosToFirstAudioMs", computePercentile(eosVals, 95.0))
            .put("averageStageDurationsMs", avgStages)
            .put("medianStageDurationsMs", medianStages)
            .put("p95StageDurationsMs", p95Stages)
            .put("lastTurn", last?.let { JSONObject(it.toJson()) } ?: JSONObject.NULL)
            .toString()
    }

    companion object {
        fun computePercentile(values: List<Double>, percentile: Double): Double {
            val sorted = values.filter { it.isFinite() && it >= 0.0 }.sorted()
            if (sorted.isEmpty()) return 0.0
            if (sorted.size == 1) return sorted[0]
            val p = percentile.coerceIn(0.0, 100.0) / 100.0
            val idx = p * (sorted.size - 1)
            val lo = kotlin.math.floor(idx).toInt()
            val hi = kotlin.math.ceil(idx).toInt()
            if (lo == hi) return sorted[lo]
            val weight = idx - lo
            return sorted[lo] * (1.0 - weight) + sorted[hi] * weight
        }
    }
}
