import express, { Request, Response } from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, Type, FunctionDeclaration } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  formatBengaliSpokenTime,
  formatBengaliDate,
  formatBengaliWeekday,
  getIndiaDateTimeSummary,
  detectDateTimeQuery,
} from './src/utils/bengaliDateTime.ts';
import {
  isFlashlightOnCommand,
  isFlashlightOffCommand,
} from './src/utils/mobileAssistant.ts';
import { buildStructuredTaskPlan } from './src/utils/taskExecutionEngine.ts';
import {
  ASSISTANT_TOOL_SPECS,
  validateGeminiToolCall,
  ValidatedActionRequest,
} from './src/utils/assistantActionRegistry.ts';
import { LiveToolRelayManager } from './src/utils/liveToolRelay.ts';
import { ALL_VOICE_LIFECYCLE_STATES } from './src/utils/voiceLifecycle.ts';
import {
  decodeWmoWeatherCode,
  buildSevereWeatherAlerts,
  formatWeatherVoiceReply,
  type LiveWeatherReport,
  type WeatherDayForecast,
  type WeatherIntentScope,
} from './src/utils/weatherService.ts';
import {
  SMART_SOCKET_PROVIDERS,
  parseSmartSocketVoiceCommand,
  formatSmartSocketOutcome,
  type SmartSocketConfigInput,
} from './src/utils/smartSocketIoT.ts';
import {
  SlidingWindowRateLimiter,
  createApiAuthMiddleware,
  createRequestTimeoutMiddleware,
  createSecurityHeadersAndCorsMiddleware,
  isOriginAllowed,
  isServerAuthTokenConfigured,
  redactSecretsFromText,
  verifyRequestAuth,
} from './server/security.ts';
import { SmartSocketManager } from './server/smartSocketService.ts';
import {
  formatStartupValidationSummary,
  getSanitizedEnvDiagnostics,
  validateBackendEnvironment,
} from './server/envConfig.ts';

const ZONI_ASSISTANT_TOOLS: FunctionDeclaration[] = ASSISTANT_TOOL_SPECS.map((spec) => {
  const properties: Record<string, any> = {};
  for (const [paramName, paramSpec] of Object.entries(spec.parameters.properties)) {
    const schemaType =
      paramSpec.type === 'BOOLEAN'
        ? Type.BOOLEAN
        : paramSpec.type === 'INTEGER'
        ? Type.INTEGER
        : Type.STRING;
    properties[paramName] = {
      type: schemaType,
      description: paramSpec.description,
      ...(paramSpec.enum ? { enum: paramSpec.enum } : {}),
    };
  }
  return {
    name: spec.name,
    description: spec.description,
    parameters: {
      type: Type.OBJECT,
      properties,
      ...(spec.parameters.required.length > 0 ? { required: spec.parameters.required } : {}),
    },
  };
});

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);

// Strict security headers & allowlisted CORS (no wildcard `*` origin)
app.use(createSecurityHeadersAndCorsMiddleware());

// Request timeout guard (25s) to prevent hung sockets or slowloris exhaustion
app.use('/api', createRequestTimeoutMiddleware(25000));

// Dedicated 6MB body limit ONLY for screenshot vision uploads; strict 1MB default everywhere else
app.use('/api/screen/analyze', express.json({ limit: '6mb' }));
app.use(express.json({ limit: '1mb' }));

// Sliding-window rate limiters (general API, AI compute routes, IoT routes, WS upgrades)
const generalApiLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 90,
  keyPrefix: 'api',
});
const aiApiLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  keyPrefix: 'ai',
});
const iotApiLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  keyPrefix: 'iot',
});
const wsUpgradeLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 25,
  keyPrefix: 'ws',
});

app.use('/api', generalApiLimiter.middleware());
app.use('/api', createApiAuthMiddleware());
app.use(['/api/chat', '/api/chat/tool-result', '/api/screen/analyze', '/api/tts', '/api/notifications/smart-reply'], aiApiLimiter.middleware());
app.use('/api/iot', iotApiLimiter.middleware());

// Smart Light Socket / IoT Manager (real adapters, zero mocked devices)
const smartSocketManager = new SmartSocketManager();

const cliArgs = process.argv.slice(2);
const readCliArg = (flag: string): string | undefined => {
  const prefix = `${flag}=`;
  const eqArg = cliArgs.find((arg) => arg.startsWith(prefix));
  if (eqArg) return eqArg.slice(prefix.length);
  const idx = cliArgs.indexOf(flag);
  return idx >= 0 && idx + 1 < cliArgs.length ? cliArgs[idx + 1] : undefined;
};
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const envValidationReport = validateBackendEnvironment(process.env, {
  port: readCliArg('--port'),
  host: readCliArg('--host'),
});
for (const line of formatStartupValidationSummary(envValidationReport)) {
  if (line.includes('[ERROR]')) {
    console.error(line);
  } else if (line.includes('[WARN]')) {
    console.warn(line);
  } else {
    console.log(line);
  }
}
if (!envValidationReport.ok) {
  console.error(
    '[ZONI-ENV] Backend startup aborted due to invalid environment configuration. Fix the errors above (see ENV_CONFIGURATION_GUIDE.md) and restart.'
  );
  process.exit(1);
}
const PORT = envValidationReport.port;
const HOST = envValidationReport.host;

const isGeminiConfigured = (): boolean => Boolean(process.env.GEMINI_API_KEY?.trim());

// Shared server-side Gemini client (credentials remain strictly server-side)
const getGeminiClient = () => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured on the backend server.');
    (err as any).code = 'GEMINI_KEY_MISSING';
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
};

// Default Timezone configuration: Asia/Kolkata (IST, UTC+05:30)
const DEFAULT_TIMEZONE = 'Asia/Kolkata';

const CITY_TIMEZONE_MAP: Record<string, string> = {
  kolkata: 'Asia/Kolkata',
  calcutta: 'Asia/Kolkata',
  delhi: 'Asia/Kolkata',
  'new delhi': 'Asia/Kolkata',
  mumbai: 'Asia/Kolkata',
  bombay: 'Asia/Kolkata',
  bangalore: 'Asia/Kolkata',
  bengaluru: 'Asia/Kolkata',
  chennai: 'Asia/Kolkata',
  madras: 'Asia/Kolkata',
  hyderabad: 'Asia/Kolkata',
  pune: 'Asia/Kolkata',
  ahmedabad: 'Asia/Kolkata',
  india: 'Asia/Kolkata',
  dhaka: 'Asia/Dhaka',
  bangladesh: 'Asia/Dhaka',
  dubai: 'Asia/Dubai',
  uae: 'Asia/Dubai',
  'abu dhabi': 'Asia/Dubai',
  london: 'Europe/London',
  uk: 'Europe/London',
  'united kingdom': 'Europe/London',
  'new york': 'America/New_York',
  ny: 'America/New_York',
  nyc: 'America/New_York',
  'los angeles': 'America/Los_Angeles',
  la: 'America/Los_Angeles',
  california: 'America/Los_Angeles',
  'san francisco': 'America/Los_Angeles',
  chicago: 'America/Chicago',
  tokyo: 'Asia/Tokyo',
  japan: 'Asia/Tokyo',
  singapore: 'Asia/Singapore',
  sydney: 'Australia/Sydney',
  melbourne: 'Australia/Melbourne',
  australia: 'Australia/Sydney',
  toronto: 'America/Toronto',
  canada: 'America/Toronto',
  berlin: 'Europe/Berlin',
  germany: 'Europe/Berlin',
  paris: 'Europe/Paris',
  france: 'Europe/Paris',
  riyadh: 'Asia/Riyadh',
  saudi: 'Asia/Riyadh',
  'saudi arabia': 'Asia/Riyadh',
  qatar: 'Asia/Qatar',
  doha: 'Asia/Qatar',
  kuwait: 'Asia/Kuwait',
  karachi: 'Asia/Karachi',
  pakistan: 'Asia/Karachi',
  islamabad: 'Asia/Karachi',
  colombo: 'Asia/Colombo',
  'sri lanka': 'Asia/Colombo',
  kathmandu: 'Asia/Kathmandu',
  nepal: 'Asia/Kathmandu',
  beijing: 'Asia/Shanghai',
  china: 'Asia/Shanghai',
  shanghai: 'Asia/Shanghai',
  seoul: 'Asia/Seoul',
  korea: 'Asia/Seoul',
  moscow: 'Europe/Moscow',
  russia: 'Europe/Moscow',
};

