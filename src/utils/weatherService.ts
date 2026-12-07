/**
 * Real-Time Live Weather Intelligence for ZONI AI — JARVIS MK-IX.
 *
 * Uses Open-Meteo (real-time live meteorological API, no API key required, zero fabricated forecasts).
 * Supports:
 * - Current temperature, feels-like, condition, humidity, wind speed, rain probability
 * - Tomorrow forecast & full 7-day forecast (daily max/min, rain probability, condition)
 * - Thunderstorm & severe weather alerts (WMO codes 95, 96, 99 + heavy rain/storm wind checks)
 * - Bengali, Hindi, and English voice query parsing & concise Strict-Answer summaries
 */

export type WeatherIntentScope = 'today' | 'tomorrow' | 'seven_days' | 'temperature' | 'umbrella';

export interface ParsedWeatherQuery {
  isWeatherQuery: boolean;
  scope: WeatherIntentScope;
  city?: string;
}

export interface WeatherDayForecast {
  date: string;
  weatherCode: number;
  conditionEn: string;
  conditionBn: string;
  conditionHi: string;
  tempMaxC: number;
  tempMinC: number;
  rainProbabilityPct: number;
  precipitationMm: number;
  windMaxKmh: number;
  isSevere: boolean;
}

export interface LiveWeatherReport {
  locationName: string;
  latitude: number;
  longitude: number;
  timezone: string;
  fetchedAtIso: string;
  source: 'open-meteo';
  current: {
    temperatureC: number;
    apparentTempC: number;
    humidityPct: number;
    windSpeedKmh: number;
    rainProbabilityPct: number;
    weatherCode: number;
    conditionEn: string;
    conditionBn: string;
    conditionHi: string;
  };
  daily: WeatherDayForecast[];
  alerts: string[];
}

interface WmoDescriptor {
  en: string;
  bn: string;
  hi: string;
  severe?: boolean;
  rainy?: boolean;
}

export function decodeWmoWeatherCode(code: number): WmoDescriptor {
  switch (code) {
    case 0:
      return { en: 'Clear sky', bn: 'পরিষ্কার আকাশ', hi: 'साफ़ आसमान' };
    case 1:
      return { en: 'Mainly clear', bn: 'প্রধানত পরিষ্কার', hi: 'मुख्यतः साफ़' };
    case 2:
      return { en: 'Partly cloudy', bn: 'আংশিক মেঘলা', hi: 'आंशिक रूप से बादल' };
    case 3:
      return { en: 'Overcast', bn: 'মেঘাচ্ছন্ন', hi: 'घने बादल' };
    case 45:
    case 48:
      return { en: 'Foggy', bn: 'কুয়াশাচ্ছন্ন', hi: 'कोहरा' };
    case 51:
    case 53:
    case 55:
      return { en: 'Drizzle', bn: 'গুঁড়ি গুঁড়ি বৃষ্টি', hi: 'बूंदाबांदी', rainy: true };
    case 61:
    case 63:
      return { en: 'Rain', bn: 'বৃষ্টি', hi: 'बारिश', rainy: true };
    case 65:
      return { en: 'Heavy rain', bn: 'ভারী বৃষ্টি', hi: 'भारी बारिश', rainy: true, severe: true };
    case 71:
    case 73:
    case 75:
    case 77:
      return { en: 'Snowfall', bn: 'তুষারপাত', hi: 'बर्फबारी', severe: code === 75 };
    case 80:
    case 81:
      return { en: 'Rain showers', bn: 'হালকা থেকে মাঝারি বৃষ্টির ঝাপটা', hi: 'बौछारें', rainy: true };
    case 82:
      return { en: 'Violent rain showers', bn: 'প্রবল বৃষ্টিপাত', hi: 'तेज़ बारिश की बौछारें', rainy: true, severe: true };
    case 95:
      return { en: 'Thunderstorm', bn: 'বজ্রসহ ঝড়বৃষ্টি', hi: 'आंधी-तूफान और बिजली', rainy: true, severe: true };
    case 96:
    case 99:
      return { en: 'Thunderstorm with hail', bn: 'শিলাবৃষ্টিসহ তীব্র বজ্রঝড়', hi: 'ओलों के साथ तेज़ तूफान', rainy: true, severe: true };
    default:
      return { en: 'Cloudy', bn: 'মেঘলা', hi: 'बादल छाए हुए' };
  }
}

const WEATHER_KEYWORDS_REGEX =
  /(?:\b(?:weather|forecast|temperature|temp|rain|raining|umbrella|humidity|wind|thunderstorm|storm|climate)\b|আবহাওয়া|আবহাওয়া|বৃষ্টি|তাপমাত্রা|ছাতা|ঝড়|ঝড়|গরম|ঠান্ডা|मौसम|बारिश|तापमान|छाता|तूफान)/i;

