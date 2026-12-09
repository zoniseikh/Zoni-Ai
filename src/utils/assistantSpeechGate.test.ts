import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AssistantSpeechGate,
  AudioStreamEndGuard,
  clampEchoSettleMs,
  clampSilenceDurationMs,
  estimatePcm16Base64DurationMs,
  getSilenceDurationForResponseSpeed,
  normalizeResponseSpeedPreset,
} from './assistantSpeechGate';
import { NearFieldSpeechGate } from './audio';
import { StreamingTtsQueue } from './streamingTts';
import { VoiceLatencyTracker, computeLatencyPercentile } from './voiceLatency';
import { buildServerLiveWsUrl } from './apiConfig';

function makeSpeechFrame(len: number, amp: number): Float32Array {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Math.sin((2 * Math.PI * 440 * i) / 16000) * amp;
  }
  return out;
}

test('AssistantSpeechGate full half-duplex lifecycle: IDLE -> SPEAKING -> DRAINING -> SETTLING -> IDLE', () => {
  let now = 10_000;
  const transitions: string[] = [];
  let pausedCount = 0;
  let reopenedCount = 0;

  const gate = new AssistantSpeechGate(
    { halfDuplexEnabled: true, settleDurationMs: 250, responseSpeed: 'balanced' },
    {
      onStateChange: (prev, next) => transitions.push(`${prev}->${next}`),
      onMicPausedForSpeech: () => {
        pausedCount += 1;
      },
      onMicReopened: () => {
        reopenedCount += 1;
      },
    },
    () => now
  );

  // Initially IDLE: mic frames allowed, no-speech timer running
  assert.equal(gate.getState(), 'IDLE');
  assert.equal(gate.isNoSpeechTimerPaused(), false);
  assert.equal(gate.evaluateMicFrame(), true);
  assert.equal(gate.getDiagnostics().sentFrames, 1);
  assert.equal(gate.getDiagnostics().droppedFrames, 0);

  // First assistant audio chunk arrives -> SPEAKING
  gate.onAssistantAudioChunk(400, 'gemini_live');
  assert.equal(gate.getState(), 'SPEAKING');
  assert.equal(pausedCount, 1);
  assert.equal(gate.isNoSpeechTimerPaused(), true);

  // While SPEAKING: ZERO mic frames allowed
  for (let i = 0; i < 5; i++) {
    now += 30;
    assert.equal(gate.evaluateMicFrame(), false);
  }
  assert.equal(gate.getDiagnostics().sentFrames, 1);
  assert.equal(gate.getDiagnostics().droppedFramesWhileSpeaking, 5);

  // Server turnComplete arrives BEFORE audio finishes playing -> moves to DRAINING (NOT IDLE!)
  gate.onServerTurnComplete();
  assert.equal(gate.getState(), 'DRAINING');
  assert.equal(gate.evaluateMicFrame(), false);
  assert.equal(gate.isNoSpeechTimerPaused(), true);

  // Real playback finishes -> moves to SETTLING for 250ms
  now += 200;
  gate.onPlaybackDrained();
  assert.equal(gate.getState(), 'SETTLING');
  assert.equal(gate.evaluateMicFrame(), false);

  // Still inside settle window at +249ms -> mic still closed
  now += 249;
  assert.equal(gate.evaluateMicFrame(), false);
  assert.equal(gate.getState(), 'SETTLING');

  // At +250ms settle expires -> IDLE and mic reopens
  now += 1;
  assert.equal(gate.evaluateMicFrame(), true);
  assert.equal(gate.getState(), 'IDLE');
  assert.equal(reopenedCount, 1);
  assert.equal(gate.isNoSpeechTimerPaused(), false);

  // Post-reopen 300ms echo guard is active right after reopening, then clears
  assert.equal(gate.isInPostReopenEchoGuard(), true);
  now += 300;
  assert.equal(gate.isInPostReopenEchoGuard(), false);

  assert.deepEqual(transitions, [
    'IDLE->SPEAKING',
    'SPEAKING->DRAINING',
    'DRAINING->SETTLING',
    'SETTLING->IDLE',
  ]);
});