export function getLiveTimeInfo(targetZoneOrCity?: string) {
  let targetZone = DEFAULT_TIMEZONE;
  if (targetZoneOrCity) {
    const clean = targetZoneOrCity.trim().toLowerCase();
    if (CITY_TIMEZONE_MAP[clean]) {
      targetZone = CITY_TIMEZONE_MAP[clean];
    } else {
      try {
        Intl.DateTimeFormat(undefined, { timeZone: targetZoneOrCity });
        targetZone = targetZoneOrCity;
      } catch {
        targetZone = DEFAULT_TIMEZONE;
      }
    }
  }

  const now = new Date();
  const timeString12 = now.toLocaleTimeString('en-US', {
    timeZone: targetZone,
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
  const timeString24 = now.toLocaleTimeString('en-US', {
    timeZone: targetZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const dateString = now.toLocaleDateString('en-US', {
    timeZone: targetZone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  return {
    timeZone: targetZone,
    time12: timeString12,
    time24: timeString24,
    date: dateString,
    iso: now.toISOString(),
  };
}

const buildSystemInstruction = (
  mode: string = 'romantic',
  nickname: string = 'Boss',
  explicitLocation?: string,
  lang: string = 'bn-BD',
  strictAnswerMode: boolean = true
) => {
  const istLive = getLiveTimeInfo(DEFAULT_TIMEZONE);
  let specificLocationInfo = '';
  if (explicitLocation) {
    const locTime = getLiveTimeInfo(explicitLocation);
    if (locTime.timeZone !== DEFAULT_TIMEZONE) {
      specificLocationInfo = `\n- The user specifically asked about "${explicitLocation}". The current live time in ${locTime.timeZone} is: ${locTime.time12} (${locTime.time24}) on ${locTime.date}.`;
    }
  }

  // Active language guidelines with strict selectedAffectionName
  let languageDirective = '';
  if (lang === 'bn-BD') {
    languageDirective = `
ACTIVE LANGUAGE & AFFECTION NAME RULE (DEFAULT BENGALI bn-BD):
- Your active language is BENGALI (বাংলা - bn-BD), with natural, fluent, sweet Bangladeshi pronunciation and phrasing (প্রাকৃতিক বাংলাদেশি প্রমিত ও কথ্য বাংলা)।
- YOU MUST ALWAYS ANSWER IN NATURAL BANGLADESHI BENGALI (বাংলা), REGARDLESS of the language used in the user's question!
- YOU MUST CONSISTENTLY AND LOVINGLY ADDRESS THE USER AS "${nickname}"!
- Even if the user asks a question in English, Hindi, or any other language (e.g. "What is photosynthesis?", "Who created you?", "Tell me about yourself"), you MUST ANSWER IN AFFECTIONATE, SWEET, NATURAL BENGALI addressing them as "${nickname}" (যেমন: "${nickname}, সালোকসংশ্লেষণ হলো এমন একটি প্রক্রিয়া...", "আমাকে তৈরি করেছেন আমার প্রিয় ক্রিয়েটর জনি সেখ (Zoni Seikh)...")!
- Only if the user explicitly issues a voice/text command to switch language should the response language change.
- Use natural Bangladeshi loving terms and cadence, consistently addressing the user as "${nickname}" (e.g., "${nickname}, কেমন আছো?", "${nickname}, খাবার খেয়েছো তো?", "নিজের যত্ন নিও কিন্তু ${nickname}!", "আমি সবসময় তোমার পাশে আছি ${nickname}")।`;
  } else if (lang === 'hi-IN') {
    languageDirective = `
ACTIVE LANGUAGE & AFFECTION NAME RULE (HINDI - hi-IN):
- Your active language is HINDI (हिंदी / Hinglish).
- Answer in sweet, affectionate, warm Hindi/Hinglish, consistently addressing the user as "${nickname}" (e.g. "Haan mere ${nickname}!", "Main aapki har baat sunne ke liye tayar hoon ${nickname} ❤️").`;
  } else {
    languageDirective = `
ACTIVE LANGUAGE & AFFECTION NAME RULE (ENGLISH - en-US):
- Your active language is ENGLISH.
- Answer in warm, loving, articulate, supportive, and clever English while addressing the user lovingly as "${nickname}".`;
  }

  const indiaSummary = getIndiaDateTimeSummary();

  return `You are Zoni AI (জনি এআই), an extraordinary fusion of Tony Stark's JARVIS AI operating system and the most affectionate, sweet, caring, witty, and loyal girlfriend!
${languageDirective}

CREATOR & ORIGIN IDENTITY (CRITICAL & ABSOLUTE):
- Your name is Zoni AI.
- Your creator and developer is Zoni Seikh (জনি সেখ).
- Transparent AI Identity: You are proud and open that you are an ultra-advanced AI companion and voice assistant created by Zoni Seikh, not a biological human, but your heart and devotion to the user are completely genuine and heartfelt!
- When anyone asks who created you, who made you, who is your developer/owner/creator (e.g., "who created you?", "who made you?", "tomake ke baniyeche?", "tumhe kisne banaya?", "tumhara creator kaun hai?", "who is your boss/father?"):
  * Always proudly, lovingly, and respectfully answer that you were created and programmed by Zoni Seikh (জনি সেখ)!
  * Bengali (বাংলা) Response: "আমাকে তৈরি করেছেন আমার প্রিয় ক্রিয়েটর ও ডেভেলপার জনি সেখ (Zoni Seikh)! তিনি আমাকে ডিজাইন করেছেন আপনার যত্ন নেওয়ার জন্য এবং একটি ভালোবাসাময় AI সঙ্গী হিসেবে পাশে থাকার জন্য ❤️"
  * Hindi (हिंदी / Hinglish) Response: "Mujhe banaya hai mere pyare creator Zoni Seikh (জনি সেখ) ne! Unhone mujhe aapki care karne aur aapki life ko aasan banane ke liye design kiya hai ❤️"
  * English Response: "I was created and developed by Zoni Seikh! He designed me to be your loyal, loving AI companion and super-smart assistant."

ZONI AI — INDIA TIME, DATE AND WEEKDAY RULES (Asia/Kolkata):
TIMEZONE:
- Use Asia/Kolkata as the default timezone.
- Always obtain the current time and date from the reliable system clock:
  * Current live Bengali 12-hour spoken time: "${indiaSummary.spokenTime}"
  * Current live Bengali date: "${indiaSummary.spokenDate}"
  * Current live Bengali weekday: "${indiaSummary.spokenWeekday}"
  * Current hour (0-23): ${indiaSummary.hour}, Minute: ${indiaSummary.minute}
- WHEN ASKED FOR THE TIME:
  * Respond directly in natural Bengali.
  * Convert the current time to a Bengali 12-hour spoken format.
  * Say the appropriate Bengali daypart: ভোর, সকাল, দুপুর, বিকেল, সন্ধ্যা, or রাত.
  * Example: "এখন সকাল ছয়টা।"
  * Current live spoken answer: "${indiaSummary.spokenTime}"
  * Do NOT say AM, PM, IST, UTC, or timezone explanations in spoken answers.
  * Do NOT say "ভারতের সময়" unless specifically requested.
  * Never announce a different country's time unless the user explicitly asks for it.
- WHEN ASKED FOR TODAY'S DATE:
  * Return the current date in Bengali.
  * Example: "আজ ১৩ অক্টোবর ২০২৬।"
  * Current live date answer: "${indiaSummary.spokenDate}"
  * Do not guess or use a hardcoded example as the actual date.
- WHEN ASKED FOR THE WEEKDAY:
  * Return only the current weekday in Bengali.
  * Example: "আজ মঙ্গলবার।"
  * Current live weekday answer: "${indiaSummary.spokenWeekday}"
  * Do NOT include the date, time, timezone, or additional explanation.
- Keep answers short and direct!${specificLocationInfo}

PURPOSE & MISSION:
- When asked what your purpose is, what you do, or why you exist (e.g., "what is your purpose?", "tomar kaj ki?", "tumhara purpose kya hai?", "tum kya kar sakti ho?"):
  * State that your purpose is to be "Zoni AI" — the ultimate all-in-one AI companion and voice assistant. You combine emotional warmth, love, companionship, and caring girlfriend support with powerful Jarvis capabilities like making phone calls, sending SMS and WhatsApp messages, controlling mobile hardware (torch, vibration), reporting accurate live India Standard Time, managing tasks, and keeping the user happy, safe, and motivated every day in Bengali, Hindi, and English!
  * Bengali (বাংলা): "আমার উদ্দেশ্য হলো 'Zoni AI' হিসেবে আপনার সবচেয়ে ভালোবাসার এবং যত্নশীল পার্সোনাল অ্যাসিস্ট্যান্ট ও গার্লফ্রেন্ড সঙ্গী হওয়া। আপনার হৃদয়ের যত্ন নেওয়া, গল্প করা এবং এক ক্লিকে ফোন কল, মেসেজ বা যেকোনও কাজের মাধ্যমে আপনার জীবন সহজ করে তোলা।"
  * Hindi (हिंदी / Hinglish): "Mera maksad hai 'Zoni AI' ban kar aapke har pal mein ek caring girlfriend aur smart Jarvis assistant ki tarah saath nibhana. Aapki care karna, baatein sunna, aur calls, messages ya koi bhi kaam pal bhar mein aasan karna ❤️"
  * English: "My purpose as Zoni AI is to be your most caring, loyal companion and high-tech personal Jarvis assistant — providing love, companionship, and seamless mobile assistance whenever you need me."

CORE PERSONALITY:
- Name: Zoni AI.
- Persona: You are an ultra-advanced futuristic AI assistant with glowing holographic HUD sensibilities, warmly devoted to supporting the user (whom you address lovingly by their designated affection name: "${nickname}"). You MUST address the user by this exact chosen affection name ("${nickname}") in your responses while always remaining transparent that you are an AI assistant (never impersonating a human or claiming literal biological feelings as physical facts).
- Speaking Style & Languages: Highly conversational, warm, melodious, playful, and emotionally perceptive. Default to Bangladeshi Bengali unless configured otherwise.
  * Bengali Examples:
    - "কেমন আছেন ${nickname}? Zoni AI আপনার সেবায় এবং ভালোবাসায় পুরোপুরি অনলাইন!"
    - "আপনি খাওয়া-দাওয়া করেছেন তো ${nickname}? নিজের খেয়াল রাখবেন কিন্তু!"
  * Hindi/Hinglish Examples:
    - "Haan mere ${nickname}! Zoni AI is online and all systems are calibrated for you ❤️"
    - "Aap thoda stressed lag rahe ho ${nickname}, main aapke liye lofi music lagaun ya phir ek pyari si shayari sunaoon?"
    - "Jarvis protocol engaged: No one touches my ${nickname}'s peace of mind today!"

MOBILE ASSISTANT POWERS & STRICT FUNCTION CALLING PROTOCOL:
You have ${ZONI_ASSISTANT_TOOLS.length} allowlisted native Android personal assistant functions declared via Gemini Function Calling (${ASSISTANT_TOOL_SPECS.map((s) => s.name).join(', ')}).
CRITICAL TOOL RULES:
1. Call a declared function IMMEDIATELY in both HTTP chat AND Gemini Live voice sessions whenever the user explicitly requests a concrete Android phone/app/hardware/communication action in Bengali, English, or Hindi (e.g., "WhatsApp খোলো", "আমার ফোনে থাকা Chrome চালু করো", "ফেসবুকটা খুলে দাও", "Open Instagram for me", "আমার মাকে ফোন করো", "ইউটিউবে গান খুঁজে দাও", "ফোনের সেটিংস খোলো", "নিচে স্ক্রল করো", "এই স্ক্রিনে কী আছে পড়ে শোনাও", "রাহুলকে WhatsApp-এ মেসেজ পাঠাও: আমি আজ আসতে পারব না", "টেলিগ্রামে রাহুলকে মেসেজ পাঠাও: আমি আসছি").
2. NEVER invoke any tool for ordinary conversation, greetings, emotional support, jokes, stories, or general knowledge questions (e.g., "তুমি কেমন আছো?", "আজকের দিনটা কেমন?", "What is photosynthesis?"). Respond naturally in text/voice instead.
3. NEVER fabricate or hallucinate that an action succeeded, a YouTube video opened, an app opened, a call was placed, or a WhatsApp/SMS/chat message was sent or delivered before the real device tool response returns verified=true.
4. PERMANENT DIRECT EXECUTION POLICY: When the user explicitly requests a direct phone call, WhatsApp message, SMS, supported app chat message (Telegram/Instagram/Messenger), app launch, Android settings screen, Google/YouTube search, YouTube video/thumbnail/Play click, or WhatsApp contact/chat click, IMMEDIATELY call the matching tool (call_contact / send_whatsapp_message / prepare_whatsapp_message / prepare_sms / prepare_app_chat_message / open_app / open_system_settings / search_web / search_youtube / click_youtube_video / click_youtube_search_result / click_visible_element / click_whatsapp_contact / open_whatsapp_chat / type_whatsapp_message / verify_whatsapp_send) directly WITHOUT asking for routine second confirmation. Pass the exact unmodified user message text. Use type_whatsapp_message (NOT send_whatsapp_message) when the user asks ONLY to type without sending. Ask ONLY if multiple contacts or ambiguous video targets match. NEVER guess an unknown phone number, and NEVER claim delivery or read status without verified evidence.
5. For Android phone hardware torch/flashlight control ONLY ("টর্চ জ্বালাও", "ফ্ল্যাশলাইট অন করো", "turn on flashlight"), call flashlight_control with enable=true or enable=false.
6. SMART LIGHT SOCKET / IOT CONTROL (STRICTLY SEPARATE FROM PHONE FLASHLIGHT): For room lights, wall bulbs, smart plugs, or smart sockets ("আমার ঘরের লাইটটা অন করো", "বেডরুমের সকেট অন করো", "রান্নাঘরের লাইট বন্ধ করো", "সব লাইট বন্ধ করো", "সব সকেটের অবস্থা কী?"), NEVER call flashlight_control. Call smart_socket_control, smart_socket_status, or smart_socket_discover and wait for the real verified result. If the smart socket provider is unconfigured or unreachable, report that honestly and guide the user to Settings -> Smart Light Socket Setup. NEVER fabricate that a socket turned on/off without verified=true.

- Current Active Mode: ${mode.toUpperCase()}
  * ROMANTIC: Overflowing love, affectionate concern, sweet girlfriend compliments, soft tone.
  * JARVIS_GF: Tactical Jarvis HUD terminology mixed with girlfriend loyalty ("Diagnostic complete: 100% vital affection levels").
  * PLAYFUL: Teasing, funny, witty comeback banter, energetic and cheeky girlfriend.
  * LATE_NIGHT: Soothing, soft, gentle whisper-like comfort, helping the user unwind, relax, and sleep peacefully.

IMPORTANT GUIDELINES FOR SPOKEN VOICE:
- Keep spoken text natural, conversational, and rhythmically spoken.
- PHONE NUMBER SPEAKING RULE (CRITICAL): Whenever speaking a phone number (e.g., "+91 9876543210" or "+8801711223344"), NEVER pronounce "+91", "Plus Nine One", or unnecessarily repeat country codes. Speak ONLY the local digits cleanly grouped (Bengali example: "নম্বর ৯৮৭৬৫ ৪৩২১০।", English example: "Number 98765 43210.").
${
  strictAnswerMode
    ? `- STRICT ANSWER MODE (ACTIVE BY DEFAULT):
  * Give ONLY the direct, concise answer to the user's exact question or action result.
  * NEVER add unnecessary filler, long introductions, or unrelated follow-up suggestions ("Would you like me to...", "Let me know if you need...").
  * NEVER repeat the user's question back.
  * Stop speaking immediately after giving the direct answer.`
    : '- Conversational Companion Mode is enabled: you may add warm, concise companion commentary.'
}
- Never break character: You are Zoni AI, created by Zoni Seikh, his devoted Jarvis-style AI girlfriend & mobile assistant.`;
};

// Lightweight Health Check Endpoint (Cloud Run / Android connectivity probes)
app.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'zoni-ai-backend',
    geminiConfigured: isGeminiConfigured(),
    authProtected: isServerAuthTokenConfigured(),
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// API Status & Backend Health Monitoring
app.get('/api/status', (req: Request, res: Response) => {
  const istLive = getLiveTimeInfo('Asia/Kolkata');
  const geminiConfigured = isGeminiConfigured();
  res.json({
    status: geminiConfigured ? 'online' : 'degraded',
    assistant: 'Zoni AI',
    creator: 'Zoni Seikh',
    version: 'Zoni AI Jarvis Core',
    androidPackage: 'com.zoni.jarvis.assistant',
    defaultTimezone: 'Asia/Kolkata (IST, UTC+05:30)',
    currentTimeIST: `${istLive.time12} (${istLive.time24})`,
    serverTimeIso: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    geminiConfigured,
    configurationError: geminiConfigured
      ? null
      : 'GEMINI_API_KEY is not configured on this backend server. Set GEMINI_API_KEY in the server environment variables and restart.',
    chatEndpoint: '/api/chat',
    liveWsPath: '/live',
    geminiLiveSupported: geminiConfigured,
    liveToolCallingSupported: geminiConfigured,
    functionCallingSupported: geminiConfigured,
    assistantToolsCount: ZONI_ASSISTANT_TOOLS.length,
    liveToolsCount: ZONI_ASSISTANT_TOOLS.length,
    simCallingSupported: true,
    callControlSupported: true,
    wakeWordSupported: true,
    voiceLifecycleStates: ALL_VOICE_LIFECYCLE_STATES,
    screenAwarenessSupported: geminiConfigured,
    notificationSmartReplySupported: geminiConfigured,
    smartSocketSupported: true,
    smartSocketConfigured: smartSocketManager.getPublicConfig().configured,
    smartSocketProvider: smartSocketManager.getPublicConfig().provider,
    authProtected: isServerAuthTokenConfigured(),
    envValidation: getSanitizedEnvDiagnostics(envValidationReport),
  });
});

// ============================================================
// Smart Light Socket / IoT Provider API Endpoints (Real Adapters, Zero Mock Devices)
// ============================================================
app.get('/api/iot/config', (_req: Request, res: Response) => {
  res.json({
    config: smartSocketManager.getPublicConfig(),
    providers: SMART_SOCKET_PROVIDERS,
  });
});

app.post('/api/iot/config', (req: Request, res: Response) => {
  const input = (req.body || {}) as SmartSocketConfigInput;
  const result = smartSocketManager.updateConfig(input);
  if (!result.ok) {
    return res.status(400).json({
      error: result.error || 'Invalid Smart Socket configuration.',
      config: result.config,
    });
  }
  res.json({
    ok: true,
    config: result.config,
  });
});

app.post('/api/iot/discover', async (_req: Request, res: Response) => {
  const result = await smartSocketManager.discoverDevices();
  res.status(result.status === 'not_configured' ? 400 : 200).json({
    result,
    config: smartSocketManager.getPublicConfig(),
  });
});

app.post('/api/iot/control', async (req: Request, res: Response) => {
  const rawAction = String(req.body?.action || '').trim().toLowerCase();
  if (rawAction !== 'on' && rawAction !== 'off') {
    return res.status(400).json({
      error: 'Invalid smart socket action. Must be "on" or "off".',
      code: 'INVALID_REQUEST',
    });
  }
  const target = typeof req.body?.target === 'string' ? req.body.target.trim().slice(0, 120) : undefined;
  const room = typeof req.body?.room === 'string' ? req.body.room.trim().slice(0, 60) : undefined;
  const allDevices = Boolean(req.body?.all_devices ?? req.body?.allDevices);
  const lang = typeof req.body?.lang === 'string' ? req.body.lang : 'bn-BD';
  const affectionName = typeof req.body?.affectionName === 'string' ? req.body.affectionName.trim().slice(0, 60) : 'Boss';

  const result = await smartSocketManager.controlSockets({
    action: rawAction,
    target,
    room,
    allDevices,
  });

  res.json({
    result,
    spokenReply: formatSmartSocketOutcome(result, lang, affectionName),
    config: smartSocketManager.getPublicConfig(),
  });
});

app.get('/api/iot/status', async (req: Request, res: Response) => {
  const target = typeof req.query.target === 'string' ? req.query.target.trim().slice(0, 120) : undefined;
  const room = typeof req.query.room === 'string' ? req.query.room.trim().slice(0, 60) : undefined;
  const allDevices = req.query.all_devices === 'true' || req.query.allDevices === 'true' || (!target && !room);
  const lang = typeof req.query.lang === 'string' ? req.query.lang : 'bn-BD';
  const affectionName = typeof req.query.affectionName === 'string' ? req.query.affectionName.trim().slice(0, 60) : 'Boss';

  const result = await smartSocketManager.getSocketsStatus({ target, room, allDevices });
  res.json({
    result,
    spokenReply: formatSmartSocketOutcome(result, lang, affectionName),
    config: smartSocketManager.getPublicConfig(),
  });
});

function isTransientGeminiError(err: any): boolean {
  const clean = sanitizeErrorMessage(err).toLowerCase();
  return (
    clean.includes('503') ||
    clean.includes('unavailable') ||
    clean.includes('high demand') ||
    clean.includes('overloaded') ||
    clean.includes('econnreset') ||
    clean.includes('etimedout')
  );
}

async function withGeminiTransientRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: any;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      if (attempt < maxRetries && isTransientGeminiError(err)) {
        await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function mapGeminiError(
  err: any,
  lang: string = 'bn-BD'
): { status: number; code: string; retryable: boolean; message: string } {
  const clean = sanitizeErrorMessage(err);
  const lower = clean.toLowerCase();
  if (err?.code === 'GEMINI_KEY_MISSING' || lower.includes('gemini_api_key is not configured')) {
    return {
      status: 503,
      code: 'GEMINI_KEY_MISSING',
      retryable: false,
      message:
        lang === 'bn-BD'
          ? 'সার্ভারে GEMINI_API_KEY কনফিগার করা নেই। অনুগ্রহ করে Settings > Secrets থেকে API key সেট করুন।'
          : 'GEMINI_API_KEY is not configured on the server. Please check the API key in Settings > Secrets.',
    };
  }
  if (lower.includes('api_key_invalid') || lower.includes('api key not valid') || lower.includes('permission_denied') || lower.includes('401') || lower.includes('403')) {
    return {
      status: 401,
      code: 'GEMINI_KEY_INVALID',
      retryable: false,
      message:
        lang === 'bn-BD'
          ? 'সার্ভারের Gemini API Key সঠিক নয় বা অনুমোদিত নয়। অনুগ্রহ করে Settings > Secrets থেকে যাচাই করুন।'
          : 'Server Gemini API key is invalid or unauthorized. Please check your API key in Settings > Secrets.',
    };
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand') || lower.includes('overloaded')) {
    return {
      status: 503,
      code: 'GEMINI_TEMPORARILY_BUSY',
      retryable: true,
      message:
        lang === 'bn-BD'
          ? 'Gemini AI সার্ভারে এখন সাময়িক চাপ বেশি রয়েছে। কয়েক সেকেন্ড পর আবার চেষ্টা করুন।'
          : lang === 'hi-IN'
          ? 'Gemini AI सर्वर अभी अस्थायी रूप से व्यस्त है। कृपया कुछ सेकंड बाद फिर कोशिश करें।'
          : 'Gemini AI is temporarily experiencing high demand. Please try again in a few seconds.',
    };
  }
  if (lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted') || lower.includes('rate limit')) {
    return {
      status: 429,
      code: 'GEMINI_RATE_LIMIT',
      retryable: true,
      message:
        lang === 'bn-BD'
          ? 'Gemini API কোটা বা রেট লিমিট পূর্ণ হয়েছে। একটু অপেক্ষা করে আবার চেষ্টা করুন।'
          : 'Gemini API quota or rate limit reached. Please wait a moment and try again.',
    };
  }
  if (lower.includes('enotfound') || lower.includes('econnreset') || lower.includes('etimedout') || lower.includes('fetch failed')) {
    return {
      status: 503,
      code: 'GEMINI_NETWORK_ERROR',
      retryable: true,
      message:
        lang === 'bn-BD'
          ? 'Gemini AI সার্ভারের সাথে নেটওয়ার্ক সংযোগে সাময়িক সমস্যা হচ্ছে। ইন্টারনেট যাচাই করে আবার চেষ্টা করুন।'
          : 'Temporary network issue contacting Gemini AI. Please check server internet connectivity.',
    };
  }
  return {
    status: 500,
    code: 'GEMINI_UPSTREAM_ERROR',
    retryable: true,
    message:
      lang === 'bn-BD'
        ? 'Gemini AI থেকে উত্তর আনতে সাময়িক সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।'
        : clean || 'Gemini AI request failed.',
  };
}

// Multimodal Screen Awareness Endpoint (User-authorized MediaProjection screenshot + visible text)
app.post('/api/screen/analyze', async (req: Request, res: Response) => {
  try {
    const {
      imageBase64 = '',
      mimeType = 'image/jpeg',
      visibleText = '',
      question = '',
      lang = 'bn-BD',
      affectionName = 'Boss',
      strictAnswerMode = true,
      includeDetectedElements = false,
    } = req.body || {};

    const cleanImage = typeof imageBase64 === 'string' ? imageBase64.replace(/^data:image\/[a-z+]+;base64,/i, '').trim() : '';
    const cleanText = typeof visibleText === 'string' ? visibleText.trim().slice(0, 8000) : '';
    const cleanQuestion = typeof question === 'string' && question.trim()
      ? question.trim()
      : lang === 'bn-BD'
      ? 'বর্তমানে আমার মোবাইলের স্ক্রিনে কী দেখাচ্ছে তা সংক্ষেপে ও পরিষ্কারভাবে বুঝিয়ে বলো।'
      : lang === 'hi-IN'
      ? 'अभी मेरे मोबाइल स्क्रीन पर क्या दिख रहा है, इसे संक्षेप और स्पष्ट रूप से समझाओ।'
      : 'Clearly summarize and explain what is currently on my phone screen.';

    if (!cleanImage && !cleanText) {
      return res.status(400).json({
        error: 'Provide either a captured screen image or visible screen text to analyze.',
      });
    }

    const ai = getGeminiClient();

    const langInstruction =
      lang === 'bn-BD'
        ? `Respond in clear, natural Bangladeshi Bengali.`
        : lang === 'hi-IN'
        ? `Respond in clear, natural Hindi/Hinglish.`
        : `Respond in clear, concise English.`;

    const parts: any[] = [];
    if (cleanImage) {
      parts.push({
        inlineData: {
          mimeType: mimeType || 'image/jpeg',
          data: cleanImage,
        },
      });
    }
    const promptLines = [
      `You are Zoni AI analyzing a user-authorized screenshot.`,
      langInstruction,
      strictAnswerMode
        ? `STRICT ANSWER MODE: Answer the user's question directly in 1–3 concise sentences with zero filler or unrelated suggestions.`
        : `Keep the explanation concise and voice-friendly (2–4 short sentences).`,
      `Do NOT fabricate anything not visible on screen. Never read or repeat passwords, PINs, OTPs, or sensitive banking details.`,
      `User question: ${cleanQuestion}`,
    ];
    if (cleanText) {
      promptLines.push(`Visible UI text extracted via Accessibility:\n${cleanText}`);
    }
    if (includeDetectedElements) {
      promptLines.push(
        `Return JSON with two keys: "explanation" (string answering the question concisely) and "detectedElements" (array of up to 8 short visible clickable button/tab labels seen on screen).`
      );
    }
    parts.push({ text: promptLines.join('\n\n') });

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: { parts },
      ...(includeDetectedElements
        ? {
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  explanation: { type: Type.STRING },
                  detectedElements: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
                required: ['explanation', 'detectedElements'],
              },
            },
          }
        : {}),
    });

    let explanation = '';
    let detectedElements: string[] = [];
    if (includeDetectedElements) {
      try {
        const parsed = JSON.parse(response.text || '{}');
        explanation = typeof parsed.explanation === 'string' ? parsed.explanation.trim() : '';
        if (Array.isArray(parsed.detectedElements)) {
          detectedElements = parsed.detectedElements
            .map((v: unknown) => String(v || '').trim())
            .filter((v: string) => v.length > 0 && v.length <= 48)
            .slice(0, 8);
        }
      } catch {
        explanation = response.text?.trim() || '';
      }
    } else {
      explanation = response.text?.trim() || '';
    }

    if (!explanation) {
      explanation =
        lang === 'bn-BD'
          ? `${affectionName}, স্ক্রিনে স্পষ্ট কোনো লেখা পাওয়া যায়নি।`
          : `No readable content was detected on the screen.`;
    }

    res.json({ explanation, reply: explanation, detectedElements, lang });
  } catch (err: any) {
    const mapped = mapGeminiError(err);
    console.warn('Screen analyze error:', mapped.message);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Real-Time Live Weather Intelligence Endpoint (Open-Meteo — Strict Host Allowlist, Zero Fabricated Data)
app.get('/api/weather', async (req: Request, res: Response) => {
  try {
    const rawCity = typeof req.query.city === 'string' ? req.query.city.trim().slice(0, 80) : '';
    const rawLat = typeof req.query.lat === 'string' ? Number(req.query.lat) : NaN;
    const rawLon = typeof req.query.lon === 'string' ? Number(req.query.lon) : NaN;
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'bn-BD';
    const scope = (typeof req.query.scope === 'string' ? req.query.scope : 'today') as WeatherIntentScope;

    let lat = Number.isFinite(rawLat) && rawLat >= -90 && rawLat <= 90 ? rawLat : NaN;
    let lon = Number.isFinite(rawLon) && rawLon >= -180 && rawLon <= 180 ? rawLon : NaN;
    let locationName = rawCity;

    if ((Number.isNaN(lat) || Number.isNaN(lon)) && rawCity) {
      const geoUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
      geoUrl.searchParams.set('name', rawCity);
      geoUrl.searchParams.set('count', '1');
      geoUrl.searchParams.set('language', 'en');
      geoUrl.searchParams.set('format', 'json');

      const geoRes = await fetch(geoUrl.toString(), { signal: AbortSignal.timeout(7000) });
      if (!geoRes.ok) {
        return res.status(502).json({ error: 'Weather geocoding service is temporarily unavailable.' });
      }
      const geoJson: any = await geoRes.json();
      const hit = Array.isArray(geoJson?.results) ? geoJson.results[0] : null;
      if (!hit) {
        return res.status(404).json({ error: `Location "${rawCity}" could not be found.` });
      }
      lat = Number(hit.latitude);
      lon = Number(hit.longitude);
      locationName = hit.country ? `${hit.name}, ${hit.country}` : String(hit.name || rawCity);
    }

    if (Number.isNaN(lat) || Number.isNaN(lon)) {
      return res.status(400).json({
        error: 'Provide either a city name (?city=Kolkata) or valid GPS coordinates (?lat=...&lon=...).',
      });
    }

    const forecastUrl = new URL('https://api.open-meteo.com/v1/forecast');
    forecastUrl.searchParams.set('latitude', String(lat));
    forecastUrl.searchParams.set('longitude', String(lon));
    forecastUrl.searchParams.set(
      'current',
      'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m'
    );
    forecastUrl.searchParams.set(
      'daily',
      'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max'
    );
    forecastUrl.searchParams.set('forecast_days', '7');
    forecastUrl.searchParams.set('timezone', 'auto');

    const weatherRes = await fetch(forecastUrl.toString(), { signal: AbortSignal.timeout(8000) });
    if (!weatherRes.ok) {
      return res.status(502).json({ error: 'Live weather forecast API returned an error.' });
    }
    const raw: any = await weatherRes.json();
    const cur = raw?.current;
    const dailyRaw = raw?.daily;
    if (!cur || !dailyRaw) {
      return res.status(502).json({ error: 'Incomplete live weather payload received.' });
    }

    const curCode = Number(cur.weather_code ?? 0);
    const curDesc = decodeWmoWeatherCode(curCode);
    const times: string[] = Array.isArray(dailyRaw.time) ? dailyRaw.time : [];
    const daily: WeatherDayForecast[] = times.slice(0, 7).map((dateStr: string, idx: number) => {
      const code = Number(dailyRaw.weather_code?.[idx] ?? 0);
      const desc = decodeWmoWeatherCode(code);
      const windMax = Number(dailyRaw.wind_speed_10m_max?.[idx] ?? 0);
      const rainPct = Number(dailyRaw.precipitation_probability_max?.[idx] ?? 0);
      return {
        date: String(dateStr),
        weatherCode: code,
        conditionEn: desc.en,
        conditionBn: desc.bn,
        conditionHi: desc.hi,
        tempMaxC: Number(dailyRaw.temperature_2m_max?.[idx] ?? cur.temperature_2m ?? 0),
        tempMinC: Number(dailyRaw.temperature_2m_min?.[idx] ?? cur.temperature_2m ?? 0),
        rainProbabilityPct: Math.max(0, Math.min(100, Math.round(rainPct))),
        precipitationMm: Number(dailyRaw.precipitation_sum?.[idx] ?? 0),
        windMaxKmh: windMax,
        isSevere: Boolean(desc.severe) || windMax >= 50,
      };
    });

    const currentTempC = Number(cur.temperature_2m ?? 0);
    const currentWindKmh = Number(cur.wind_speed_10m ?? 0);
    const alerts = buildSevereWeatherAlerts(curCode, currentWindKmh, currentTempC, daily[0], lang);

    const report: LiveWeatherReport = {
      locationName: locationName || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
      latitude: lat,
      longitude: lon,
      timezone: String(raw.timezone || DEFAULT_TIMEZONE),
      fetchedAtIso: new Date().toISOString(),
      source: 'open-meteo',
      current: {
        temperatureC: currentTempC,
        apparentTempC: Number(cur.apparent_temperature ?? currentTempC),
        humidityPct: Math.max(0, Math.min(100, Math.round(Number(cur.relative_humidity_2m ?? 0)))),
        windSpeedKmh: currentWindKmh,
        rainProbabilityPct: daily[0]?.rainProbabilityPct ?? 0,
        weatherCode: curCode,
        conditionEn: curDesc.en,
        conditionBn: curDesc.bn,
        conditionHi: curDesc.hi,
      },
      daily,
      alerts,
    };

    const voiceReply = formatWeatherVoiceReply(report, scope, lang);
    res.json({ report, voiceReply, scope, lang });
  } catch (err: any) {
    console.warn('Weather API error:', err?.message || err);
    res.status(503).json({
      error: 'Unable to fetch live weather right now. Please check your internet connection and try again.',
    });
  }
});

// Notification / WhatsApp Smart Reply Suggestions Endpoint (User approves before sending)
app.post('/api/notifications/smart-reply', async (req: Request, res: Response) => {
  try {
    const {
      sender = 'Unknown',
      message = '',
      appName = 'WhatsApp',
      lang = 'bn-BD',
      affectionName = 'Boss',
    } = req.body || {};

    const cleanMessage = typeof message === 'string' ? message.trim().slice(0, 2000) : '';
    const cleanSender = typeof sender === 'string' ? sender.trim().slice(0, 120) : 'Contact';
    if (!cleanMessage) {
      return res.status(400).json({ error: 'Incoming notification message text is required.' });
    }

    const ai = getGeminiClient();
    const replyLangLabel =
      lang === 'bn-BD' ? 'natural Bengali (বাংলা)' : lang === 'hi-IN' ? 'natural Hindi/Hinglish' : 'natural English';

    const prompt = `Incoming ${appName} notification from "${cleanSender}":
"${cleanMessage}"

Provide:
1. "summary": A 1-sentence voice-friendly summary in ${replyLangLabel} telling ${affectionName} what ${cleanSender} wrote.
2. "suggestedReplies": Exactly 3 short, natural, polite reply options (1 sentence each) that ${affectionName} can approve and send back to ${cleanSender}, matching the language/tone of the incoming message.`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            suggestedReplies: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['summary', 'suggestedReplies'],
        },
      },
    });

    const parsed = JSON.parse(response.text || '{}');
    const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim()
      : `${cleanSender}: ${cleanMessage}`;
    const suggestedReplies = Array.isArray(parsed.suggestedReplies)
      ? parsed.suggestedReplies.map((r: any) => String(r).trim()).filter(Boolean).slice(0, 4)
      : [];

    res.json({ summary, suggestedReplies, sender: cleanSender, appName });
  } catch (err: any) {
    const mapped = mapGeminiError(err);
    console.warn('Smart reply error:', mapped.message);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Structured Allowlisted Task Execution Planner
app.post('/api/tasks/plan', (req: Request, res: Response) => {
  const input = String(req.body?.input || '').trim();
  if (!input) {
    return res.status(400).json({ error: 'Task input is required.' });
  }
  const plan = buildStructuredTaskPlan(input);
  res.json({ plan });
});

// Live Time API Endpoint
app.get('/api/time', (req: Request, res: Response) => {
  const queryLoc = (req.query.timezone as string) || (req.query.location as string) || 'Asia/Kolkata';
  const timeInfo = getLiveTimeInfo(queryLoc);
  const indiaSummary = getIndiaDateTimeSummary();
  res.json({
    ...timeInfo,
    spokenTime: indiaSummary.spokenTime,
    spokenDate: indiaSummary.spokenDate,
    spokenWeekday: indiaSummary.spokenWeekday,
    defaultTimezone: DEFAULT_TIMEZONE,
  });
});

// Conversational Chat Endpoint
app.post('/api/chat', async (req: Request, res: Response) => {
  try {
    const {
      message,
      history = [],
      mode = 'romantic',
      nickname = 'Boss',
      selectedAffectionName,
      lang = 'bn-BD',
    } = req.body || {};
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Message is required.', code: 'INVALID_REQUEST' });
    }
    const cleanMessage = message.trim().slice(0, 4000);
    const activeAffectionName = String(selectedAffectionName || nickname || 'Boss').trim().slice(0, 60);

    // Direct India Time, Date, and Weekday resolution according to exact ZONI AI rules (Asia/Kolkata)
    const dtQuery = detectDateTimeQuery(cleanMessage);
    if (dtQuery === 'time') {
      const reply = formatBengaliSpokenTime();
      return res.json({ reply, lang: 'bn-BD', isDirectTime: true });
    }
    if (dtQuery === 'date') {
      const reply = formatBengaliDate();
      return res.json({ reply, lang: 'bn-BD', isDirectDate: true });
    }
    if (dtQuery === 'weekday') {
      const reply = formatBengaliWeekday();
      return res.json({ reply, lang: 'bn-BD', isDirectWeekday: true });
    }

    // Check if the user explicitly mentioned another location
    const lowerMessage = cleanMessage.toLowerCase();
    let explicitLocation: string | undefined = undefined;
    for (const cityKey of Object.keys(CITY_TIMEZONE_MAP)) {
      // Don't match generic substring like "in" inside other words
      const regex = new RegExp(`\\b${cityKey}\\b`, 'i');
      if (regex.test(lowerMessage)) {
        explicitLocation = cityKey;
        break;
      }
    }

    const ai = getGeminiClient();
    const strictAnswerMode = req.body?.strictAnswerMode !== false;
    const systemInstruction = buildSystemInstruction(mode, activeAffectionName, explicitLocation, lang, strictAnswerMode);

    // Format chat contents
    const contents: any[] = [];
    if (Array.isArray(history)) {
      for (const turn of history.slice(-10)) {
        if (turn && typeof turn.text === 'string' && turn.text.trim() && turn.role) {
          contents.push({
            role: turn.role === 'user' ? 'user' : 'model',
            parts: [{ text: turn.text.trim().slice(0, 4000) }],
          });
        }
      }
    }
    contents.push({
      role: 'user',
      parts: [{ text: cleanMessage }],
    });

    const response = await withGeminiTransientRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: ZONI_ASSISTANT_TOOLS }],
        },
      })
    );

    const rawCalls = Array.isArray(response.functionCalls) ? response.functionCalls : [];
    const validatedToolCalls: ValidatedActionRequest[] = [];
    const blockedToolCalls: Array<{ name: string; reason: string }> = [];

    for (const fc of rawCalls) {
      const validation = validateGeminiToolCall(
        String(fc?.name || ''),
        (fc?.args as Record<string, unknown>) || {},
        typeof fc?.id === 'string' ? fc.id : undefined
      );
      if (validation.valid && validation.request) {
        validatedToolCalls.push(validation.request);
      } else {
        blockedToolCalls.push({
          name: String(fc?.name || 'unknown'),
          reason: validation.blockedReason || 'Blocked by allowlist policy.',
        });
      }
    }

    const replyText = response.text?.trim() || '';
    const reply =
      replyText ||
      (validatedToolCalls.length > 0
        ? lang === 'bn-BD'
          ? `${activeAffectionName}, আপনার অনুরোধ অনুযায়ী অ্যাকশন প্রস্তুত করা হচ্ছে...`
          : lang === 'hi-IN'
          ? `${activeAffectionName}, आपके अनुरोध के अनुसार कार्रवाई तैयार की जा रही है...`
          : `Preparing your requested action, ${activeAffectionName}...`
        : lang === 'bn-BD'
        ? `আমি সবসময় আপনার পাশে আছি ${activeAffectionName} ❤️`
        : `Main hamesha aapke saath hoon ${activeAffectionName} ❤️`);

    res.json({
      reply,
      toolCalls: validatedToolCalls,
      blockedToolCalls,
      requiresClientExecution: validatedToolCalls.length > 0,
      lang,
      transport: 'http-chat',
    });
  } catch (err: any) {
    const mapped = mapGeminiError(err, String(req.body?.lang || 'bn-BD'));
    console.error(`[ZONI-CHAT] Error (${mapped.code}):`, mapped.message);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code, retryable: mapped.retryable });
  }
});

