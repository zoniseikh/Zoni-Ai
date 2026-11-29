import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_VOICE_LIFECYCLE_STATES,
  DEFAULT_WAKE_WORD_CONFIG,
  WAKE_RESPONSE_PHRASE_BN,
  decideAppLaunchWakeAction,
  deriveCoreReactorStatus,
  deriveVoiceLifecycleState,
  deriveWakeWordErrorReason,
  deriveWakeWordSectionState,
  evaluateWakeWordCandidate,
  isStopCommandModePhrase,
  stripWakePhraseFromCommand,
  type WakeWordStatusSnapshot,
} from './voiceLifecycle.ts';

test('WakeWordMatcher activates on Johnny / জনি and Hey Johnny / হে জনি primary and secondary aliases', () => {
  const en = evaluateWakeWordCandidate('Johnny', 0.92);
  assert.equal(en.matched, true);
  assert.equal(en.matchedAliasId, 'johnny_en');
  assert.equal(en.remainingCommand, '');

  const enLower = evaluateWakeWordCandidate('johnny', 0.9);
  assert.equal(enLower.matched, true);
  assert.equal(enLower.matchedAliasId, 'johnny_en');

  const enHyphen = evaluateWakeWordCandidate('JOHN-NY', 0.9);
  assert.equal(enHyphen.matched, true);
  assert.equal(enHyphen.matchedAliasId, 'johnny_en');

  const bn = evaluateWakeWordCandidate('জনি', 0.9);
  assert.equal(bn.matched, true);
  assert.equal(bn.matchedAliasId, 'johnny_bn');
  assert.equal(bn.remainingCommand, '');

  const bnLong = evaluateWakeWordCandidate('জনী', 0.9);
  assert.equal(bnLong.matched, true);
  assert.equal(bnLong.matchedAliasId, 'johnny_bn');

  const bnWithCmd = evaluateWakeWordCandidate('জনি, ইউটিউব খোলো', 0.9);
  assert.equal(bnWithCmd.matched, true);
  assert.equal(bnWithCmd.remainingCommand, 'ইউটিউব খোলো');

  const heyEn = evaluateWakeWordCandidate('Hey Johnny, open WhatsApp', 0.9);
  assert.equal(heyEn.matched, true);
  assert.equal(heyEn.matchedAliasId, 'hey_johnny_en');
  assert.equal(heyEn.remainingCommand, 'open whatsapp');

  const heyEnLower = evaluateWakeWordCandidate('hey johnny', 0.9);
  assert.equal(heyEnLower.matched, true);
  assert.equal(heyEnLower.matchedAliasId, 'hey_johnny_en');

  const heyBn = evaluateWakeWordCandidate('হে জনি', 0.9);
  assert.equal(heyBn.matched, true);
  assert.equal(heyBn.matchedAliasId, 'hey_johnny_bn');

  const heyBnCmd = evaluateWakeWordCandidate('হে জনি, টর্চ জ্বালাও', 0.9);
  assert.equal(heyBnCmd.matched, true);
  assert.equal(heyBnCmd.matchedAliasId, 'hey_johnny_bn');
  assert.equal(heyBnCmd.remainingCommand, 'টর্চ জ্বালাও');
});

test('WakeWordMatcher respects individual alias toggles and rejects when all aliases disabled', () => {
  const withoutHeyEn = {
    ...DEFAULT_WAKE_WORD_CONFIG,
    enabledAliases: ['johnny_en', 'johnny_bn', 'hey_johnny_bn'] as const,
  };
  assert.equal(evaluateWakeWordCandidate('Hey Johnny', 0.95, withoutHeyEn).matched, false);
  assert.equal(evaluateWakeWordCandidate('Johnny', 0.95, withoutHeyEn).matched, true);
  assert.equal(evaluateWakeWordCandidate('জনি', 0.95, withoutHeyEn).matched, true);
  assert.equal(evaluateWakeWordCandidate('হে জনি', 0.95, withoutHeyEn).matched, true);

  const allOff = {
    ...DEFAULT_WAKE_WORD_CONFIG,
    enabledAliases: [] as const,
  };
  const offRes = evaluateWakeWordCandidate('Johnny', 0.95, allOff);
  assert.equal(offRes.matched, false);
  assert.equal(offRes.rejectedReason, 'all_aliases_disabled');
});