export function parseWeatherVoiceQuery(rawText: string): ParsedWeatherQuery {
  const clean = String(rawText || '').trim();
  if (!clean || !WEATHER_KEYWORDS_REGEX.test(clean)) {
    return { isWeatherQuery: false, scope: 'today' };
  }

  // Determine scope
  let scope: WeatherIntentScope = 'today';
  if (/(?:7\s*day|seven\s*day|week|সাত\s*দিন|৭\s*দিন|আগামী\s*সপ্তাহ|सात\s*दिन|सप्ताह)/i.test(clean)) {
    scope = 'seven_days';
  } else if (/(?:tomorrow|আগামীকাল|কালকের|কাল\s+বৃষ্টি|कल\s+बारिश|कल\s+का\s+मौसम)/i.test(clean)) {
    scope = 'tomorrow';
  } else if (/(?:umbrella|ছাতা|छाता|বৃষ্টি\s*হবে|will\s+it\s+rain|बारिश\s*होगी)/i.test(clean)) {
    scope = 'umbrella';
  } else if (/(?:temperature|temp|how\s+hot|how\s+cold|তাপমাত্রা|কত\s*ডিগ্রি|तापमान)/i.test(clean)) {
    scope = 'temperature';
  }

  // Optional city extraction (e.g., "weather in Kolkata", "ঢাকার আবহাওয়া", "Delhi weather")
  let city: string | undefined;
  const inMatch = clean.match(/\b(?:in|at|for)\s+([a-zA-Z\u0980-\u09FF\u0900-\u097F\s]{2,32}?)(?:\s+(?:today|tomorrow|weather|forecast)|[?.!।]|$)/i);
  if (inMatch?.[1]) {
    const candidate = inMatch[1].trim();
    if (!/^(?:my|the|today|tomorrow|next|seven|7)$/i.test(candidate)) {
      city = candidate;
    }
  } else {
    const bnCityMatch = clean.match(/^([\u0980-\u09FF]{2,20})(?:-?এর|ের)\s+(?:আবহাওয়া|আবহাওয়া|তাপমাত্রা|বৃষ্টি)/);
    if (bnCityMatch?.[1] && !/^(?:আজক|আগামীকাল|কালক|সাত\s*দিন)/.test(bnCityMatch[1])) {
      city = bnCityMatch[1].trim();
    }
  }

  return { isWeatherQuery: true, scope, city };
}

export function buildSevereWeatherAlerts(
  currentCode: number,
  currentWindKmh: number,
  currentTempC: number,
  today: WeatherDayForecast | undefined,
  lang: string = 'bn-BD'
): string[] {
  const alerts: string[] = [];
  const isBn = lang.toLowerCase().startsWith('bn');
  const isHi = lang.toLowerCase().startsWith('hi');

  if (currentCode >= 95 || (today && today.weatherCode >= 95)) {
    alerts.push(
      isBn
        ? 'বজ্রঝড়ের সতর্কতা: আজ বজ্রপাত ও ঝড়বৃষ্টির সম্ভাবনা রয়েছে।'
        : isHi
        ? 'तूफान अलर्ट: आज आंधी और बिजली गिरने की संभावना है।'
        : 'Thunderstorm Alert: Thunderstorm activity forecasted today.'
    );
  }
  if (currentWindKmh >= 45 || (today && today.windMaxKmh >= 50)) {
    alerts.push(
      isBn
        ? 'দমকা হাওয়ার সতর্কতা: বাতাসের গতিবেগ বেশি থাকতে পারে।'
        : isHi
        ? 'तेज़ हवा की चेतावनी: आज तेज़ हवाएं चल सकती हैं।'
        : 'High Wind Alert: Strong wind gusts expected.'
    );
  }
  if (currentTempC >= 40 || (today && today.tempMaxC >= 41)) {
    alerts.push(
      isBn
        ? 'তীব্র তাপপ্রবাহ সতর্কতা: বাইরে বের হলে পর্যাপ্ত পানি পান করুন।'
        : isHi
        ? 'लू/गर्मी अलर्ट: अत्यधिक तापमान के कारण पानी पीते रहें।'
        : 'Extreme Heat Alert: Very high temperatures today; stay hydrated.'
    );
  }
  return alerts;
}