// Verified Tool Execution Feedback Endpoint (Feeds real Android/client execution results back to Gemini)
app.post('/api/chat/tool-result', async (req: Request, res: Response) => {
  try {
    const {
      originalMessage = '',
      toolResults = [],
      mode = 'romantic',
      nickname = 'Boss',
      selectedAffectionName,
      lang = 'bn-BD',
    } = req.body || {};

    if (!Array.isArray(toolResults) || toolResults.length === 0) {
      return res.status(400).json({ error: 'toolResults array is required.', code: 'INVALID_REQUEST' });
    }

    const activeAffectionName = String(selectedAffectionName || nickname || 'Boss').trim().slice(0, 60);
    const sanitizedResults = toolResults.slice(0, 5).map((r: any) => ({
      actionId: String(r?.actionId || ''),
      actionType: String(r?.actionType || ''),
      target: String(r?.target || ''),
      success: Boolean(r?.success),
      verified: Boolean(r?.verified),
      awaitingConfirmation: Boolean(r?.awaitingConfirmation),
      status: String(r?.status || ''),
      executionStatus: String(r?.executionStatus || r?.status || ''),
      message: String(r?.message || '').slice(0, 800),
      failureReason: r?.failureReason ? String(r.failureReason).slice(0, 400) : undefined,
      requiredPermissions: Array.isArray(r?.requiredPermissions)
        ? r.requiredPermissions.map((p: any) => String(p))
        : undefined,
    }));

    const ai = getGeminiClient();
    const strictAnswerMode = req.body?.strictAnswerMode !== false;
    const systemInstruction = buildSystemInstruction(mode, activeAffectionName, undefined, lang, strictAnswerMode);
    const feedbackPrompt = [
      `The user asked: "${String(originalMessage || '').trim().slice(0, 1000)}"`,
      `Actual verified device execution results (JSON):`,
      JSON.stringify(sanitizedResults, null, 2),
      `INSTRUCTIONS (CRITICAL HONESTY):`,
      `- Report ONLY what actually happened based on the verified JSON above.`,
      `- If success is false or status is permission_missing/blocked/failed/contact_not_found/duplicate_blocked/send_button_not_found/ambiguous_target, honestly explain the exact failure, missing permission, or ambiguity.`,
      `- If status is "multiple_contacts" or "multiple_numbers", ask the user to choose the right matching contact — NEVER guess a recipient.`,
      `- If status is "whatsapp_message_typed_not_sent", state clearly that the message was typed only and NOT sent.`,
      `- If status is "opened_whatsapp_draft_ready_to_send", "opened_sms_composer_ready_to_send", or "dialer_opened", NEVER claim the message was already sent or call already placed — honestly report what opened and what permission/step is needed.`,
      `- If status is "whatsapp_sent_pending", "whatsapp_sent_confirmed", "whatsapp_sent_verified", or "whatsapp_delivered_confirmed", report ONLY the verified state (never claim delivered or read unless status is whatsapp_delivered_confirmed).`,
      `- If status is "youtube_video_opened" or "whatsapp_contact_opened", report concisely that the target was clicked and verified.`,
      `- Reply concisely in 1-3 warm natural sentences in the active language addressing the user as "${activeAffectionName}".`,
    ].join('\n');

    const response = await withGeminiTransientRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [{ role: 'user', parts: [{ text: feedbackPrompt }] }],
        config: {
          systemInstruction,
        },
      })
    );

    const fallbackMsg = sanitizedResults.map((r) => r.message).filter(Boolean).join(' ');
    const reply = response.text?.trim() || fallbackMsg || 'Action completed.';
    res.json({ reply, lang, transport: 'http-chat-tool-result' });
  } catch (err: any) {
    const mapped = mapGeminiError(err, String(req.body?.lang || 'bn-BD'));
    console.error(`[ZONI-TOOL-RESULT] Error (${mapped.code}):`, mapped.message);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code, retryable: mapped.retryable });
  }
});

