import type { SupportedLanguage } from '../types';

export type GeminiVoiceName = 'Kore' | 'Aoede' | 'Zephyr' | 'Puck' | 'Charon' | 'Fenrir';

export interface VoiceModulationProfile {
  id: string;
  voiceId: GeminiVoiceName;
  name: string;
  modulationLabel: string;
  description: string;
  timbre: string;
  cadence: string;
  energy: string;
  speechStylePrompt: string;
  accentTheme: 'pink' | 'cyan' | 'violet' | 'amber' | 'emerald' | 'indigo';
}

export const VOICE_STORAGE_KEY = 'zoni_selected_voice';
export const VOICE_MODULATION_STORAGE_KEY = 'zoni_voice_modulation_profile';
export const DEFAULT_GEMINI_VOICE: GeminiVoiceName = 'Kore';
export const DEFAULT_VOICE_MODULATION_PROFILE_ID = 'kore_warm_companion';

export const GEMINI_VOICE_MODULATION_PROFILES: readonly VoiceModulationProfile[] = [
  {
    id: 'kore_warm_companion',
    voiceId: 'Kore',
    name: 'Kore — Warm Companion',
    modulationLabel: 'Sweet & Expressive',
    description: 'Natural, affectionate, emotionally warm cadence tuned for everyday conversation.',
    timbre: 'Soft Alto',
    cadence: 'Balanced',
    energy: 'Warm',
    speechStylePrompt: 'Warm, affectionate, natural, clear conversational voice modulation',
    accentTheme: 'pink',
  },
  {
    id: 'aoede_velvet_whisper',
    voiceId: 'Aoede',
    name: 'Aoede — Velvet Whisper',
    modulationLabel: 'Melodic & Soothing',
    description: 'Gentle, airy modulation with relaxed pacing ideal for calm late-night sessions.',
    timbre: 'Silky Soprano',
    cadence: 'Relaxed',
    energy: 'Calm',
    speechStylePrompt: 'Gentle, melodic, soothing, unhurried soft voice modulation',
    accentTheme: 'indigo',
  },
  {
    id: 'zephyr_jarvis_tactical',
    voiceId: 'Zephyr',
    name: 'Zephyr — Tactical Jarvis',
    modulationLabel: 'Crisp & Analytical',
    description: 'Clean, articulate command-center modulation built for fast voice actions and telemetry.',
    timbre: 'Clear Mid',
    cadence: 'Crisp',
    energy: 'Focused',
    speechStylePrompt: 'Crisp, articulate, confident, precision AI assistant voice modulation',
    accentTheme: 'cyan',
  },
  {
    id: 'puck_playful_spark',
    voiceId: 'Puck',
    name: 'Puck — Playful Spark',
    modulationLabel: 'Upbeat & Lively',
    description: 'Bright, expressive intonation with dynamic pitch movement and playful energy.',
    timbre: 'Bright Tenor',
    cadence: 'Lively',
    energy: 'High',
    speechStylePrompt: 'Energetic, upbeat, expressive, cheerful and playful voice modulation',
    accentTheme: 'amber',
  },
  {
    id: 'charon_deep_commander',
    voiceId: 'Charon',
    name: 'Charon — Deep Resonant',
    modulationLabel: 'Composed & Grounded',
    description: 'Rich, steady lower-register modulation for clear briefings and calm authority.',
    timbre: 'Deep Baritone',
    cadence: 'Measured',
    energy: 'Steady',
    speechStylePrompt: 'Deep, calm, resonant, steady and authoritative voice modulation',
    accentTheme: 'violet',
  },
  {
    id: 'fenrir_bold_sentinel',
    voiceId: 'Fenrir',
    name: 'Fenrir — Bold Sentinel',
    modulationLabel: 'Direct & Dynamic',
    description: 'Punchy, high-clarity vocal projection optimized for noisy rooms and hands-free commands.',
    timbre: 'Rich Bass-Mid',
    cadence: 'Direct',
    energy: 'Assertive',
    speechStylePrompt: 'Bold, clear, direct, high-intelligibility voice modulation',
    accentTheme: 'emerald',
  },
] as const;

