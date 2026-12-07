import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_VOICE_LIFECYCLE_STATES,
  DEFAULT_WAKE_WORD_CONFIG,
  STOP_ACK_PHRASE_BN,
  decideAppLaunchWakeAction,
  deriveCoreReactorStatus,
  deriveHandsFreeStatusLabel,
  deriveVoiceLifecycleState,
  deriveWakeDiagnosticsPanel,
  deriveWakeWordErrorReason,
  deriveWakeWordSectionState,
  evaluateWakeWordCandidate,
  isStopCommandModePhrase,
  shouldAcceptWakeTrigger,
  stripWakePhraseFromCommand,
  type WakeWordStatusSnapshot,
} from './voiceLifecycle.ts';

test('WakeWordMatcher activates on configured English or Bengali wake phrase and strips command remainder', () => {
  const en = evaluateWakeWordCandidate('Johnny', 0.92);
  assert.equal(en.matched, true);
  assert.equal(en.remainingCommand, '');

  const enLower = evaluateWakeWordCandidate('johnny', 0.9);
  assert.equal(enLower.matched, true);

  const enHyphen = evaluateWakeWordCandidate('JOHN-NY', 0.9);
  assert.equal(enHyphen.matched, true);

  const heyEn = evaluateWakeWordCandidate('Hey Johnny, open WhatsApp', 0.9);
  assert.equal(heyEn.matched, true);
  assert.equal(heyEn.remainingCommand, 'open whatsapp');

  const heyEnLower = evaluateWakeWordCandidate('hey johnny', 0.9);
  assert.equal(heyEnLower.matched, true);

  const bnCfg = { ...DEFAULT_WAKE_WORD_CONFIG, wakePhrase: 'জনি' };
  const bn = evaluateWakeWordCandidate('জনি', 0.9, bnCfg);
  assert.equal(bn.matched, true);
  assert.equal(bn.remainingCommand, '');

  const bnWithCmd = evaluateWakeWordCandidate('জনি, ইউটিউব খোলো', 0.9, bnCfg);
  assert.equal(bnWithCmd.matched, true);
  assert.equal(bnWithCmd.remainingCommand, 'ইউটিউব খোলো');

  const heyBn = evaluateWakeWordCandidate('হে জনি', 0.9, bnCfg);
  assert.equal(heyBn.matched, true);

  const heyBnCmd = evaluateWakeWordCandidate('হে জনি, টর্চ জ্বালাও', 0.9, bnCfg);
  assert.equal(heyBnCmd.matched, true);
  assert.equal(heyBnCmd.remainingCommand, 'টর্চ জ্বালাও');
});

test('WakeWordMatcher accepts all required Johnny, Zoni, and phonetic wake word variations independently', () => {
  const acceptedPhrases = [
    'Hey Johnny',
    'Johnny',
    'hey johnny',
    'Hey Zoni',
    'Zoni',
    'hey zoni',
    'Hey Joni',
    'Joni',
    'Hey Johny',
    'Johny',
    'Hey Zony',
    'Zony',
    'জনি',
    'হে জনি',
    'হেই জনি',
    'জোনি',
    'জোনী',
    'হে জোনি',
    'হেই জোনি',
  ];
  for (const phrase of acceptedPhrases) {
    const res = evaluateWakeWordCandidate(phrase, 0.92);
    assert.equal(res.matched, true, `Expected wake word "${phrase}" to match (rejected: ${res.rejectedReason})`);
    assert.equal(res.remainingCommand, '');
  }

  const inlineCmd = evaluateWakeWordCandidate('Hey Johnny, what time is it?', 0.94);
  assert.equal(inlineCmd.matched, true);
  assert.equal(inlineCmd.remainingCommand, 'what time is it');

  const inlineZoniCmd = evaluateWakeWordCandidate('Hey Zoni open YouTube', 0.94);
  assert.equal(inlineZoniCmd.matched, true);
  assert.equal(inlineZoniCmd.remainingCommand, 'open youtube');
});