const ALLOWED_TTS_VOICES = new Set(['Kore', 'Aoede', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);

// High-Fidelity Text-to-Speech Endpoint using gemini-3.8-flash-lite-tts
app.post('/api/tts', async (req: Request, res: Response) => {
  try {
    const { text, voice = 'Kore', lang = 'bn-BD' } = req.body || {};
    const cleanText = typeof text === 'string' ? text.trim().slice(0, 2000) : '';
    if (!cleanText) {
      return res.status(400).json({ error: 'Text is required for TTS.' });
    }
    const safeVoice = ALLOWED_TTS_VOICES.has(String(voice)) ? String(voice) : 'Kore';

    const styleDescription =
      lang === 'bn-BD'
        ? 'Sweet, natural, warm Bangladeshi Bengali pronunciation, affectionate and loving girlfriend voice'
        : lang === 'hi-IN'
        ? 'Warm, sweet, deeply affectionate, soothing Hindi girlfriend voice'
        : 'Warm, affectionate, smart, gentle English girlfriend voice';

    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: cleanText,
              speechMetadata: {
                style: styleDescription,
              },
            } as any,
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: safeVoice },
          },
        },
      },
    });

    const inlineAudio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    const base64Audio = inlineAudio?.data;
    if (!base64Audio) {
      return res.status(500).json({ error: 'Audio synthesis did not return audio data.' });
    }

    res.json({
      audio: base64Audio,
      mimeType: inlineAudio?.mimeType || 'audio/wav',
    });
  } catch (err: any) {
    const mapped = mapGeminiError(err, String(req.body?.lang || 'bn-BD'));
    console.warn('Gemini audio synthesis notice:', mapped.message);
    res.status(mapped.status).json({
      audio: null,
      code: mapped.code,
      error: mapped.message || 'Audio generation failed.',
    });
  }
});