export function getVoiceModulationProfileById(profileId?: string | null): VoiceModulationProfile | null {
  if (!profileId || typeof profileId !== 'string') return null;
  const normalized = profileId.trim().toLowerCase();
  if (!normalized) return null;
  return (
    GEMINI_VOICE_MODULATION_PROFILES.find(
      (p) => p.id.toLowerCase() === normalized || p.voiceId.toLowerCase() === normalized
    ) || null
  );
}

export function resolveVoiceModulationProfile(
  voiceOrProfileId?: string | null,
  modulationProfileId?: string | null
): VoiceModulationProfile {
  const fromProfileId = getVoiceModulationProfileById(modulationProfileId);
  if (fromProfileId) return fromProfileId;

  const fromVoiceId = getVoiceModulationProfileById(voiceOrProfileId);
  if (fromVoiceId) return fromVoiceId;

  return GEMINI_VOICE_MODULATION_PROFILES[0];
}

export function persistVoiceModulationPreference(
  voiceOrProfileId: string,
  modulationProfileId?: string,
  storage?: Pick<Storage, 'setItem'> | null
): { voiceId: GeminiVoiceName; profileId: string; profile: VoiceModulationProfile; persisted: boolean } {
  const profile = resolveVoiceModulationProfile(voiceOrProfileId, modulationProfileId);
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
      ? window.localStorage
      : null;

  let persisted = false;
  if (targetStorage) {
    try {
      targetStorage.setItem(VOICE_STORAGE_KEY, profile.voiceId);
      targetStorage.setItem(VOICE_MODULATION_STORAGE_KEY, profile.id);
      persisted = true;
    } catch {
      persisted = false;
    }
  }

  return {
    voiceId: profile.voiceId,
    profileId: profile.id,
    profile,
    persisted,
  };
}

export function loadSavedVoiceModulationPreference(
  storage?: Pick<Storage, 'getItem'> | null
): { voiceId: GeminiVoiceName; profileId: string; profile: VoiceModulationProfile } {
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
      ? window.localStorage
      : null;

  let savedVoice: string | null = null;
  let savedProfileId: string | null = null;

  if (targetStorage) {
    try {
      savedProfileId = targetStorage.getItem(VOICE_MODULATION_STORAGE_KEY);
      savedVoice = targetStorage.getItem(VOICE_STORAGE_KEY);
    } catch {
      savedProfileId = null;
      savedVoice = null;
    }
  }

  const profile = resolveVoiceModulationProfile(savedVoice, savedProfileId);
  return {
    voiceId: profile.voiceId,
    profileId: profile.id,
    profile,
  };
}

export function buildVoiceSelectionNotice(
  profile: VoiceModulationProfile,
  lang: SupportedLanguage
): string {
  if (lang === 'bn-BD') {
    switch (profile.voiceId) {
      case 'Kore':
        return 'কোর ভয়েস মডুলেশন সেট করা হয়েছে। মিষ্টি ও কোমল সঙ্গিনীর কণ্ঠ সক্রিয়।';
      case 'Aoede':
        return 'আইডি ভয়েস মডুলেশন সেট করা হয়েছে। মৃদু ও স্বপ্নীল সুর সক্রিয়।';
      case 'Zephyr':
        return 'জেফাইর ভয়েস মডুলেশন সেট করা হয়েছে। স্পষ্ট ও ট্যাকটিক্যাল জার্ভিস কণ্ঠ সক্রিয়।';
      case 'Puck':
        return 'পাক ভয়েস মডুলেশন সেট করা হয়েছে। প্রাণবন্ত ও দুষ্টুমিষ্টি কণ্ঠ সক্রিয়।';
      case 'Charon':
        return 'ক্যারন ভয়েস মডুলেশন সেট করা হয়েছে। গম্ভীর ও স্থির কণ্ঠ সক্রিয়।';
      case 'Fenrir':
        return 'ফেনরির ভয়েস মডুলেশন সেট করা হয়েছে। স্পষ্ট ও দৃঢ় কণ্ঠ সক্রিয়।';
    }
  }
  if (lang === 'hi-IN') {
    return `${profile.name} (${profile.modulationLabel}) वॉइस मॉड्यूलेशन सक्रिय और सेव हो गया है।`;
  }
  return `${profile.name} (${profile.modulationLabel}) equipped and saved to local storage.`;
}