test('AssistantSpeechGate watchdog recovers if turnComplete never arrives or playback stalls', () => {
  let now = 50_000;
  let watchdogTriggered = 0;

  const gate = new AssistantSpeechGate(
    { halfDuplexEnabled: true, watchdogPaddingMs: 2000 },
    {
      onWatchdogTriggered: () => {
        watchdogTriggered += 1;
      },
    },
    () => now
  );

  // Receive 1200ms of audio, then server hangs without sending turnComplete
  gate.onAssistantAudioChunk(1200, 'gemini_live');
  assert.equal(gate.getState(), 'SPEAKING');

  // At +3199ms (just before 1200 + 2000 = 3200ms) still SPEAKING
  now += 3199;
  assert.equal(gate.evaluateMicFrame(), false);
  assert.equal(gate.getState(), 'SPEAKING');

  // At +3200ms watchdog triggers and reopens mic immediately
  now += 1;
  assert.equal(gate.evaluateMicFrame(), true);
  assert.equal(gate.getState(), 'IDLE');
  assert.equal(watchdogTriggered, 1);
  assert.equal(gate.getDiagnostics().watchdogRecoveries, 1);
});

test('AssistantSpeechGate reopens immediately on disconnect and physical interrupt', () => {
  let now = 1000;
  const gate = new AssistantSpeechGate({}, {}, () => now);

  gate.onAssistantOutputStarted('gemini_live', 500);
  assert.equal(gate.getState(), 'SPEAKING');
  assert.equal(gate.evaluateMicFrame(), false);

  gate.onSocketDisconnected();
  assert.equal(gate.getState(), 'IDLE');
  assert.equal(gate.evaluateMicFrame(), true);

  // Physical STOP button interrupt during DRAINING
  gate.onAssistantAudioChunk(800, 'gemini_live');
  gate.onServerTurnComplete();
  assert.equal(gate.getState(), 'DRAINING');
  gate.onPhysicalInterrupt('hud_stop_button');
  assert.equal(gate.getState(), 'IDLE');
  assert.equal(gate.evaluateMicFrame(), true);
  assert.equal(gate.getDiagnostics().physicalInterrupts, 1);
});

test('Half-duplex disables voice barge-in; turning half-duplex OFF re-enables barge-in', () => {
  const gate = new AssistantSpeechGate({ halfDuplexEnabled: true });
  assert.equal(gate.canAcceptVoiceBargeIn(), false);

  // Verify NearFieldSpeechGate with allowBargeIn=false never emits shouldInterruptAssistant
  const nearField = new NearFieldSpeechGate({ allowBargeIn: false, echoTailHoldoverMs: 250 });
  const loudSpeech = makeSpeechFrame(480, 0.45);
  for (let i = 0; i < 10; i++) {
    const decision = nearField.processFrame(loudSpeech, 30, true);
    assert.equal(decision.shouldInterruptAssistant, false);
    assert.equal(decision.shouldTransmitCurrentFrame, false);
  }

  gate.updateConfig({ halfDuplexEnabled: false });
  assert.equal(gate.canAcceptVoiceBargeIn(), true);
  // With half-duplex OFF, mic frames are not dropped during SPEAKING
  gate.onAssistantAudioChunk(500, 'gemini_live');
  assert.equal(gate.evaluateMicFrame(), true);
});

test('Local speech, chimes, transient AudioFocus loss, and StreamingTtsQueue respect AssistantSpeechGate', async () => {
  let now = 20_000;
  const gate = new AssistantSpeechGate({ settleDurationMs: 200 }, {}, () => now);

  // Nested local speech + chime keeps gate closed until all finish + settle
  gate.onLocalSpeechStarted('greeting', 600);
  gate.onLocalSpeechStarted('chime', 120);
  assert.equal(gate.getState(), 'SPEAKING');
  assert.equal(gate.evaluateMicFrame(), false);

  gate.onLocalSpeechFinished('chime_done');
  assert.equal(gate.getState(), 'SPEAKING'); // still held by greeting
  gate.onLocalSpeechFinished('greeting_done');
  assert.equal(gate.getState(), 'SETTLING');
  assert.equal(gate.evaluateMicFrame(), false);

  now += 200;
  assert.equal(gate.evaluateMicFrame(), true);
  assert.equal(gate.getState(), 'IDLE');

  // Transient AudioFocus loss clears gate cleanly without deadlocking
  gate.onAssistantAudioChunk(1000, 'gemini_live');
  assert.equal(gate.getState(), 'SPEAKING');
  gate.onAudioFocusLostTransient();
  assert.equal(gate.getState(), 'IDLE');
  assert.equal(gate.getDiagnostics().audioFocusTransientPaused, true);
  gate.onAudioFocusRegained();
  assert.equal(gate.getDiagnostics().audioFocusTransientPaused, false);

  // StreamingTtsQueue acquires gate while speaking and settles after completion
  let seenSpeakingInGate = false;
  const ttsQueue = new StreamingTtsQueue({
    synthesizeSegment: async () => 'AAAA',
    playAudioBase64: async () => {
      if (gate.getState() === 'SPEAKING') {
        seenSpeakingInGate = true;
      }
      assert.equal(gate.evaluateMicFrame(), false);
    },
    stopAudioPlayback: () => {},
    speechGate: gate,
  });
  ttsQueue.beginTurn();
  ttsQueue.enqueue('Hello Boss.');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(seenSpeakingInGate, true);
  assert.equal(gate.getState(), 'SETTLING');
  now += 200;
  assert.equal(gate.evaluateMicFrame(), true);
});