test('WakeWordMatcher strictly rejects Zoni, unrelated, and similar-sounding speech (false-activation prevention)', () => {
  const unrelatedAndConfusable = [
    'Hello how are you today',
    'Open YouTube please',
    'আজকের আবহাওয়া কেমন আছে',
    'মাকে ফোন করো',
    'Please turn on the flashlight',
    'Receive the call',
    'Zoni',
    'zoni',
    'জোনি',
    'জোনী',
    'Hey Zoni',
    'Hey Zoni open YouTube',
    'soni',
    'sooni',
    'zone',
    'tony',
    'sony',
    'pony',
    'sunny',
    'honey',
    'money',
    'funny',
    'bonnie',
    'ronnie',
    'Sony TV price',
  ];
  for (const sample of unrelatedAndConfusable) {
    const res = evaluateWakeWordCandidate(sample, 0.99);
    assert.equal(res.matched, false, `Should reject unrelated/similar speech: ${sample}`);
    assert.ok(
      res.rejectedReason === 'rejected_confusable_word' ||
        res.rejectedReason === 'wake_phrase_not_present',
      `Unexpected rejection reason for "${sample}": ${res.rejectedReason}`
    );
  }
});

test('WakeWordMatcher enforces confidence threshold and duplicate-trigger cooldown', () => {
  const lowConf = evaluateWakeWordCandidate('johny', 0.35, DEFAULT_WAKE_WORD_CONFIG, 0, 10000);
  assert.equal(lowConf.matched, false);
  assert.equal(lowConf.rejectedReason, 'below_confidence_threshold');

  const cooled = evaluateWakeWordCandidate('Johnny', 0.95, DEFAULT_WAKE_WORD_CONFIG, 10000, 11000);
  assert.equal(cooled.matched, false);
  assert.equal(cooled.rejectedReason, 'cooldown_active');

  const afterCooldown = evaluateWakeWordCandidate(
    'Johnny',
    0.95,
    DEFAULT_WAKE_WORD_CONFIG,
    10000,
    13000
  );
  assert.equal(afterCooldown.matched, true);
});

test('WakeWordMatcher strips wake phrase so wake word alone is never treated as a command', () => {
  assert.equal(stripWakePhraseFromCommand('Johnny'), '');
  assert.equal(stripWakePhraseFromCommand('JOHN-NY'), '');
  assert.equal(stripWakePhraseFromCommand('জনি'), '');
  assert.equal(stripWakePhraseFromCommand('Hey Johnny'), '');
  assert.equal(stripWakePhraseFromCommand('হে জনি'), '');
  assert.equal(stripWakePhraseFromCommand('Johnny, open YouTube'), 'open youtube');
  assert.equal(stripWakePhraseFromCommand('Hey Johnny open YouTube'), 'open youtube');
});

test('WakeWordMatcher supports future custom configurable wake phrase', () => {
  const customCfg = { wakePhrase: 'Jarvis', confidenceThreshold: 0.72, cooldownMs: 2500 };
  assert.equal(evaluateWakeWordCandidate('Jarvis', 0.9, customCfg).matched, true);
  assert.equal(evaluateWakeWordCandidate('Johnny', 0.9, customCfg).matched, false);

  const customZoniCfg = { wakePhrase: 'Zoni', confidenceThreshold: 0.72, cooldownMs: 2500 };
  assert.equal(evaluateWakeWordCandidate('Zoni', 0.9, customZoniCfg).matched, true);
  assert.equal(evaluateWakeWordCandidate('Johnny', 0.9, customZoniCfg).matched, false);
});

test('Background Command Mode wake response constant and stop-phrase detection', () => {
  assert.equal(WAKE_RESPONSE_PHRASE_BN, 'হ্যাঁ, বলো।');

  const validStopPhrases = [
    'ধন্যবাদ জনি',
    'ধন্যবাদ জনি।',
    'ধন্যবাদ জোনি',
    'ধন্যবাদ জোনি।',
    'অনেক ধন্যবাদ জোনি',
    'ঠিক আছে ধন্যবাদ জনি',
    'Stop Listening',
    'Stop Listening Johnny',
    'Johnny stop listening',
    'stop listening zoni',
    'Please stop listening',
    'Thank you Johnny',
    'Thank you Zoni',
    'শোনা বন্ধ করো',
    'কমান্ড মোড বন্ধ করো',
    'धन्यवाद ज़ोनी',
  ];
  for (const phrase of validStopPhrases) {
    assert.equal(isStopCommandModePhrase(phrase), true, `Expected stop phrase: ${phrase}`);
  }

  const nonStopCommands = [
    '',
    'Stop the video',
    'Stop music',
    'ভিডিওটি স্টপ করো',
    'টর্চ বন্ধ করো',
    'ইউটিউব খোলো',
    'রহিমকে কল করো',
    'Thank you for sending the message to Rahim',
  ];
  for (const cmd of nonStopCommands) {
    assert.equal(isStopCommandModePhrase(cmd), false, `Should NOT stop command mode: ${cmd}`);
  }
});