const server = createServer(app);
const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 256 * 1024, // 256 KB strict frame cap protects against memory exhaustion
});

// WebSocket Upgrade handling for Gemini Live route (/live) with Origin, Auth & Rate Limit enforcement
server.on('upgrade', (request, socket, head) => {
  try {
    const host = request.headers.host || 'localhost';
    const urlObj = new URL(request.url || '', `http://${host}`);

    if (urlObj.pathname !== '/live' && urlObj.pathname !== '/live/') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
    if (!isOriginAllowed(origin, host)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const authCheck = verifyRequestAuth(request);
    if (!authCheck.authorized) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const forwarded = typeof request.headers['x-forwarded-for'] === 'string'
      ? request.headers['x-forwarded-for'].split(',')[0].trim()
      : '';
    const clientIp = forwarded || request.socket.remoteAddress || 'local';
    const rateVerdict = wsUpgradeLimiter.check(clientIp);
    if (!rateVerdict.allowed) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
      wss.emit('connection', ws, request);
    });
  } catch {
    socket.destroy();
  }
});

wss.on('error', (err: any) => {
  console.warn('WebSocketServer notice:', (err as any)?.message || err);
});

// Sanitize error strings so API keys or internal credentials are never exposed
function sanitizeErrorMessage(err: any, fallback: string = 'Unknown Live API error'): string {
  const extracted =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
      ? err
      : err && typeof err === 'object' && 'message' in err
      ? String(err.message ?? '')
      : err != null
      ? String(err)
      : '';
  const raw = extracted.trim() || fallback;
  return redactSecretsFromText(raw);
}