test('AudioStreamEndGuard enforces single-fire audioStreamEnd strictly after speech frames', () => {
  const guard = new AudioStreamEndGuard();

  // Cannot send audioStreamEnd before any speech frame was sent
  assert.equal(guard.tryConsumeAudioStreamEnd(), false);

  // After sending speech frames, audioStreamEnd fires exactly once
  guard.onSpeechFrameSent();
  guard.onSpeechFrameSent();
  assert.equal(guard.hasPendingSpeechAudio(), true);
  assert.equal(guard.tryConsumeAudioStreamEnd(), true);
  assert.equal(guard.hasPendingSpeechAudio(), false);

  // Duplicate call in the same turn is blocked
  assert.equal(guard.tryConsumeAudioStreamEnd(), false);

  // Next turn resets cleanly once new speech frames arrive
  guard.onSpeechFrameSent();
  guard.resetTurn();
  assert.equal(guard.tryConsumeAudioStreamEnd(), false);
});

test('Response speed presets, clamping bounds, PCM duration estimator, and WS URL silenceMs encoding', () => {
  assert.equal(getSilenceDurationForResponseSpeed('fast'), 200);
  assert.equal(getSilenceDurationForResponseSpeed('balanced'), 300);
  assert.equal(getSilenceDurationForResponseSpeed('careful'), 500);
  assert.equal(normalizeResponseSpeedPreset('UNKNOWN'), 'balanced');

  // Never allow silenceDurationMs below 200ms
  assert.equal(clampSilenceDurationMs(50), 200);
  assert.equal(clampSilenceDurationMs(200), 200);
  assert.equal(clampSilenceDurationMs(500), 500);

  // Echo settle time stays within 150-400ms
  assert.equal(clampEchoSettleMs(50), 150);
  assert.equal(clampEchoSettleMs(250), 250);
  assert.equal(clampEchoSettleMs(900), 400);

  // 48000 bytes @ 24kHz PCM16 mono = 1000ms -> ~64000 base64 chars
  const oneSecB64 = 'A'.repeat(64000);
  const estMs = estimatePcm16Base64DurationMs(oneSecB64, 24000);
  assert.ok(estMs >= 990 && estMs <= 1010);

  // Server Live WS URL includes clamped silenceMs
  const url = buildServerLiveWsUrl({ mode: 'romantic', silenceMs: 120 });
  assert.ok(url.includes('silenceMs=200'));
  const urlCareful = buildServerLiveWsUrl({ mode: 'romantic', silenceMs: 500 });
  assert.ok(urlCareful.includes('silenceMs=500'));
});

test('VoiceLatencyTracker computes real median (p50) and p95 percentiles for eos_to_first_audio', () => {
  assert.equal(computeLatencyPercentile([], 50), 0);
  assert.equal(computeLatencyPercentile([400], 95), 400);
  assert.equal(computeLatencyPercentile([300, 500, 700, 900, 1500], 50), 700);
  assert.equal(computeLatencyPercentile([300, 500, 700, 900, 1500], 95), 1380);

  let clock = 1000;
  const tracker = new VoiceLatencyTracker(20, () => clock);

  const samples = [420, 610, 530, 880, 1450];
  for (const eosMs of samples) {
    tracker.beginTurn();
    tracker.recordStageDurationMs('speech_endpoint_detection', 300);
    tracker.markStageStart('eos_to_first_audio');
    tracker.markStageStart('network_to_first_byte');
    clock += eosMs - 20;
    tracker.markStageEnd('network_to_first_byte');
    tracker.markStageStart('playback_start');
    clock += 20;
    tracker.markStageEnd('playback_start');
    tracker.markStageEnd('eos_to_first_audio');
    tracker.finishTurn(false);
  }

  const summary = tracker.getSummary();
  assert.equal(summary.sampleCount, 5);
  assert.equal(summary.eosToFirstAudioSampleCount, 5);
  assert.equal(summary.medianEosToFirstAudioMs, 610);
  assert.ok(summary.p95EosToFirstAudioMs > 1300 && summary.p95EosToFirstAudioMs <= 1450);
  assert.equal(summary.medianStageDurationsMs.speech_endpoint_detection, 300);
  assert.equal(summary.medianStageDurationsMs.playback_start, 20);
});