test('VoiceLifecycleState contains all 13 required states and never fakes CONNECTED or COMMAND MODE ACTIVE', () => {
  assert.equal(ALL_VOICE_LIFECYCLE_STATES.length, 13);
  const notConnected = deriveVoiceLifecycleState({
    wsStatus: 'disconnected',
    assistantState: 'listening',
    isLiveActive: true,
  });
  assert.equal(notConnected, 'CONNECTING');

  const connectedListening = deriveVoiceLifecycleState({
    wsStatus: 'connected',
    assistantState: 'listening',
    isLiveActive: true,
  });
  assert.equal(connectedListening, 'LISTENING');

  const wakeArmed = deriveVoiceLifecycleState({
    wsStatus: 'disconnected',
    assistantState: 'idle',
    isLiveActive: false,
    wakeWordStatus: {
      wakeWordEnabled: true,
      backgroundServiceRunning: true,
      listening: true,
      backgroundCommandMode: false,
      commandMicrophoneReady: false,
      wakePhrase: 'Johnny',
      voiceState: 'WAKE_WORD_LISTENING',
      micPermissionGranted: true,
      notificationPermissionGranted: true,
      detectorEngine: 'on_device_two_stage_acoustic_gate',
      lastDetectedAtMs: 0,
      lastConfidence: 0,
      lastError: '',
    },
  });
  assert.equal(wakeArmed, 'WAKE_WORD_LISTENING');

  // Honest gating: if commandMicrophoneReady is false, never claim LISTENING / COMMAND MODE ACTIVE
  const bgCommandNotReady = deriveVoiceLifecycleState({
    wsStatus: 'disconnected',
    assistantState: 'idle',
    isLiveActive: false,
    wakeWordStatus: {
      wakeWordEnabled: true,
      backgroundServiceRunning: true,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: false,
      wakePhrase: 'Johnny',
      voiceState: 'CONNECTING',
      micPermissionGranted: true,
      notificationPermissionGranted: true,
      detectorEngine: 'on_device_two_stage_acoustic_gate',
      lastDetectedAtMs: 12345,
      lastConfidence: 0.94,
      lastError: '',
    },
  });
  assert.equal(bgCommandNotReady, 'CONNECTING');

  const bgCommandListening = deriveVoiceLifecycleState({
    wsStatus: 'disconnected',
    assistantState: 'idle',
    isLiveActive: false,
    wakeWordStatus: {
      wakeWordEnabled: true,
      backgroundServiceRunning: true,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: true,
      wakePhrase: 'Johnny',
      voiceState: 'LISTENING',
      micPermissionGranted: true,
      notificationPermissionGranted: true,
      detectorEngine: 'on_device_two_stage_acoustic_gate',
      lastDetectedAtMs: 12345,
      lastConfidence: 0.94,
      lastError: '',
    },
  });
  assert.equal(bgCommandListening, 'LISTENING');

  const bgCommandSpeaking = deriveVoiceLifecycleState({
    wsStatus: 'disconnected',
    assistantState: 'idle',
    isLiveActive: false,
    wakeWordStatus: {
      wakeWordEnabled: true,
      backgroundServiceRunning: true,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: true,
      wakePhrase: 'Johnny',
      voiceState: 'SPEAKING',
      micPermissionGranted: true,
      notificationPermissionGranted: true,
      detectorEngine: 'on_device_two_stage_acoustic_gate',
      lastDetectedAtMs: 12345,
      lastConfidence: 0.94,
      lastError: '',
    },
  });
  assert.equal(bgCommandSpeaking, 'SPEAKING');
});

