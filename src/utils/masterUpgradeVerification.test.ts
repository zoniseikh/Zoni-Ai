import test from 'node:test';
import assert from 'node:assert/strict';

import { formatPhoneNumberForSpeech } from './numberNormalizer';
import {
  buildSevereWeatherAlerts,
  decodeWmoWeatherCode,
  formatWeatherVoiceReply,
  parseWeatherVoiceQuery,
  type LiveWeatherReport,
} from './weatherService';
import { validateGeminiToolCall } from './assistantActionRegistry';
import { buildApiUrl, buildServerApiUrl, buildServerLiveWsUrl } from './apiConfig';
import { buildZoniSystemInstruction } from './geminiDirectClient';

test('Phone Number Speech Rule strips +91 and never pronounces plus nine one while keeping digits clean', () => {
  const stored = '+91 98301 23456';
  const enSpoken = formatPhoneNumberForSpeech(stored, 'en-US');
  const bnSpoken = formatPhoneNumberForSpeech(stored, 'bn-BD');
  const hiSpoken = formatPhoneNumberForSpeech(stored, 'hi-IN');

  assert.equal(stored, '+91 98301 23456');
  assert.doesNotMatch(enSpoken, /\+91|plus\s*nine\s*one|plus\s*91/i);
  assert.match(enSpoken, /98301 23456/);
  assert.doesNotMatch(bnSpoken, /\+91|৯১/);
  assert.match(bnSpoken, /৯৮৩০১ ২৩৪৫৬/);
  assert.doesNotMatch(hiSpoken, /\+91/);
  assert.match(hiSpoken, /98301 23456/);

  const noPrefix = formatPhoneNumberForSpeech('+919876543210', 'en-US', false);
  assert.equal(noPrefix, '98765 43210');
});

test('Weather voice query parser detects Bengali, Hindi, and English scopes and cities accurately', () => {
  const bnToday = parseWeatherVoiceQuery('আজকের আবহাওয়া কেমন কলকাতা?');
  assert.equal(bnToday.isWeatherQuery, true);
  assert.equal(bnToday.scope, 'today');

  const enTomorrow = parseWeatherVoiceQuery("What is tomorrow's weather in Dhaka?");
  assert.equal(enTomorrow.isWeatherQuery, true);
  assert.equal(enTomorrow.scope, 'tomorrow');
  assert.equal(enTomorrow.city?.toLowerCase(), 'dhaka');

  const enWeek = parseWeatherVoiceQuery('Show 7 day weather forecast for Kolkata');
  assert.equal(enWeek.isWeatherQuery, true);
  assert.equal(enWeek.scope, 'seven_days');
  assert.equal(enWeek.city?.toLowerCase(), 'kolkata');

  const bnUmbrella = parseWeatherVoiceQuery('আজ কি ছাতা নিয়ে বের হবো?');
  assert.equal(bnUmbrella.isWeatherQuery, true);
  assert.equal(bnUmbrella.scope, 'umbrella');

  const nonWeather = parseWeatherVoiceQuery('Open YouTube and play Arijit Singh');
  assert.equal(nonWeather.isWeatherQuery, false);
});