test('WakeWordMatcher strictly rejects unrelated and confusable speech (false-activation prevention)', () => {
  const unrelatedAndConfusable = [
    'Hello how are you today',
    'Open YouTube please',
    'আজকের আবহাওয়া কেমন আছে',
    'মাকে ফোন করো',
    'Please turn on the flashlight',
    'Receive the call',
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
    'journey',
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
  assert.equal(stripWakePhraseFromCommand('Hey Johnny'), '');
  assert.equal(stripWakePhraseFromCommand('Hey Zoni'), '');
  assert.equal(stripWakePhraseFromCommand('Johnny, open YouTube'), 'open youtube');
  assert.equal(stripWakePhraseFromCommand('Hey Johnny open YouTube'), 'open youtube');
  assert.equal(stripWakePhraseFromCommand('জনি', 'জনি'), '');
  assert.equal(stripWakePhraseFromCommand('হে জনি', 'জনি'), '');
});

test('WakeWordMatcher supports future custom configurable wake phrase', () => {
  const customCfg = { wakePhrase: 'Jarvis', confidenceThreshold: 0.72, cooldownMs: 2500 };
  assert.equal(evaluateWakeWordCandidate('Jarvis', 0.9, customCfg).matched, true);
  assert.equal(evaluateWakeWordCandidate('Johnny', 0.9, customCfg).matched, false);
  assert.equal(evaluateWakeWordCandidate('Zoni', 0.9, customCfg).matched, false);

  const customZoniCfg = { wakePhrase: 'Zoni', confidenceThreshold: 0.72, cooldownMs: 2500 };
  assert.equal(evaluateWakeWordCandidate('Zoni', 0.9, customZoniCfg).matched, true);
  assert.equal(evaluateWakeWordCandidate('Hey Johnny', 0.9, customZoniCfg).matched, true);
});

test('Background Command Mode stop ack constant and stop-phrase detection', () => {
  assert.equal(STOP_ACK_PHRASE_BN, 'ঠিক আছে।');

  const validStopPhrases = [
    'ধন্যবাদ জনি',
    'ধন্যবাদ জনি।',
    'ধন্যবাদ জোনি',
    'ধন্যবাদ জোনি।',
    'অনেক ধন্যবাদ জোনি',
    'ঠিক আছে ধন্যবাদ জনি',
    'ঘুমাও জনি',
    'ঘুমাও জোনি',
    'ঘুমাও জনী',
    'জনি ঘুমাও',
    'sleep johnny',
    'go to sleep johnny',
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

test('VoiceLifecycleState contains all 14 required states (including GREETING) and never fakes CONNECTED or COMMAND MODE ACTIVE', () => {
  assert.equal(ALL_VOICE_LIFECYCLE_STATES.length, 14);
  assert.ok(ALL_VOICE_LIFECYCLE_STATES.includes('GREETING'));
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
    activeDetectorPhrase: 'Johnny',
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

  // 2. Native Android Status 1: Wake Word Listening (strictly gated on micPermissionGranted)
  const wakeListening = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: baseNativeSnapshot,
  });
  assert.equal(wakeListening.text, 'Wake Word Listening');
  assert.equal(wakeListening.tone, 'wake_listening');

  const wakeWithoutMicPerm = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      micPermissionGranted: false,
      voiceState: 'ERROR',
      lastError: 'RECORD_AUDIO missing',
    },
  });
  assert.notEqual(wakeWithoutMicPerm.text, 'Wake Word Listening');
  assert.equal(wakeWithoutMicPerm.tone, 'error');

  // 3. Native Android Status 2: Wake Word Detected
  const detected = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      voiceState: 'WAKE_WORD_DETECTED',
      diagnosticStage: 'WAKE_WORD_MATCHED',
    },
  });
  assert.equal(detected.text, 'Wake Word Detected');
  assert.equal(detected.tone, 'connecting');

  // 4. Native Android Status 3: Assistant Responding
  const responding = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      voiceState: 'SPEAKING',
      diagnosticStage: 'GEMINI_CONNECTED',
    },
  });
  assert.equal(responding.text, 'Assistant Responding');
  assert.equal(responding.tone, 'speaking');

  // 5. Honest gating: connecting Gemini Live with commandMicrophoneReady=false NEVER claims Command Listening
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
  assert.equal(connecting.text, 'Connecting Gemini Live...');
  assert.equal(connecting.tone, 'connecting');

  // 6. Native Android Status 4: Command Listening (only when commandMicrophoneReady=true && micPermGranted)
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
  assert.equal(bgListening.text, 'Command Listening');
  assert.equal(bgListening.tone, 'listening');

  // 7. Native Android Status 5: Processing Command
  const bgProcessing = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: true,
      voiceState: 'PROCESSING',
      diagnosticStage: 'COMMAND_RECEIVED',
    },
  });
  assert.equal(bgProcessing.text, 'Processing Command');
  assert.equal(bgProcessing.tone, 'thinking');

  // 8. Native Android Status 6: Executing Action
  const executingAction = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: true,
      voiceState: 'PROCESSING',
      diagnosticStage: 'EXECUTING_ACTION',
    },
  });
  assert.equal(executingAction.text, 'Executing Action');
  assert.equal(executingAction.tone, 'thinking');

  // 9. Native Android Status 7: Action Completed (only when not FAILED)
  const actionCompleted = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: true,
      voiceState: 'LISTENING',
      diagnosticStage: 'ACTION_COMPLETED',
      commandExecutionStatus: 'SUCCESS',
    },
  });
  assert.equal(actionCompleted.text, 'Action Completed');
  assert.equal(actionCompleted.tone, 'wake_listening');

  const actionFailedNotCompleted = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: false,
      voiceState: 'ERROR',
      diagnosticStage: 'ACTION_COMPLETED',
      commandExecutionStatus: 'FAILED',
      lastError: 'Permission denied',
    },
  });
  assert.notEqual(actionFailedNotCompleted.text, 'Action Completed');
  assert.equal(actionFailedNotCompleted.tone, 'error');

  // 10. Active background command speaking -> Assistant Responding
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
  assert.equal(bgSpeaking.text, 'Assistant Responding');
  assert.equal(bgSpeaking.tone, 'speaking');

  // 11. Native Android Status 8: Returning to Wake Listening
  const returningToWake = deriveCoreReactorStatus({
    assistantState: 'idle',
    isLiveActive: false,
    activeName: 'BOSS',
    wakeWordStatus: {
      ...baseNativeSnapshot,
      listening: false,
      backgroundCommandMode: false,
      commandMicrophoneReady: false,
      voiceState: 'SPEAKING',
      diagnosticStage: 'RETURN_TO_WAKE_LISTENING',
    },
  });
  assert.equal(returningToWake.text, 'Returning to Wake Listening');
  assert.equal(returningToWake.tone, 'reconnecting');

  // 12. Reconnecting wake mic & error states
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
  assert.equal(recovering.text, 'Wake Microphone Recovering...');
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
  assert.equal(errorState.text, 'Wake Service Error — Check Settings');
  assert.equal(errorState.tone, 'error');

  // 13. Active foreground session takes visual priority over background standby
  const foregroundListening = deriveCoreReactorStatus({
    assistantState: 'listening',
    isLiveActive: true,
    activeName: 'JAAN',
    wakeWordStatus: baseNativeSnapshot,
  });
  assert.equal(foregroundListening.text, 'LISTENING TO JAAN...');
  assert.equal(foregroundListening.tone, 'listening');
});