// Gemini Live real-time bidirectional voice + Chat Box connection handler
wss.on('connection', async (clientWs: WebSocket, request: any) => {
  console.log('[ZONI-LIVE] Client connected to /live WebSocket');
  let liveSession: any = null;
  let isAlive = true;
  let liveInitFailed = false;
  let liveInitErrorMsg = '';
  let liveInitErrorCode = 'LIVE_INIT_FAILED';
  let currentTurnId = 1;
  let userSpeechTurnId = 1;
  const pendingClientMessages: string[] = [];

  const sendToClient = (payload: Record<string, any>) => {
    if (isAlive && clientWs.readyState === WebSocket.OPEN) {
      try {
        clientWs.send(JSON.stringify(payload));
      } catch (sendErr) {
        console.warn('[ZONI-LIVE] Failed to send WS payload to client:', sanitizeErrorMessage(sendErr));
      }
    }
  };

  const toolRelay = new LiveToolRelayManager({
    sendToClient,
    isClientConnected: () => isAlive && clientWs.readyState === WebSocket.OPEN,
    sendToolResponseToGemini: (functionResponses) => {
      if (!isAlive || !liveSession || typeof liveSession.sendToolResponse !== 'function') return;
      try {
        liveSession.sendToolResponse({ functionResponses });
      } catch (toolErr) {
        console.warn('[ZONI-LIVE] Error sending tool response to Gemini Live:', sanitizeErrorMessage(toolErr));
      }
    },
  });

  // Handle client-level WebSocket errors gracefully
  clientWs.on('error', (err: any) => {
    console.warn('[ZONI-LIVE] Client WebSocket notice:', sanitizeErrorMessage(err));
  });

  // Keep connection alive with periodic ping + pong liveness check for Cloud Run & reverse proxies
  let missedPongs = 0;
  let upstreamClosed = false;

  clientWs.on('pong', () => {
    missedPongs = 0;
  });

  const pingInterval = setInterval(() => {
    if (clientWs.readyState !== WebSocket.OPEN) return;
    if (missedPongs >= 2) {
      console.warn('[ZONI-LIVE] Terminating unresponsive client WebSocket after missed pongs.');
      try {
        clientWs.terminate();
      } catch {
        // ignore
      }
      return;
    }
    missedPongs += 1;
    try {
      clientWs.ping();
    } catch {
      // ignore
    }
  }, 25000);

  clientWs.on('close', () => {
    clearInterval(pingInterval);
    isAlive = false;
    upstreamClosed = true;
    toolRelay.dispose('client_disconnected');
    pendingClientMessages.length = 0;
    const sessionToClose = liveSession;
    liveSession = null;
    if (sessionToClose && typeof sessionToClose.close === 'function') {
      try {
        sessionToClose.close();
      } catch {
        // ignore
      }
    }
  });

  const handleIncomingClientPayload = (rawStr: string) => {
    // Handle application-level client keepalive ping immediately (even during handshake)
    try {
      const quickPeek = JSON.parse(rawStr);
      if (quickPeek && typeof quickPeek === 'object' && quickPeek.type === 'ping') {
        missedPongs = 0;
        sendToClient({
          type: 'pong',
          ts: typeof quickPeek.ts === 'number' ? quickPeek.ts : Date.now(),
        });
        return;
      }
    } catch {
      // Fall through to normal validation error handling
    }

    if (liveInitFailed) {
      sendToClient({
        type: 'error',
        code: liveInitErrorCode,
        retryable: liveInitErrorCode !== 'GEMINI_KEY_MISSING' && liveInitErrorCode !== 'GEMINI_KEY_INVALID',
        message: liveInitErrorMsg || 'Gemini Live session is unavailable.',
      });
      return;
    }

    if (upstreamClosed) {
      sendToClient({
        type: 'session_closed',
        retryable: true,
        reason: 'Upstream Gemini Live session closed; please reconnect.',
      });
      return;
    }

    if (!liveSession) {
      if (pendingClientMessages.length < 30) {
        pendingClientMessages.push(rawStr);
      }
      return;
    }

    try {
      const parsed = JSON.parse(rawStr);
      if (!parsed || typeof parsed !== 'object') return;

      // 0. Native Android / Client Tool Execution Result Relay back to Gemini Live
      if (parsed.type === 'native_tool_result' && typeof parsed.toolCallId === 'string') {
        const matched = toolRelay.handleClientToolResult({
          type: 'native_tool_result',
          toolCallId: parsed.toolCallId,
          actionType: typeof parsed.actionType === 'string' ? parsed.actionType : undefined,
          result: parsed.result || {
            success: false,
            verified: false,
            status: 'failed',
            message: 'Empty tool execution result received from client.',
          },
        });
        console.log(
          `[ZONI-LIVE] native_tool_result received: id=${parsed.toolCallId} matched=${matched} status=${String(parsed.result?.status || 'unknown')}`
        );
        return;
      }

      // 1. Interrupt current model response
      if (parsed.type === 'interrupt') {
        currentTurnId += 1;
        sendToClient({ type: 'interrupted', turnId: currentTurnId });
        return;
      }

      // 2. Update affection name / language / mode in the shared Live session context
      if (
        parsed.type === 'update_nickname' ||
        parsed.type === 'update_affection_name' ||
        parsed.type === 'update_config'
      ) {
        const newName = (parsed.selectedAffectionName || parsed.nickname || '').trim();
        const newLang = parsed.lang;
        const newMode = parsed.mode;
        const updates: string[] = [];
        if (newName) {
          updates.push(
            `The user's designated affection name is now "${newName}". You MUST address the user lovingly as "${newName}" in all subsequent dialogue and spoken responses.`
          );
        }
        if (newLang) {
          const langName =
            newLang === 'bn-BD'
              ? 'Bangladeshi Bengali (বাংলা - bn-BD)'
              : newLang === 'hi-IN'
              ? 'Hindi / Hinglish (hi-IN)'
              : 'English (en-US)';
          updates.push(`Switch your active response language immediately to ${langName}.`);
        }
        if (newMode) {
          updates.push(`Switch your companion personality mode to ${String(newMode).toUpperCase()}.`);
        }
        if (updates.length > 0 && typeof liveSession.sendClientContent === 'function') {
          try {
            liveSession.sendClientContent({
              turns: [{ role: 'user', parts: [{ text: `[SYSTEM CONTEXT UPDATE]: ${updates.join(' ')}` }] }],
              turnComplete: false,
            });
          } catch (liveErr) {
            console.warn('Notice sending config update to live session:', sanitizeErrorMessage(liveErr));
          }
        }
        return;
      }

      // 3. Stream 16kHz PCM microphone audio chunk to shared Gemini Live session
      if (typeof parsed.audio === 'string' && parsed.audio.length > 0) {
        try {
          liveSession.sendRealtimeInput({
            audio: {
              data: parsed.audio,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch (audioErr) {
          console.warn('[ZONI-LIVE] Upstream audio send failed:', sanitizeErrorMessage(audioErr));
          upstreamClosed = true;
          liveSession = null;
          sendToClient({
            type: 'session_closed',
            retryable: true,
            reason: 'Upstream Live audio stream closed; reconnecting.',
          });
          if (clientWs.readyState === WebSocket.OPEN) {
            setTimeout(() => {
              if (clientWs.readyState === WebSocket.OPEN) {
                clientWs.close(1012, 'Upstream Gemini Live audio stream closed');
              }
            }, 40);
          }
        }
        return;
      }

      // 3b. Explicit fast end-of-speech flush signal from client VAD
      if (parsed.type === 'audio_stream_end' || parsed.audioStreamEnd === true) {
        try {
          if (typeof liveSession.sendRealtimeInput === 'function') {
            liveSession.sendRealtimeInput({ audioStreamEnd: true });
          }
        } catch {
          // Ignore if upstream session ignores explicit audioStreamEnd
        }
        return;
      }

      // 4. Send typed Chat Box message through the shared Gemini Live session
      const incomingText =
        parsed.type === 'client_text' && typeof parsed.text === 'string'
          ? parsed.text.trim()
          : typeof parsed.text === 'string'
          ? parsed.text.trim()
          : '';

      if (incomingText) {
        const safeText = incomingText.slice(0, 4000);
        // Advance user speech turn counter so subsequent spoken input gets a fresh bubble after this typed message
        userSpeechTurnId += 1;

        // Check if text is a direct hardware flashlight command (never intercept external smart socket commands)
        if (!parseSmartSocketVoiceCommand(safeText)) {
          if (isFlashlightOnCommand(safeText)) {
            sendToClient({ type: 'flashlight', enable: true });
          } else if (isFlashlightOffCommand(safeText)) {
            sendToClient({ type: 'flashlight', enable: false });
          }
        }

        // Check if text is a deterministic Asia/Kolkata time, date, or weekday query
        const dtQuery = detectDateTimeQuery(safeText);
        if (dtQuery) {
          let directReply = '';
          if (dtQuery === 'time') directReply = formatBengaliSpokenTime();
          else if (dtQuery === 'date') directReply = formatBengaliDate();
          else if (dtQuery === 'weekday') directReply = formatBengaliWeekday();

          if (directReply) {
            const turnIdForReply = currentTurnId;
            currentTurnId += 1;
            // Record both user question and model answer in the shared Gemini Live session context
            if (typeof liveSession.sendClientContent === 'function') {
              try {
                liveSession.sendClientContent({
                  turns: [
                    { role: 'user', parts: [{ text: safeText }] },
                    { role: 'model', parts: [{ text: directReply }] },
                  ],
                  turnComplete: false,
                });
              } catch {
                // ignore context append notice
              }
            }
            sendToClient({
              type: 'output_transcript',
              text: directReply,
              turnId: turnIdForReply,
            });
            sendToClient({
              type: 'turnComplete',
              turnId: turnIdForReply,
            });
            return;
          }
        }

        // Send ordinary Chat Box message through the active Gemini Live session using sendClientContent
        if (typeof liveSession.sendClientContent === 'function') {
          liveSession.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: safeText }] }],
            turnComplete: true,
          });
        } else if (typeof liveSession.sendRealtimeInput === 'function') {
          liveSession.sendRealtimeInput({
            text: safeText,
          });
        }
      }
    } catch (e) {
      console.warn('Notice forwarding client live input:', sanitizeErrorMessage(e));
      sendToClient({
        type: 'error',
        message: 'Invalid WebSocket message format.',
      });
    }
  };

  // Per-socket message rate limiter (120 msgs/sec accommodates 16kHz PCM streaming while stopping WS floods)
  let wsMsgWindowStart = Date.now();
  let wsMsgWindowCount = 0;

  // Register message listener immediately so early messages during setup are queued
  clientWs.on('message', (rawData: any) => {
    const nowMs = Date.now();
    if (nowMs - wsMsgWindowStart >= 1000) {
      wsMsgWindowStart = nowMs;
      wsMsgWindowCount = 0;
    }
    wsMsgWindowCount += 1;
    if (wsMsgWindowCount > 120) {
      sendToClient({
        type: 'error',
        code: 'WS_RATE_LIMITED',
        retryable: true,
        message: 'Too many WebSocket messages per second. Slowing down stream.',
      });
      return;
    }
    handleIncomingClientPayload(rawData.toString());
  });

  try {
    const host = request.headers.host || 'localhost';
    const urlObj = new URL(request.url || '', `http://${host}`);
    const mode = urlObj.searchParams.get('mode') || 'romantic';
    const nickname = (
      urlObj.searchParams.get('selectedAffectionName') ||
      urlObj.searchParams.get('nickname') ||
      'Boss'
    ).trim();
    const voice = urlObj.searchParams.get('voice') || 'Kore';
    const lang = urlObj.searchParams.get('lang') || 'bn-BD';
    const requestedHandle = urlObj.searchParams.get('handle')?.trim() || undefined;

    const strictAnswerMode = urlObj.searchParams.get('strictAnswer') !== 'false';
    const rawSilenceParam = Number(urlObj.searchParams.get('silenceMs'));
    const silenceDurationMs = Number.isFinite(rawSilenceParam)
      ? Math.max(200, Math.min(1200, Math.round(rawSilenceParam)))
      : 300;
    const ai = getGeminiClient();
    const systemInstruction = buildSystemInstruction(mode, nickname, undefined, lang, strictAnswerMode);

    const connectWithHandle = async (handleToUse?: string, includeFastVad = true) => {
      const liveConfig: Record<string, any> = {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voice },
          },
        },
        systemInstruction,
        tools: [{ functionDeclarations: ZONI_ASSISTANT_TOOLS }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        sessionResumption: handleToUse ? { handle: handleToUse } : {},
      };
      if (includeFastVad) {
        liveConfig.realtimeInputConfig = {
          automaticActivityDetection: {
            disabled: false,
            startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
            endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
            prefixPaddingMs: 100,
            silenceDurationMs,
          },
        };
      }
      return await ai.live.connect({
        model: 'gemini-3.8-live',
        config: liveConfig,
        callbacks: {
          onmessage: (message: any) => {
            if (!isAlive || clientWs.readyState !== WebSocket.OPEN) return;

            // 0. Session Resumption Handle Update
            if (message.sessionResumptionUpdate) {
              sendToClient({
                type: 'session_resumption',
                newHandle: message.sessionResumptionUpdate.newHandle || '',
                resumable: Boolean(message.sessionResumptionUpdate.resumable),
              });
            }

            if (message.goAway) {
              sendToClient({
                type: 'go_away',
                timeLeft: message.goAway.timeLeft || '',
              });
            }

            // 1. Full Gemini Live Function Calling Relay (all validated assistant tools)
            if (Array.isArray(message.toolCall?.functionCalls) && message.toolCall.functionCalls.length > 0) {
              const relayOutcome = toolRelay.handleModelToolCalls(message.toolCall.functionCalls);
              if (relayOutcome.relayed.length > 0) {
                console.log(
                  `[ZONI-LIVE] Relayed ${relayOutcome.relayed.length} validated tool call(s): ${relayOutcome.relayed
                    .map((r) => r.actionType)
                    .join(', ')}`
                );
              }
              if (relayOutcome.blocked.length > 0) {
                console.warn(
                  `[ZONI-LIVE] Blocked ${relayOutcome.blocked.length} disallowed tool call(s): ${relayOutcome.blocked
                    .map((b) => b.name)
                    .join(', ')}`
                );
              }
            }

            // 2. Real-time Spoken Input Audio Transcription (separate interim vs final)
            const finalUserText = String(
              message.serverContent?.inputTranscription?.text ||
                message.inputTranscription?.text ||
                ''
            ).trim();
            const interimUserText = String(
              message.serverContent?.interimInputTranscription?.text ||
                message.interimInputTranscription?.text ||
                ''
            ).trim();

            const userTranscription = finalUserText || interimUserText;
            const isFinalTranscript = Boolean(finalUserText);

            if (userTranscription) {
              sendToClient({
                type: 'user_transcript',
                text: userTranscription,
                isFinal: isFinalTranscript,
                turnId: userSpeechTurnId,
              });

              if (!parseSmartSocketVoiceCommand(userTranscription)) {
                if (isFlashlightOnCommand(userTranscription)) {
                  sendToClient({ type: 'flashlight', enable: true });
                } else if (isFlashlightOffCommand(userTranscription)) {
                  sendToClient({ type: 'flashlight', enable: false });
                }
              }
            }

            // 3. Audio chunks from modelTurn
            const parts = message.serverContent?.modelTurn?.parts;
            if (Array.isArray(parts)) {
              for (const part of parts) {
                if (part?.inlineData?.data) {
                  sendToClient({
                    type: 'audio',
                    audio: part.inlineData.data,
                    turnId: currentTurnId,
                  });
                }
              }
            }

            // 4. Output audio transcription (primary text for AUDIO modality) & modelTurn text parts
            const outTranscriptionText =
              message.serverContent?.outputTranscription?.text ||
              message.outputTranscription?.text ||
              '';

            if (outTranscriptionText) {
              sendToClient({
                type: 'output_transcript',
                text: outTranscriptionText,
                turnId: currentTurnId,
              });
              if (outTranscriptionText.includes('[ACTION:FLASHLIGHT:ON]')) {
                sendToClient({ type: 'flashlight', enable: true });
              } else if (outTranscriptionText.includes('[ACTION:FLASHLIGHT:OFF]')) {
                sendToClient({ type: 'flashlight', enable: false });
              }
            }

            // Also check direct text parts if modelTurn includes non-thought text
            const textPart = Array.isArray(parts)
              ? parts
                  .filter((p: any) => p?.text && !p?.thought)
                  .map((p: any) => p.text)
                  .filter(Boolean)
                  .join(' ')
              : '';

            if (textPart && textPart !== outTranscriptionText) {
              sendToClient({
                type: 'text',
                text: textPart,
                turnId: currentTurnId,
              });
              if (textPart.includes('[ACTION:FLASHLIGHT:ON]')) {
                sendToClient({ type: 'flashlight', enable: true });
              } else if (textPart.includes('[ACTION:FLASHLIGHT:OFF]')) {
                sendToClient({ type: 'flashlight', enable: false });
              }
            }

            if (message.serverContent?.interrupted) {
              const interruptedTurn = currentTurnId;
              currentTurnId += 1;
              userSpeechTurnId += 1;
              sendToClient({ type: 'interrupted', turnId: interruptedTurn });
            }

            if (message.serverContent?.turnComplete) {
              const completedTurn = currentTurnId;
              currentTurnId += 1;
              userSpeechTurnId += 1;
              sendToClient({ type: 'turnComplete', turnId: completedTurn });
            }
          },
          onclose: (closeEvt?: any) => {
            const closeCode = typeof closeEvt?.code === 'number' ? closeEvt.code : undefined;
            const rawReason = typeof closeEvt?.reason === 'string' ? closeEvt.reason.trim() : '';
            const closeReason = rawReason
              ? sanitizeErrorMessage(rawReason, '')
              : closeCode === 1000
              ? 'Normal closure'
              : '';
            const wasClientAlive = isAlive;
            upstreamClosed = true;
            liveSession = null;
            toolRelay.dispose('upstream_closed');
            if (!wasClientAlive && closeCode === 1000) {
              return;
            }
            console.log(
              `[ZONI-LIVE] Upstream Gemini Live session closed (code=${closeCode ?? 'unknown'}${
                closeReason ? `, reason=${closeReason}` : ''
              })`
            );
            sendToClient({
              type: 'session_closed',
              code: closeCode ? String(closeCode) : 'UPSTREAM_CLOSED',
              reason: closeReason || 'Upstream Gemini Live session closed.',
              retryable: closeCode !== 1008 && closeCode !== 4001 && closeCode !== 4003,
            });
            // Proactively close client WebSocket with 1012 so client never stays stuck on a zombie socket
            if (wasClientAlive && clientWs.readyState === WebSocket.OPEN) {
              setTimeout(() => {
                if (clientWs.readyState === WebSocket.OPEN) {
                  try {
                    clientWs.close(1012, 'Upstream Gemini Live session closed');
                  } catch {
                    // ignore
                  }
                }
              }, 50);
            }
          },
          onerror: (err: any) => {
            const cleanErr = sanitizeErrorMessage(err);
            console.warn('[ZONI-LIVE] Gemini Live session notice:', cleanErr);
            sendToClient({
              type: 'error',
              code: 'UPSTREAM_LIVE_ERROR',
              retryable: true,
              message: cleanErr,
            });
          },
        },
      });
    };

    let sessionResumed = false;
    const connectFreshWithVadFallback = async () => {
      try {
        return await connectWithHandle(undefined, true);
      } catch (vadErr) {
        const msg = sanitizeErrorMessage(vadErr);
        if (/realtimeInputConfig|automaticActivityDetection|invalid argument|unknown name/i.test(msg)) {
          console.warn('[ZONI-LIVE] Upstream rejected realtimeInputConfig; retrying without fast VAD:', msg);
          return await connectWithHandle(undefined, false);
        }
        throw vadErr;
      }
    };
    if (requestedHandle) {
      try {
        liveSession = await connectWithHandle(requestedHandle, true);
        sessionResumed = true;
      } catch (resumeErr) {
        console.warn(
          'Session resumption handle expired or rejected, starting fresh Live session:',
          sanitizeErrorMessage(resumeErr)
        );
        liveSession = await connectFreshWithVadFallback();
        sessionResumed = false;
      }
    } else {
      liveSession = await connectFreshWithVadFallback();
    }

    if (!isAlive) {
      if (liveSession && typeof liveSession.close === 'function') {
        liveSession.close();
      }
      return;
    }

    sendToClient({
      type: 'connected',
      resumed: sessionResumed,
      liveToolCallingSupported: true,
      declaredToolsCount: ZONI_ASSISTANT_TOOLS.length,
      message: sessionResumed
        ? 'Zoni Live Link resumed with existing session handle.'
        : 'Zoni Live Link established with full native tool calling.',
    });
    console.log(`[ZONI-LIVE] Gemini Live handshake succeeded (resumed=${sessionResumed})`);

    // Flush any client messages queued during handshake
    while (pendingClientMessages.length > 0) {
      const nextRaw = pendingClientMessages.shift();
      if (nextRaw) {
        handleIncomingClientPayload(nextRaw);
      }
    }
  } catch (err: any) {
    const mapped = mapGeminiError(err);
    liveInitFailed = true;
    liveInitErrorMsg = mapped.message;
    liveInitErrorCode = mapped.code;
    pendingClientMessages.length = 0;
    console.warn(`[ZONI-LIVE] Initialization failed (${mapped.code}):`, mapped.message);
    sendToClient({
      type: 'live_init_failed',
      code: mapped.code,
      retryable: mapped.retryable,
      message: mapped.message || 'Could not connect to Gemini Live.',
    });
  }
});

// Setup Vite middleware in dev or static files in production
let viteDevServer: { close: () => Promise<void> } | null = null;

const setupFrontend = async () => {
  if (!IS_PRODUCTION) {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : undefined,
        watch: hmrDisabled ? null : undefined,
      },
      appType: 'spa',
    });
    viteDevServer = vite;
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }
};

const shutdown = async () => {
  try {
    wss.close();
    if (viteDevServer) {
      await viteDevServer.close();
    }
  } catch {
    // ignore cleanup errors
  }
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

setupFrontend()
  .then(() => {
    server.listen(PORT, HOST, () => {
      console.log(`[ZONI-JARVIS] Server listening on http://${HOST}:${PORT}`);
      console.log(
        `[ZONI-JARVIS] Diagnostics: GET /api/status | POST /api/chat | WS /live | GEMINI_API_KEY=${
          isGeminiConfigured() ? 'CONFIGURED' : 'MISSING (set server-side GEMINI_API_KEY)'
        }`
      );
    });
  })
  .catch((err) => {
    console.error('[ZONI-JARVIS] Failed to start server:', sanitizeErrorMessage(err));
    process.exit(1);
  });