test('Weather WMO decoder, severe thunderstorm alert builder, and localized voice formatter work cleanly', () => {
  const storm = decodeWmoWeatherCode(95);
  assert.equal(storm.severe, true);
  assert.equal(storm.rainy, true);

  const sampleReport: LiveWeatherReport = {
    locationName: 'Kolkata',
    latitude: 22.5726,
    longitude: 88.3639,
    timezone: 'Asia/Kolkata',
    fetchedAtIso: '2026-12-06T00:00:00Z',
    source: 'open-meteo',
    current: {
      temperatureC: 31,
      apparentTempC: 35,
      humidityPct: 78,
      windSpeedKmh: 28,
      rainProbabilityPct: 85,
      weatherCode: 95,
      conditionEn: storm.en,
      conditionBn: storm.bn,
      conditionHi: storm.hi,
    },
    daily: [
      {
        date: '2026-12-06',
        weatherCode: 95,
        conditionEn: storm.en,
        conditionBn: storm.bn,
        conditionHi: storm.hi,
        tempMaxC: 33,
        tempMinC: 25,
        rainProbabilityPct: 85,
        precipitationMm: 22,
        windMaxKmh: 45,
        isSevere: true,
      },
      {
        date: '2026-12-07',
        weatherCode: 2,
        conditionEn: 'Partly cloudy',
        conditionBn: 'আংশিক মেঘলা',
        conditionHi: 'आंशिक रूप से बादल',
        tempMaxC: 32,
        tempMinC: 24,
        rainProbabilityPct: 20,
        precipitationMm: 1,
        windMaxKmh: 16,
        isSevere: false,
      },
    ],
    alerts: [],
  };

  const alertsEn = buildSevereWeatherAlerts(
    sampleReport.current.weatherCode,
    sampleReport.current.windSpeedKmh,
    sampleReport.current.temperatureC,
    sampleReport.daily[0],
    'en-US'
  );
  assert.ok(alertsEn.length >= 1);
  assert.match(alertsEn[0], /Thunderstorm/i);
  sampleReport.alerts = alertsEn;

  const umbrellaBn = formatWeatherVoiceReply(sampleReport, 'umbrella', 'bn-BD');
  assert.match(umbrellaBn, /ছাতা/);
  assert.match(umbrellaBn, /85%/);

  const tomorrowEn = formatWeatherVoiceReply(sampleReport, 'tomorrow', 'en-US');
  assert.match(tomorrowEn, /Tomorrow in Kolkata/i);
  assert.match(tomorrowEn, /20%/);
});

test('Assistant tool registry validates all 5 new tools and enforces confirmation on destructive WhatsApp deletes', () => {
  const deleteMsg = validateGeminiToolCall('whatsapp_delete_message', {
    target_message: 'hello test',
    delete_scope: 'delete_for_me',
  });
  assert.equal(deleteMsg.valid, true);
  assert.equal(deleteMsg.request?.requiresConfirmation, true);

  const deleteChat = validateGeminiToolCall('whatsapp_delete_chat', {
    contact_name: 'Rahul',
  });
  assert.equal(deleteChat.valid, true);
  assert.equal(deleteChat.request?.requiresConfirmation, true);

  const screenshot = validateGeminiToolCall('capture_screenshot', {
    save_to_gallery: true,
  });
  assert.equal(screenshot.valid, true);
  assert.equal(screenshot.request?.requiresConfirmation, false);

  const analyze = validateGeminiToolCall('analyze_screen', {
    question: 'Where is the Settings button?',
  });
  assert.equal(analyze.valid, true);

  const weather = validateGeminiToolCall('get_weather', {
    city: 'Kolkata',
    scope: 'week',
  });
  assert.equal(weather.valid, true);
});

test('Strict Answer Mode propagates to Live WebSocket URL, buildApiUrl alias, and Direct Gemini system instruction', () => {
  assert.equal(buildApiUrl('/api/weather'), buildServerApiUrl('/api/weather'));

  const wsStrictOn = buildServerLiveWsUrl({
    mode: 'jarvis_gf',
    lang: 'bn-BD',
    strictAnswer: true,
  });
  assert.match(wsStrictOn, /strictAnswer=true/);

  const wsStrictOff = buildServerLiveWsUrl({
    mode: 'romantic',
    lang: 'en-US',
    strictAnswer: false,
  });
  assert.match(wsStrictOff, /strictAnswer=false/);

  const instructionOn = buildZoniSystemInstruction('jarvis_gf', 'Boss', undefined, 'en-US', undefined, true);
  assert.match(instructionOn, /STRICT ANSWER MODE/i);
  assert.match(instructionOn, /NEVER say "\+91"/i);

  const instructionOff = buildZoniSystemInstruction('romantic', 'Boss', undefined, 'en-US', undefined, false);
  assert.match(instructionOff, /DETAILED CONVERSATIONAL MODE/i);
});
