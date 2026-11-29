import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GEMINI_VOICE,
  DEFAULT_VOICE_MODULATION_PROFILE_ID,
  GEMINI_VOICE_MODULATION_PROFILES,
  VOICE_MODULATION_STORAGE_KEY,
  VOICE_STORAGE_KEY,
  buildVoiceSelectionNotice,
  loadSavedVoiceModulationPreference,
  persistVoiceModulationPreference,
  resolveVoiceModulationProfile,
} from './voiceModulation.ts';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('GEMINI_VOICE_MODULATION_PROFILES exposes all 6 official Gemini voice modulation profiles with unique IDs', () => {
  assert.equal(GEMINI_VOICE_MODULATION_PROFILES.length, 6);
  const ids = new Set(GEMINI_VOICE_MODULATION_PROFILES.map((p) => p.id));
  const voices = new Set(GEMINI_VOICE_MODULATION_PROFILES.map((p) => p.voiceId));
  assert.equal(ids.size, 6);
  assert.equal(voices.size, 6);
  for (const voice of ['Kore', 'Aoede', 'Zephyr', 'Puck', 'Charon', 'Fenrir']) {
    assert.ok(voices.has(voice as any), `Expected Gemini voice ${voice}`);
  }
});

test('resolveVoiceModulationProfile matches by profile ID, voice ID, case-insensitively, and falls back safely', () => {
  assert.equal(resolveVoiceModulationProfile('Zephyr').id, 'zephyr_jarvis_tactical');
  assert.equal(resolveVoiceModulationProfile('charon').voiceId, 'Charon');
  assert.equal(
    resolveVoiceModulationProfile('Kore', 'fenrir_bold_sentinel').voiceId,
    'Fenrir'
  );
  assert.equal(resolveVoiceModulationProfile('unknown_voice').voiceId, DEFAULT_GEMINI_VOICE);
  assert.equal(
    resolveVoiceModulationProfile('', '').id,
    DEFAULT_VOICE_MODULATION_PROFILE_ID
  );
});

test('persistVoiceModulationPreference and loadSavedVoiceModulationPreference round-trip cleanly in storage', () => {
  const storage = createMemoryStorage();

  const saved = persistVoiceModulationPreference('Charon', 'charon_deep_commander', storage);
  assert.equal(saved.persisted, true);
  assert.equal(saved.voiceId, 'Charon');
  assert.equal(saved.profileId, 'charon_deep_commander');
  assert.deepEqual(storage.dump(), {
    [VOICE_STORAGE_KEY]: 'Charon',
    [VOICE_MODULATION_STORAGE_KEY]: 'charon_deep_commander',
  });

  const reloaded = loadSavedVoiceModulationPreference(storage);
  assert.equal(reloaded.voiceId, 'Charon');
  assert.equal(reloaded.profileId, 'charon_deep_commander');
  assert.equal(reloaded.profile.name, 'Charon — Deep Resonant');
});

test('loadSavedVoiceModulationPreference remains backwards-compatible with legacy zoni_selected_voice only', () => {
  const legacyStorage = createMemoryStorage({
    [VOICE_STORAGE_KEY]: 'Puck',
  });
  const loaded = loadSavedVoiceModulationPreference(legacyStorage);
  assert.equal(loaded.voiceId, 'Puck');
  assert.equal(loaded.profileId, 'puck_playful_spark');
});

test('storage errors are caught safely without throwing', () => {
  const throwingStorage = {
    getItem: () => {
      throw new Error('QuotaExceededError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };

  const persisted = persistVoiceModulationPreference('Aoede', undefined, throwingStorage);
  assert.equal(persisted.persisted, false);
  assert.equal(persisted.voiceId, 'Aoede');

  const loaded = loadSavedVoiceModulationPreference(throwingStorage);
  assert.equal(loaded.voiceId, DEFAULT_GEMINI_VOICE);
});

test('buildVoiceSelectionNotice generates localized Bengali, Hindi, and English messages for all profiles', () => {
  for (const profile of GEMINI_VOICE_MODULATION_PROFILES) {
    const bn = buildVoiceSelectionNotice(profile, 'bn-BD');
    const hi = buildVoiceSelectionNotice(profile, 'hi-IN');
    const en = buildVoiceSelectionNotice(profile, 'en-US');
    assert.ok(bn.length > 10);
    assert.ok(hi.includes(profile.name));
    assert.ok(en.includes(profile.name));
  }
});