test('App-launch auto-start policy arms background wake word on open without breaking active sessions or explicit stop', () => {
  assert.equal(
    decideAppLaunchWakeAction({
      hasMicPermission: true,
      isServiceRunning: false,
      isWakeWordListening: false,
      isBackgroundCommandActive: false,
      isForegroundLiveVoiceActive: false,
      isFreshAppLaunch: true,
      userExplicitlyStoppedInSession: false,
    }),
    'START_WAKE_WORD'
  );

  // Re-opening the app fresh automatically turns the background system back ON even if previously stopped
  assert.equal(
    decideAppLaunchWakeAction({
      hasMicPermission: true,
      isServiceRunning: false,
      isWakeWordListening: false,
      isBackgroundCommandActive: false,
      isForegroundLiveVoiceActive: false,
      isFreshAppLaunch: true,
      userExplicitlyStoppedInSession: true,
    }),
    'START_WAKE_WORD'
  );

  // Passive resume in the same session respects explicit user Stop
  assert.equal(
    decideAppLaunchWakeAction({
      hasMicPermission: true,
      isServiceRunning: false,
      isWakeWordListening: false,
      isBackgroundCommandActive: false,
      isForegroundLiveVoiceActive: false,
      isFreshAppLaunch: false,
      userExplicitlyStoppedInSession: true,
    }),
    'RESPECT_USER_STOP'
  );

  // Missing mic permission requests permission cleanly on open
  assert.equal(
    decideAppLaunchWakeAction({
      hasMicPermission: false,
      isServiceRunning: false,
      isWakeWordListening: false,
      isBackgroundCommandActive: false,
      isForegroundLiveVoiceActive: false,
      isFreshAppLaunch: true,
      userExplicitlyStoppedInSession: false,
    }),
    'REQUEST_MIC_PERMISSION'
  );

  // Never restarts an already-running wake detector or active command/voice session
  assert.equal(
    decideAppLaunchWakeAction({
      hasMicPermission: true,
      isServiceRunning: true,
      isWakeWordListening: true,
      isBackgroundCommandActive: false,
      isForegroundLiveVoiceActive: false,
      isFreshAppLaunch: true,
      userExplicitlyStoppedInSession: false,
    }),
    'KEEP_CURRENT_SESSION'
  );
  assert.equal(
    decideAppLaunchWakeAction({
      hasMicPermission: true,
      isServiceRunning: true,
      isWakeWordListening: false,
      isBackgroundCommandActive: true,
      isForegroundLiveVoiceActive: false,
      isFreshAppLaunch: true,
      userExplicitlyStoppedInSession: false,
    }),
    'KEEP_CURRENT_SESSION'
  );
});

test('Foreground Gemini WS errors never poison active on-device Wake Word state into ERROR', () => {
  const activeWakeSnapshot = {
    wakeWordEnabled: true,
    backgroundServiceRunning: true,
    listening: true,
    backgroundCommandMode: false,
    wakePhrase: 'Zoni',
    voiceState: 'WAKE_WORD_LISTENING' as const,
    micPermissionGranted: true,
    notificationPermissionGranted: true,
    detectorEngine: 'on_device_two_stage_acoustic_gate',
    lastDetectedAtMs: 0,
    lastConfidence: 0,
    lastError: '',
  };

  assert.equal(
    deriveVoiceLifecycleState({
      wsStatus: 'error',
      assistantState: 'idle',
      isLiveActive: false,
      wakeWordStatus: activeWakeSnapshot,
    }),
    'WAKE_WORD_LISTENING'
  );

  assert.equal(
    deriveWakeWordSectionState({
      wakeWordStatus: activeWakeSnapshot,
      isLiveActive: false,
      bridgeConnected: true,
    }),
    'WAKE_WORD_LISTENING'
  );

  // Browser mode (no Android bridge) never shows false ERROR
  assert.equal(
    deriveWakeWordSectionState({
      wakeWordStatus: null,
      isLiveActive: false,
      bridgeConnected: false,
    }),
    'APK ONLY'
  );

  // Transient mic recovery shows RECONNECTING with clear explanation (not ERROR)
  const recoveringSnapshot = {
    ...activeWakeSnapshot,
    listening: false,
    voiceState: 'RECONNECTING' as const,
    lastError: 'Microphone hardware is busy; retrying automatically.',
  };
  assert.equal(
    deriveWakeWordSectionState({
      wakeWordStatus: recoveringSnapshot,
      isLiveActive: false,
      bridgeConnected: true,
    }),
    'RECONNECTING'
  );

  // Genuine wake-word error always produces a non-empty actionable explanation
  const errorSnapshot = {
    ...activeWakeSnapshot,
    listening: false,
    micPermissionGranted: false,
    voiceState: 'ERROR' as const,
    lastError: '',
  };
  const errState = deriveWakeWordSectionState({
    wakeWordStatus: errorSnapshot,
    isLiveActive: false,
    bridgeConnected: true,
  });
  assert.equal(errState, 'ERROR');
  const reason = deriveWakeWordErrorReason({
    wakeWordStatus: errorSnapshot,
    sectionState: errState,
    bridgeConnected: true,
  });
  assert.ok(reason.includes('RECORD_AUDIO'));
});

