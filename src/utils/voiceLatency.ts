/**
 * Real monotonic stage-by-stage latency instrumentation for Zoni AI's voice pipeline.
 * Records actual `performance.now()` timestamps — never estimates or invents timings.
 */

export type VoicePipelineStage =
  | 'mic_capture'
  | 'audio_processing'
  | 'wake_word_detection'
  | 'speech_endpoint_detection'
  | 'speech_recognition'
  | 'intent_classification'
  | 'command_classification'
  | 'local_action_dispatch'
  | 'application_launch'
  | 'accessibility_interaction'
  | 'action_execution'
  | 'gemini_first_token'
  | 'network_to_first_byte'
  | 'playback_start'
  | 'eos_to_first_audio'
  | 'first_audible_tts'
  | 'voice_response';

export const ALL_VOICE_PIPELINE_STAGES: readonly VoicePipelineStage[] = [
  'mic_capture',
  'audio_processing',
  'wake_word_detection',
  'speech_endpoint_detection',
  'speech_recognition',
  'intent_classification',
  'command_classification',
  'local_action_dispatch',
  'application_launch',
  'accessibility_interaction',
  'action_execution',
  'gemini_first_token',
  'network_to_first_byte',
  'playback_start',
  'eos_to_first_audio',
  'first_audible_tts',
  'voice_response',
] as const;

export interface VoicePipelineTurnMetrics {
  turnId: number;
  stageDurationsMs: Partial<Record<VoicePipelineStage, number>>;
  totalEndToEndMs: number;
  executedLocally: boolean;
  completedAtMs: number;
}

export interface VoiceLatencySummary {
  sampleCount: number;
  averageEndToEndMs: number;
  medianEndToEndMs: number;
  p95EndToEndMs: number;
  eosToFirstAudioSampleCount: number;
  medianEosToFirstAudioMs: number;
  p95EosToFirstAudioMs: number;
  averageStageDurationsMs: Partial<Record<VoicePipelineStage, number>>;
  medianStageDurationsMs: Partial<Record<VoicePipelineStage, number>>;
  p95StageDurationsMs: Partial<Record<VoicePipelineStage, number>>;
  lastTurn: VoicePipelineTurnMetrics | null;
}

/**
 * Computes an honest linear-interpolated percentile (0..100) from real measured samples.
 * Returns 0 when no samples exist.
 */
export function computeLatencyPercentile(values: readonly number[], percentile: number): number {
  const valid = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return 0;
  if (valid.length === 1) return valid[0];
  const clampedP = Math.max(0, Math.min(100, percentile));
  const rank = (clampedP / 100) * (valid.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return valid[low];
  const weight = rank - low;
  return valid[low] * (1 - weight) + valid[high] * weight;
}

export class VoiceLatencyTracker {
  private turnSeq = 0;
  private activeTurnId = 0;
  private turnStartMs = 0;
  private stageStartMs = new Map<VoicePipelineStage, number>();
  private stageDurationsMs: Partial<Record<VoicePipelineStage, number>> = {};
  private recentTurns: VoicePipelineTurnMetrics[] = [];

  constructor(
    private readonly maxHistory: number = 30,
    private readonly nowClock: () => number = () =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()
  ) {}

  public beginTurn(): number {
    this.turnSeq += 1;
    this.activeTurnId = this.turnSeq;
    this.turnStartMs = this.nowClock();
    this.stageStartMs.clear();
    this.stageDurationsMs = {};
    return this.activeTurnId;
  }

  public markStageStart(stage: VoicePipelineStage): void {
    if (this.activeTurnId === 0) this.beginTurn();
    this.stageStartMs.set(stage, this.nowClock());
  }

  public markStageEnd(stage: VoicePipelineStage): number {
    const now = this.nowClock();
    const start = this.stageStartMs.get(stage);
    if (start === undefined) return 0;
    this.stageStartMs.delete(stage);
    const elapsedMs = Math.max(0, now - start);
    this.stageDurationsMs[stage] = (this.stageDurationsMs[stage] ?? 0) + elapsedMs;
    return elapsedMs;
  }

  public recordStageDurationMs(stage: VoicePipelineStage, durationMs: number): void {
    if (this.activeTurnId === 0) this.beginTurn();
    const safe = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    this.stageDurationsMs[stage] = (this.stageDurationsMs[stage] ?? 0) + safe;
  }

  public finishTurn(executedLocally: boolean = false): VoicePipelineTurnMetrics {
    const now = this.nowClock();
    const totalMs =
      this.turnStartMs > 0
        ? Math.max(0, now - this.turnStartMs)
        : Object.values(this.stageDurationsMs).reduce((acc, v) => acc + (v ?? 0), 0);

    const metrics: VoicePipelineTurnMetrics = {
      turnId: this.activeTurnId,
      stageDurationsMs: { ...this.stageDurationsMs },
      totalEndToEndMs: totalMs,
      executedLocally,
      completedAtMs: Date.now(),
    };
    this.recentTurns.push(metrics);
    while (this.recentTurns.length > this.maxHistory) {
      this.recentTurns.shift();
    }
    this.activeTurnId = 0;
    this.turnStartMs = 0;
    this.stageStartMs.clear();
    this.stageDurationsMs = {};
    return metrics;
  }

  public getLastTurn(): VoicePipelineTurnMetrics | null {
    return this.recentTurns.length > 0 ? this.recentTurns[this.recentTurns.length - 1] : null;
  }

  public getRecentTurns(): readonly VoicePipelineTurnMetrics[] {
    return this.recentTurns;
  }

  public getSummary(): VoiceLatencySummary {
    const averageStageDurationsMs: Partial<Record<VoicePipelineStage, number>> = {};
    const medianStageDurationsMs: Partial<Record<VoicePipelineStage, number>> = {};
    const p95StageDurationsMs: Partial<Record<VoicePipelineStage, number>> = {};

    for (const stage of ALL_VOICE_PIPELINE_STAGES) {
      const vals = this.recentTurns
        .map((t) => t.stageDurationsMs[stage])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (vals.length > 0) {
        averageStageDurationsMs[stage] = vals.reduce((a, b) => a + b, 0) / vals.length;
        medianStageDurationsMs[stage] = computeLatencyPercentile(vals, 50);
        p95StageDurationsMs[stage] = computeLatencyPercentile(vals, 95);
      }
    }

    const endToEndVals = this.recentTurns.map((t) => t.totalEndToEndMs);
    const averageEndToEndMs =
      endToEndVals.length > 0
        ? endToEndVals.reduce((a, b) => a + b, 0) / endToEndVals.length
        : 0;

    const eosToAudioVals = this.recentTurns
      .map((t) => t.stageDurationsMs.eos_to_first_audio ?? t.stageDurationsMs.first_audible_tts)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    return {
      sampleCount: this.recentTurns.length,
      averageEndToEndMs,
      medianEndToEndMs: computeLatencyPercentile(endToEndVals, 50),
      p95EndToEndMs: computeLatencyPercentile(endToEndVals, 95),
      eosToFirstAudioSampleCount: eosToAudioVals.length,
      medianEosToFirstAudioMs: computeLatencyPercentile(eosToAudioVals, 50),
      p95EosToFirstAudioMs: computeLatencyPercentile(eosToAudioVals, 95),
      averageStageDurationsMs,
      medianStageDurationsMs,
      p95StageDurationsMs,
      lastTurn: this.getLastTurn(),
    };
  }
}