test('WakeWordMatcher supports repeated "Johnny, Johnny" and "জনি জনি" cleanly without leaking remainder', () => {
  const enRepeat = evaluateWakeWordCandidate('Johnny, Johnny', 0.92);
  assert.equal(enRepeat.matched, true);
  assert.equal(enRepeat.remainingCommand, '');

  const enRepeatWithCmd = evaluateWakeWordCandidate('Johnny Johnny open YouTube', 0.92);
  assert.equal(enRepeatWithCmd.matched, true);
  assert.equal(enRepeatWithCmd.remainingCommand, 'open youtube');

  const bnCfg = { ...DEFAULT_WAKE_WORD_CONFIG, wakePhrase: 'জনি' };
  const bnRepeat = evaluateWakeWordCandidate('জনি জনি', 0.92, bnCfg);
  assert.equal(bnRepeat.matched, true);
  assert.equal(bnRepeat.remainingCommand, '');

  const bnRepeatWithCmd = evaluateWakeWordCandidate('জনি জনি ইউটিউব খোলো', 0.92, bnCfg);
  assert.equal(bnRepeatWithCmd.matched, true);
  assert.equal(bnRepeatWithCmd.remainingCommand, 'ইউটিউব খোলো');

  assert.equal(stripWakePhraseFromCommand('Johnny, Johnny check weather'), 'check weather');
  assert.equal(stripWakePhraseFromCommand('জনি জনি আজকের আবহাওয়া বলো', 'জনি'), 'আজকের আবহাওয়া বলো');
});