export function formatWeatherVoiceReply(
  report: LiveWeatherReport,
  scope: WeatherIntentScope,
  lang: string = 'bn-BD'
): string {
  const isBn = lang.toLowerCase().startsWith('bn');
  const isHi = lang.toLowerCase().startsWith('hi');
  const today = report.daily[0];
  const tomorrow = report.daily[1];
  const cur = report.current;
  const loc = report.locationName;

  const alertSuffix = report.alerts.length > 0 ? ` ${report.alerts[0]}` : '';

  if (scope === 'temperature') {
    const temp = Math.round(cur.temperatureC);
    const maxT = today ? Math.round(today.tempMaxC) : temp;
    const minT = today ? Math.round(today.tempMinC) : temp;
    if (isBn) return `${loc}-এ এখন তাপমাত্রা ${temp}°C (আজ সর্বোচ্চ ${maxT}°C, সর্বনিম্ন ${minT}°C)।`;
    if (isHi) return `${loc} में अभी तापमान ${temp}°C है (आज अधिकतम ${maxT}°C, न्यूनतम ${minT}°C)।`;
    return `Current temperature in ${loc} is ${temp}°C (high ${maxT}°C, low ${minT}°C).`;
  }

  if (scope === 'umbrella') {
    const rainPct = Math.max(cur.rainProbabilityPct, today?.rainProbabilityPct ?? 0);
    const needUmbrella = rainPct >= 40 || decodeWmoWeatherCode(cur.weatherCode).rainy;
    if (isBn) {
      return needUmbrella
        ? `হ্যাঁ, ছাতা নিয়ে বের হন। ${loc}-এ আজ বৃষ্টির সম্ভাবনা ${rainPct}% (${cur.conditionBn})।${alertSuffix}`
        : `সম্ভবত ছাতার দরকার নেই। ${loc}-এ আজ বৃষ্টির সম্ভাবনা মাত্র ${rainPct}% (${cur.conditionBn})।`;
    }
    if (isHi) {
      return needUmbrella
        ? `हाँ, छाता साथ रखें। ${loc} में आज बारिश की संभावना ${rainPct}% है (${cur.conditionHi})।${alertSuffix}`
        : `शायद छाते की ज़रूरत नहीं है। ${loc} में बारिश की संभावना ${rainPct}% है।`;
    }
    return needUmbrella
      ? `Yes, take an umbrella. Rain chance in ${loc} today is ${rainPct}% (${cur.conditionEn}).${alertSuffix}`
      : `Probably no umbrella needed. Rain chance in ${loc} today is ${rainPct}% (${cur.conditionEn}).`;
  }

  if (scope === 'tomorrow' && tomorrow) {
    const maxT = Math.round(tomorrow.tempMaxC);
    const minT = Math.round(tomorrow.tempMinC);
    if (isBn) {
      return `আগামীকাল ${loc}-এ ${tomorrow.conditionBn}, তাপমাত্রা ${minT}°C থেকে ${maxT}°C এবং বৃষ্টির সম্ভাবনা ${tomorrow.rainProbabilityPct}%।`;
    }
    if (isHi) {
      return `कल ${loc} में ${tomorrow.conditionHi}, तापमान ${minT}°C से ${maxT}°C और बारिश की संभावना ${tomorrow.rainProbabilityPct}% रहेगी।`;
    }
    return `Tomorrow in ${loc}: ${tomorrow.conditionEn}, ${minT}°C to ${maxT}°C, rain chance ${tomorrow.rainProbabilityPct}%.`;
  }

  if (scope === 'seven_days') {
    const days = report.daily.slice(0, 7);
    if (days.length === 0) {
      return isBn ? '৭ দিনের আবহাওয়ার তথ্য পাওয়া যায়নি।' : '7-day forecast data is unavailable right now.';
    }
    const maxWeek = Math.round(Math.max(...days.map((d) => d.tempMaxC)));
    const minWeek = Math.round(Math.min(...days.map((d) => d.tempMinC)));
    const rainyDays = days.filter((d) => d.rainProbabilityPct >= 45).length;
    const summaryLine = days
      .slice(0, 3)
      .map((d) => `${d.date.slice(5)}: ${Math.round(d.tempMinC)}–${Math.round(d.tempMaxC)}°C (${d.rainProbabilityPct}%)`)
      .join(', ');
    if (isBn) {
      return `${loc}-এর আগামী ৭ দিনের আবহাওয়া: তাপমাত্রা ${minWeek}°C থেকে ${maxWeek}°C, ${rainyDays} দিন বৃষ্টির সম্ভাবনা। পরবর্তী ৩ দিন: ${summaryLine}।${alertSuffix}`;
    }
    if (isHi) {
      return `${loc} का अगले 7 दिनों का मौसम: तापमान ${minWeek}°C से ${maxWeek}°C, ${rainyDays} दिन बारिश की संभावना। अगले 3 दिन: ${summaryLine}।${alertSuffix}`;
    }
    return `7-day forecast for ${loc}: ${minWeek}°C to ${maxWeek}°C, rain likely on ${rainyDays} day(s). Next 3 days: ${summaryLine}.${alertSuffix}`;
  }

  // Default: today
  const temp = Math.round(cur.temperatureC);
  const rainPct = Math.max(cur.rainProbabilityPct, today?.rainProbabilityPct ?? 0);
  if (isBn) {
    return `${loc}-এ এখন ${temp}°C, ${cur.conditionBn}। বৃষ্টির সম্ভাবনা ${rainPct}%, আর্দ্রতা ${cur.humidityPct}%, বাতাস ${Math.round(cur.windSpeedKmh)} কিমি/ঘণ্টা।${alertSuffix}`;
  }
  if (isHi) {
    return `${loc} में अभी ${temp}°C, ${cur.conditionHi} है। बारिश की संभावना ${rainPct}%, नमी ${cur.humidityPct}%, हवा ${Math.round(cur.windSpeedKmh)} किमी/घंटा।${alertSuffix}`;
  }
  return `${loc}: ${temp}°C, ${cur.conditionEn}. Rain chance ${rainPct}%, humidity ${cur.humidityPct}%, wind ${Math.round(cur.windSpeedKmh)} km/h.${alertSuffix}`;
}