test('deriveCoreReactorStatus keeps web preview honest and synchronizes Android native wake/background states', () => {
  const baseNativeSnapshot: WakeWordStatusSnapshot = {
    wakeWordEnabled: true,
    backgroundServiceRunning: true,
    listening: true,
    wakePhrase: 'Johnny',
    enabledAliases: ['johnny_en', 'johnny_bn', 'hey_johnny_en', 'hey_johnny_bn'],
    activeDetectorPhrase: 'Johnny',
    activeDetectorAliases: ['johnny_en', 'johnny_bn', 'hey_johnny_en', 'hey_johnny_bn'],
    voiceState: 'WAKE_WORD_LISTENING' as const,
    diagnosticStage: 'ACOUSTIC_LISTENING',
    commandMicrophoneReady: false,
    geminiConnected: false,
    micPermissionGranted: true,
    notificationPermissionGranted: true,
    detectorEngine: 'on_device_two_stage_acoustic_gate',
    recognitionMode: 'on_device_offline',
    lastDetectedAtMs: 0,
    lastConfidence: 0,
    lastError: '',
    backgroundCommandMode: false,
  };

  // 1. Web preview without native bridge honestly shows standby
  const previewStandby = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: null,
  });
  assert.equal(previewStandby.text, 'ZONI CORE STANDBY: TAP TO TALK');
  assert.equal(previewStandby.tone, 'idle');

  // 2. Native Android wake-word listening syncs immediately
  const wakeListening = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: baseNativeSnapshot,
  });
  assert.equal(wakeListening.text, 'WAKE LISTENING ("JOHNNY") • TAP TO TALK');
  assert.equal(wakeListening.tone, 'wake_listening');

  // 3. Bengali greeting stage
  const greeting = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      voiceState: 'SPEAKING',
      diagnosticStage: 'GREETING_STARTED',
    },
  });
  assert.equal(greeting.text, 'WAKE GREETING: "হ্যাঁ, বলো।"');
  assert.equal(greeting.tone, 'speaking');

  // 4. Honest gating: connecting Gemini Live with commandMicrophoneReady=false NEVER claims BACKGROUND COMMAND: LISTENING
  const connecting = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: false,
      voiceState: 'CONNECTING',
      diagnosticStage: 'GEMINI_CONNECTING',
    },
  });
  assert.equal(connecting.text, 'CONNECTING GEMINI LIVE (BACKGROUND)...');
  assert.equal(connecting.tone, 'connecting');

  // 5. Active background command listening when commandMicrophoneReady=true
  const bgListening = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: true,
      geminiConnected: true,
      voiceState: 'LISTENING',
      diagnosticStage: 'COMMAND_MIC_STARTED',
    },
  });
  assert.equal(bgListening.text, 'BACKGROUND COMMAND: LISTENING');
  assert.equal(bgListening.tone, 'listening');

  // 6. Active background command speaking
  const bgSpeaking = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: true,
      voiceState: 'SPEAKING',
    },
  });
  assert.equal(bgSpeaking.text, 'BACKGROUND COMMAND: SPEAKING');
  assert.equal(bgSpeaking.tone, 'speaking');

  // 7. Reconnecting wake mic & error states
  const recovering = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      voiceState: 'RECONNECTING',
    },
  });
  assert.equal(recovering.text, 'WAKE MICROPHONE RECOVERING...');
  assert.equal(recovering.tone, 'reconnecting');

  const errorState = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      backgroundServiceRunning: false,
      listening: false,
      voiceState: 'ERROR',
      lastError: 'RECORD_AUDIO missing',
    },
  });
  assert.equal(errorState.text, 'WAKE SERVICE ERROR — CHECK SETTINGS');
  assert.equal(errorState.tone, 'error');

  // 8. Active foreground session takes visual priority over background standby
  const foregroundListening = deriveCoreReactorStatus({
    assistantState: 'listening',
    isLiveActive: true,
    activeName: 'JAAN',
    wakeWordStatus: baseNativeSnapshot,
  });
  assert.equal(foregroundListening.text, 'LISTENING TO JAAN...');
  assert.equal(foregroundListening.tone, 'listening');
});