test('deriveWakeDiagnosticsPanel renders all 10 honest stages and never fabricates READY/ACTIVE when mic is inactive', () => {
  // 1. Web preview without native bridge: all 10 rows present, none falsely READY or ACTIVE
  const webRows = deriveWakeDiagnosticsPanel(null, false);
  assert.equal(webRows.length, 10);
  assert.equal(webRows.find((r) => r.id === 'foreground_service')?.value, 'STOPPED (APK ONLY)');
  assert.equal(webRows.find((r) => r.id === 'wake_microphone')?.value, 'STOPPED');
  assert.equal(webRows.find((r) => r.id === 'acoustic_detection')?.value, 'STOPPED');
  assert.equal(webRows.find((r) => r.id === 'command_microphone')?.value, 'STANDBY');
  for (const row of webRows) {
    assert.notEqual(row.value, 'ACTIVE');
    assert.notEqual(row.value, 'READY');
  }

  // 2. Missing mic permission NEVER shows READY/ACTIVE even if stale status claims otherwise
  const noPermRows = deriveWakeDiagnosticsPanel(
    {
      wakeWordEnabled: true,
      backgroundServiceRunning: true,
      listening: false,
      wakePhrase: 'Johnny',
      voiceState: 'ERROR',
      micPermissionGranted: false,
      notificationPermissionGranted: true,
      detectorEngine: 'on_device_two_stage_acoustic_gate',
      lastDetectedAtMs: 0,
      lastConfidence: 0,
      lastError: 'RECORD_AUDIO missing',
      wakeMicrophoneStatus: 'READY',
      acousticDetectionStatus: 'ACTIVE',
    },
    true
  );
  assert.equal(noPermRows.find((r) => r.id === 'wake_microphone')?.value, 'ERROR');
  assert.equal(noPermRows.find((r) => r.id === 'acoustic_detection')?.value, 'BLOCKED');

  // 3. Full active wake -> Gemini connected -> Command Mic ready -> Command success
  const activeCmdRows = deriveWakeDiagnosticsPanel(
    {
      wakeWordEnabled: true,
      backgroundServiceRunning: true,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: true,
      geminiConnected: true,
      wakePhrase: 'Johnny',
      voiceState: 'LISTENING',
      diagnosticStage: 'COMMAND_MICROPHONE_READY',
      micPermissionGranted: true,
      notificationPermissionGranted: true,
      detectorEngine: 'on_device_two_stage_acoustic_gate',
      lastDetectedAtMs: Date.now(),
      lastConfidence: 0.96,
      lastError: '',
      wakeMicrophoneStatus: 'PAUSED',
      acousticDetectionStatus: 'PAUSED',
      speechRecognitionStatus: 'READY',
      lastRecognizedTranscript: 'Johnny, Johnny',
      wakeWordMatchStatus: 'MATCHED',
      assistantActivationStatus: 'SUCCESS',
      geminiLiveStatus: 'CONNECTED',
      commandMicrophoneStatus: 'READY',
      commandExecutionStatus: 'SUCCESS',
      lastCommandSummary: 'create_reminder: completed',
    },
    true
  );
  assert.equal(activeCmdRows.find((r) => r.id === 'foreground_service')?.value, 'RUNNING');
  assert.equal(activeCmdRows.find((r) => r.id === 'wake_microphone')?.value, 'PAUSED');
  assert.equal(activeCmdRows.find((r) => r.id === 'last_transcript')?.value, '"Johnny, Johnny"');
  assert.equal(activeCmdRows.find((r) => r.id === 'wake_word_match')?.value, 'MATCHED');
  assert.equal(activeCmdRows.find((r) => r.id === 'assistant_activation')?.value, 'SUCCESS');
  assert.equal(activeCmdRows.find((r) => r.id === 'gemini_live')?.value, 'CONNECTED');
  assert.equal(activeCmdRows.find((r) => r.id === 'command_microphone')?.value, 'READY');
  assert.equal(activeCmdRows.find((r) => r.id === 'command_execution')?.value, 'SUCCESS');
  assert.equal(activeCmdRows.find((r) => r.id === 'command_execution')?.detail, 'create_reminder: completed');

  // 4. Execution failure surfaces FAILED + concrete error reason
  const failedCmdRows = deriveWakeDiagnosticsPanel(
    {
      wakeWordEnabled: true,
      backgroundServiceRunning: true,
      listening: false,
      backgroundCommandMode: true,
      commandMicrophoneReady: false,
      geminiConnected: false,
      wakePhrase: 'Johnny',
      voiceState: 'ERROR',
      micPermissionGranted: true,
      notificationPermissionGranted: true,
      detectorEngine: 'on_device_two_stage_acoustic_gate',
      lastDetectedAtMs: Date.now(),
      lastConfidence: 0.9,
      lastError: 'POST_NOTIFICATIONS permission denied',
      geminiLiveStatus: 'ERROR',
      commandMicrophoneStatus: 'ERROR',
      commandExecutionStatus: 'FAILED',
    },
    true
  );
  assert.equal(failedCmdRows.find((r) => r.id === 'gemini_live')?.value, 'ERROR');
  assert.equal(failedCmdRows.find((r) => r.id === 'command_microphone')?.value, 'ERROR');
  assert.equal(failedCmdRows.find((r) => r.id === 'command_execution')?.value, 'FAILED');
  assert.equal(
    failedCmdRows.find((r) => r.id === 'command_execution')?.detail,
    'POST_NOTIFICATIONS permission denied'
  );
});

test('WakeWordMatcher accepts conversational prefixes, Johnny/Zoni/phonetic variants while rejecting confusables', () => {
  for (const sample of [
    'Hi Johnny',
    'OK Johnny',
    'Hey Johnny',
    'Hello Johnny',
    'Johny',
    'Jonny',
    'Joni',
    'Hey Joni',
    'Zoni',
    'Hey Zoni',
    'Zony',
    'Hey Zony',
  ]) {
    const res = evaluateWakeWordCandidate(sample, 0.94);
    assert.equal(res.matched, true, `Expected variant "${sample}" to match`);
  }

  const bnCfg = { ...DEFAULT_WAKE_WORD_CONFIG, wakePhrase: 'জনি' };
  for (const sample of ['এই জনি', 'ও জনি', 'হ্যালো জনি', 'হে জনি', 'জোনি', 'হে জোনি']) {
    const res = evaluateWakeWordCandidate(sample, 0.9, bnCfg);
    assert.equal(res.matched, true, `Expected Bengali variant "${sample}" to match`);
  }

  for (const rejected of ['zone', 'journey', 'sony', 'tony', 'sunny', 'honey', 'money']) {
    const res = evaluateWakeWordCandidate(rejected, 0.99);
    assert.equal(res.matched, false, `Must reject "${rejected}"`);
  }
});

test('deriveHandsFreeStatusLabel renders all required real-time hands-free status strings and GREETING blocks duplicate wake triggers', () => {
  const baseSnap: WakeWordStatusSnapshot = {
    wakeWordEnabled: true,
    backgroundServiceRunning: true,
    listening: true,
    wakePhrase: 'Johnny',
    voiceState: 'WAKE_WORD_LISTENING',
    micPermissionGranted: true,
    notificationPermissionGranted: true,
    detectorEngine: 'on_device_two_stage_acoustic_gate',
    lastDetectedAtMs: 0,
    lastConfidence: 0,
    lastError: '',
  };

  assert.equal(
    deriveHandsFreeStatusLabel({
      wakeWordStatus: baseSnap,
      sectionState: 'WAKE_WORD_LISTENING',
      bridgeConnected: true,
    }).label,
    "Listening for 'Hey Johnny'..."
  );

  assert.equal(
    deriveHandsFreeStatusLabel({
      wakeWordStatus: { ...baseSnap, listening: false, voiceState: 'GREETING' },
      sectionState: 'GREETING',
      bridgeConnected: true,
    }).label,
    'Johnny Activated!'
  );

  assert.equal(
    deriveHandsFreeStatusLabel({
      wakeWordStatus: { ...baseSnap, listening: false, voiceState: 'LISTENING', commandMicrophoneReady: true },
      sectionState: 'LISTENING',
      bridgeConnected: true,
    }).label,
    "I'm listening..."
  );

  assert.equal(
    deriveHandsFreeStatusLabel({
      wakeWordStatus: { ...baseSnap, listening: false, voiceState: 'PROCESSING' },
      sectionState: 'PROCESSING',
      bridgeConnected: true,
    }).label,
    'Thinking...'
  );

  assert.equal(
    deriveHandsFreeStatusLabel({
      wakeWordStatus: { ...baseSnap, listening: false, voiceState: 'SPEAKING' },
      sectionState: 'SPEAKING',
      bridgeConnected: true,
    }).label,
    'Speaking...'
  );

  assert.equal(
    deriveHandsFreeStatusLabel({
      wakeWordStatus: { ...baseSnap, micPermissionGranted: false, listening: false, voiceState: 'ERROR' },
      sectionState: 'ERROR',
      bridgeConnected: true,
    }).label,
    'Microphone permission required'
  );

  // Duplicate activation strictly blocked during GREETING state
  assert.equal(shouldAcceptWakeTrigger('GREETING', 0, 10000), false);
});




