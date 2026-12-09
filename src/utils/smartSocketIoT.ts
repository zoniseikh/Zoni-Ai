/**
 * Zoni AI — Smart Light Socket / IoT Control Architecture (Shared TypeScript Contract).
 *
 * Strictly separates:
 *   A. Android phone hardware flashlight (`flashlight_control` -> FlashlightController.kt)
 *   B. External Smart Wi-Fi / LAN / Hub Light Sockets & Plugs (`smart_socket_control`,
 *      `smart_socket_status`, `smart_socket_discover`)
 *
 * Guarantees:
 * - Never assumes a user's socket brand or invents fake device IDs.
 * - Never pretends a socket is connected or toggled when provider credentials/hub URL are missing.
 * - Supports Bengali, English, and Hindi room/socket commands with multi-device & room resolution.
 * - Requires real post-command state verification (`verified: true`) before reporting success.
 */

export type SmartSocketProviderId =
  | 'unconfigured'
  | 'home_assistant'
  | 'sonoff_ewelink'
  | 'tuya_smartlife'
  | 'tplink_tapo'
  | 'mqtt'
  | 'matter';

export type SmartSocketPowerState = 'on' | 'off' | 'unknown' | 'unreachable';

export interface SmartSocketProviderMetadata {
  id: SmartSocketProviderId;
  displayName: string;
  transport: 'rest_lan_or_cloud' | 'lan_diy_rest' | 'cloud_openapi' | 'lan_protocol' | 'mqtt_broker' | 'matter_bridge' | 'none';
  supportsDirectHttpControl: boolean;
  supportsDiscovery: boolean;
  requiredFields: string[];
  setupSummary: string;
}

export const SMART_SOCKET_PROVIDERS: readonly SmartSocketProviderMetadata[] = [
  {
    id: 'home_assistant',
    displayName: 'Home Assistant',
    transport: 'rest_lan_or_cloud',
    supportsDirectHttpControl: true,
    supportsDiscovery: true,
    requiredFields: ['baseUrl', 'accessToken'],
    setupSummary: 'Requires your Home Assistant URL (e.g., http://192.168.1.50:8123) and a Long-Lived Access Token.',
  },
  {
    id: 'sonoff_ewelink',
    displayName: 'Sonoff / eWeLink (DIY LAN)',
    transport: 'lan_diy_rest',
    supportsDirectHttpControl: true,
    supportsDiscovery: false,
    requiredFields: ['deviceHost'],
    setupSummary: 'Requires a Sonoff DIY LAN device host/IP (port 8081) on the same local network, or a Home Assistant / eWeLink bridge.',
  },
  {
    id: 'tuya_smartlife',
    displayName: 'Tuya / Smart Life Cloud',
    transport: 'cloud_openapi',
    supportsDirectHttpControl: true,
    supportsDiscovery: true,
    requiredFields: ['region', 'accessId', 'accessSecret'],
    setupSummary: 'Requires Tuya IoT Platform Cloud Project Access ID, Access Secret, and API Region (in, us, eu, cn).',
  },
  {
    id: 'tplink_tapo',
    displayName: 'TP-Link Tapo',
    transport: 'lan_protocol',
    supportsDirectHttpControl: false,
    supportsDiscovery: false,
    requiredFields: ['bridgeUrl', 'accessToken'],
    setupSummary: 'TP-Link Tapo KLAP local authentication requires a local Tapo/Home Assistant bridge URL or official Tapo LAN bridge.',
  },
  {
    id: 'mqtt',
    displayName: 'MQTT Smart Relay / Tasmota',
    transport: 'mqtt_broker',
    supportsDirectHttpControl: false,
    supportsDiscovery: false,
    requiredFields: ['brokerUrl', 'commandTopicPrefix'],
    setupSummary: 'Requires an MQTT broker URL (mqtt:// or wss://) and an active MQTT bridge/HTTP gateway (e.g., Tasmota HTTP or Home Assistant).',
  },
  {
    id: 'matter',
    displayName: 'Matter Smart Plug / Light',
    transport: 'matter_bridge',
    supportsDirectHttpControl: false,
    supportsDiscovery: false,
    requiredFields: ['commissionBridge'],
    setupSummary: 'Matter devices require commissioning through Android Google Home / Matter Fabric or a Home Assistant Matter Server bridge.',
  },
] as const;

export interface SmartSocketDevice {
  id: string;
  name: string;
  room: string;
  aliases: string[];
  provider: SmartSocketProviderId;
  entityType: 'switch' | 'light' | 'socket';
  /** Provider-specific identifier (e.g. Home Assistant entity_id, Tuya device_id, Sonoff IP:8081). */
  externalId: string;
  /** Optional LAN host for DIY devices (e.g. http://192.168.1.44:8081). */
  deviceHost?: string;
  powerState: SmartSocketPowerState;
  reachable: boolean;
  lastVerifiedAtMs: number;
}

export interface SmartSocketConfigPublicView {
  provider: SmartSocketProviderId;
  configured: boolean;
  baseUrl: string;
  region: string;
  accessIdMasked: string;
  tokenConfigured: boolean;
  missingRequirements: string[];
  devices: SmartSocketDevice[];
  lastError: string;
  updatedAtMs: number;
}

export interface SmartSocketConfigInput {
  provider: SmartSocketProviderId;
  baseUrl?: string;
  accessToken?: string;
  region?: 'in' | 'us' | 'eu' | 'cn' | string;
  accessId?: string;
  accessSecret?: string;
  brokerUrl?: string;
  devices?: Array<{
    id?: string;
    name: string;
    room: string;
    aliases?: string[];
    entityType?: 'switch' | 'light' | 'socket';
    externalId: string;
    deviceHost?: string;
  }>;
}

export interface SmartSocketDeviceOutcome {
  deviceId: string;
  name: string;
  room: string;
  externalId: string;
  requestedAction: 'on' | 'off' | 'status';
  success: boolean;
  verified: boolean;
  actualState: SmartSocketPowerState;
  attempts: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface SmartSocketExecutionResult {
  success: boolean;
  verified: boolean;
  status:
    | 'executed_verified'
    | 'partial_failure'
    | 'not_configured'
    | 'provider_unsupported_direct'
    | 'device_not_found'
    | 'verification_failed'
    | 'connection_failed'
    | 'invalid_request';
  provider: SmartSocketProviderId;
  action: 'on' | 'off' | 'status' | 'discover';
  message: string;
  missingRequirements: string[];
  outcomes: SmartSocketDeviceOutcome[];
  devices?: SmartSocketDevice[];
}

export interface ParsedSmartSocketCommand {
  tool: 'smart_socket_control' | 'smart_socket_status' | 'smart_socket_discover';
  action: 'on' | 'off' | 'status' | 'discover';
  target: string;
  room: string;
  allDevices: boolean;
  rawInput: string;
}

const ROOM_SYNONYM_MAP: Record<string, string[]> = {
  bedroom: ['bedroom', 'bed room', 'বেডরুম', 'বেডরুমের', 'শোবার ঘর', 'শোবার ঘরের', 'बेडरूम'],
  kitchen: ['kitchen', 'রান্নাঘর', 'রান্নাঘরের', 'কিচেন', 'কিচেনের', 'রসুইঘর', 'रसोई', 'किचन'],
  living_room: ['living room', 'drawing room', 'hall', 'ড্রইংরুম', 'ড্রইংরুমের', 'লিভিং রুম', 'বসার ঘর', 'হলরুম', 'लिविंग रूम', 'हॉल'],
  study_room: ['study room', 'office', 'desk', 'পড়ার ঘর', 'পড়ার ঘর', 'অফিস', 'স্টাডি রুম', 'स्टडी रूम'],
  bathroom: ['bathroom', 'washroom', 'বাথরুম', 'বাথরুমের', 'টয়লেট', 'बाथरूम'],
  balcony: ['balcony', 'veranda', 'বারান্দা', 'বারান্দার', 'बालकनी'],
  my_room: ['my room', 'room', 'আমার ঘর', 'আমার ঘরের', 'আমার রুম', 'আমার রুমের', 'ঘর', 'ঘরের', 'রুম', 'রুমের', 'मेरा कमरा', 'कमरे'],
};

const PHONE_FLASHLIGHT_EXCLUSION_REGEX =
  /(?:ফ্ল্যাশ\s*লাইট|ফ্লাস\s*লাইট|টর্চ|টরচ|মোবাইলের\s*লাইট|ফোনের\s*লাইট|phone\s*light|mobile\s*light|flashlight|torch|फ़्लैशलाइट|टॉर्च)/i;

const ALL_DEVICES_REGEX =
  /(?:সব\s*(?:গুলো\s*)?(?:স্মার্ট\s*)?(?:লাইট|বাতি|সকেট|প্লাগ|সুইচ)|সকল\s*(?:স্মার্ট\s*)?(?:লাইট|সকেট)|all\s+(?:the\s+)?(?:smart\s+)?(?:lights?|sockets?|plugs?|switches?)|every\s+(?:smart\s+)?(?:light|socket|plug)|सभी\s*(?:स्मार्ट\s*)?(?:लाइट|बल्ब|सॉकेट|प्लग)|सारी\s*लाइट)/i;

const SMART_SOCKET_NOUN_REGEX =
  /(?:সকেট|সকেটটা|সকেটের|প্লাগ|প্লাগটা|স্মার্ট\s*প্লাগ|স্মার্ট\s*সকেট|স্মার্ট\s*লাইট|বাতি|বাতিটা|বাল্ব|বাল্বটা|সুইচ|লাইট|লাইটটা|light|lights|bulb|lamp|socket|sockets|smart\s+plug|smart\s+socket|plug|plugs|switch|लाइट|बल्ब|सॉकेट|प्लग|स्विच)/i;

const ROOM_CONTEXT_REGEX =
  /(?:আমার\s*ঘর|ঘরের|ঘরটা|রুমের|আমার\s*রুম|বেডরুম|বেডরুমের|শোবার\s*ঘর|রান্নাঘর|রান্নাঘরের|কিচেন|ড্রইংরুম|লিভিং\s*রুম|বসার\s*ঘর|পড়ার\s*ঘর|পড়ার\s*ঘর|বাথরুম|বারান্দা|অফিস|হলরুম|bedroom|kitchen|living\s+room|drawing\s+room|study\s+room|bathroom|balcony|hall|my\s+room|room\s+light|office\s+light|बेडरूम|रसोई|किचन|कमरे|हॉल)/i;

const TURN_ON_REGEX =
  /(?:অন\s*করো|অন\s*কর|অন\s*করে\s*দাও|চালু\s*করো|চালু\s*কর|চালু\s*করে\s*দাও|জ্বালাও|জ্বালিয়ে\s*দাও|জ্বালিয়ে\s*দাও|দাও\s*অন|turn\s+on|switch\s+on|power\s+on|enable|\bon\b|ऑन\s*करो|चालू\s*करो|जलाओ|जला\s*दो)/i;

const TURN_OFF_REGEX =
  /(?:অফ\s*করো|অফ\s*কর|অফ\s*করে\s*দাও|বন্ধ\s*করো|বন্ধ\s*কর|বন্ধ\s*করে\s*দাও|নিভিয়ে\s*দাও|নিভিয়ে\s*দাও|নেভাও|turn\s+off|switch\s+off|power\s+off|shut\s+off|disable|\boff\b|ऑफ\s*करो|बंद\s*करो|बंद\s*कर\s*दो|बुझाओ)/i;

const STATUS_QUERY_REGEX =
  /(?:অবস্থা\s*কী|স্ট্যাটাস|কি\s*অবস্থা|কী\s*অবস্থা|অন\s*আছে\s*না\s*অফ|চালু\s*আছে\s*কি|খোলা\s*আছে\s*কি|status|state|is\s+(?:the\s+)?(?:light|socket|plug)|are\s+(?:the\s+)?(?:lights|sockets|plugs)|check\s+(?:all\s+)?(?:sockets?|lights?|plugs?)|स्थिति|हालत|स्टेटस)/i;

const DISCOVER_REGEX =
  /(?:সকেট\s*খুঁজো|ডিভাইস\s*খুঁজো|স্মার্ট\s*ডিভাইস\s*খুঁজো|discover\s+(?:smart\s+)?(?:sockets?|devices?|lights?|plugs?)|scan\s+(?:smart\s+)?(?:sockets?|devices?))/i;

/**
 * Normalizes a room label into a canonical key (e.g. "বেডরুমের" -> "bedroom").
 */
export function normalizeRoomKey(raw: string): string {
  const clean = String(raw || '').normalize('NFC').trim().toLowerCase();
  if (!clean) return '';
  for (const [canonical, synonyms] of Object.entries(ROOM_SYNONYM_MAP)) {
    for (const syn of synonyms) {
      if (clean === syn || clean.includes(syn)) {
        return canonical;
      }
    }
  }
  return clean
    .replace(/(?:ের|টা|টি|গুলো|র)$/u, '')
    .replace(/\s+/g, '_')
    .trim();
}

/**
 * Strictly parses Bengali, English, and Hindi Smart Socket / Room Light voice commands.
 * NEVER intercepts phone flashlight/torch commands (`FlashlightController` remains untouched).
 */
export function parseSmartSocketVoiceCommand(rawText: string): ParsedSmartSocketCommand | null {
  const cleaned = String(rawText || '').normalize('NFC').trim();
  if (!cleaned) return null;

  // Hard separation: phone torch/flashlight ALWAYS belongs to FlashlightController
  if (PHONE_FLASHLIGHT_EXCLUSION_REGEX.test(cleaned)) {
    return null;
  }

  if (DISCOVER_REGEX.test(cleaned)) {
    return {
      tool: 'smart_socket_discover',
      action: 'discover',
      target: 'all',
      room: '',
      allDevices: true,
      rawInput: cleaned,
    };
  }

  const hasSocketNoun = SMART_SOCKET_NOUN_REGEX.test(cleaned);
  if (!hasSocketNoun) {
    return null;
  }

  const isExplicitSocketWord = /(?:সকেট|প্লাগ|স্মার্ট\s*প্লাগ|স্মার্ট\s*সকেট|স্মার্ট\s*লাইট|বাতি|বাল্ব|সুইচ|socket|plug|smart\s+light|bulb|lamp|switch|सॉकेट|प्लग|बल्ब)/i.test(
    cleaned
  );
  const hasRoomContext = ROOM_CONTEXT_REGEX.test(cleaned);
  const isAll = ALL_DEVICES_REGEX.test(cleaned);

  // Bare "লাইট অন করো" / "turn on light" without room, "all", or socket/bulb noun stays with phone flashlight
  if (!isExplicitSocketWord && !hasRoomContext && !isAll) {
    return null;
  }

  const detectedRoom = extractRoomFromCommand(cleaned);

  if (STATUS_QUERY_REGEX.test(cleaned)) {
    return {
      tool: 'smart_socket_status',
      action: 'status',
      target: isAll ? 'all' : detectedRoom || cleaned,
      room: isAll ? '' : detectedRoom,
      allDevices: isAll || !detectedRoom,
      rawInput: cleaned,
    };
  }

  const wantsOff = TURN_OFF_REGEX.test(cleaned);
  const wantsOn = TURN_ON_REGEX.test(cleaned);

  if (!wantsOn && !wantsOff) {
    return null;
  }

  // Prefer OFF when both appear (e.g. "অন আছে কি বন্ধ করো")
  const action: 'on' | 'off' = wantsOff ? 'off' : 'on';
  return {
    tool: 'smart_socket_control',
    action,
    target: isAll ? 'all' : detectedRoom || cleaned,
    room: isAll ? '' : detectedRoom,
    allDevices: isAll,
    rawInput: cleaned,
  };
}

function extractRoomFromCommand(cleaned: string): string {
  const lower = cleaned.toLowerCase();
  // Check specific rooms before generic "my_room" so "বেডরুম" isn't shadowed by "রুম"
  const orderedRooms: Array<[string, string[]]> = [
    ['bedroom', ROOM_SYNONYM_MAP.bedroom],
    ['kitchen', ROOM_SYNONYM_MAP.kitchen],
    ['living_room', ROOM_SYNONYM_MAP.living_room],
    ['study_room', ROOM_SYNONYM_MAP.study_room],
    ['bathroom', ROOM_SYNONYM_MAP.bathroom],
    ['balcony', ROOM_SYNONYM_MAP.balcony],
    ['my_room', ROOM_SYNONYM_MAP.my_room],
  ];
  for (const [canonical, synonyms] of orderedRooms) {
    for (const syn of synonyms) {
      if (lower.includes(syn)) {
        return canonical;
      }
    }
  }
  return '';
}

/**
 * Matches a spoken target/room query against the user's actually configured SmartSocketDevices.
 * Never invents devices when none exist.
 */
export function resolveSmartSocketTargets(
  devices: readonly SmartSocketDevice[],
  query: { target?: string; room?: string; allDevices?: boolean }
): SmartSocketDevice[] {
  if (!devices.length) return [];
  if (query.allDevices || query.target?.trim().toLowerCase() === 'all') {
    return [...devices];
  }

  const rawTarget = (query.target || '').normalize('NFC').trim().toLowerCase();
  const roomKey = normalizeRoomKey(query.room || query.target || '');

  // 1. Direct ID or externalId match
  if (rawTarget) {
    const exactId = devices.filter(
      (d) =>
        d.id.toLowerCase() === rawTarget ||
        d.externalId.toLowerCase() === rawTarget ||
        d.name.toLowerCase() === rawTarget
    );
    if (exactId.length > 0) return exactId;
  }

  // 2. Alias / name substring match
  if (rawTarget) {
    const aliasHits = devices.filter((d) => {
      const candidates = [d.name, d.room, ...d.aliases].map((s) => s.normalize('NFC').trim().toLowerCase());
      return candidates.some((c) => c && (c === rawTarget || rawTarget.includes(c) || c.includes(rawTarget)));
    });
    if (aliasHits.length > 0) return aliasHits;
  }

  // 3. Canonical room match
  if (roomKey) {
    const roomHits = devices.filter((d) => {
      const devRoom = normalizeRoomKey(d.room);
      if (devRoom === roomKey) return true;
      return d.aliases.some((a) => normalizeRoomKey(a) === roomKey);
    });
    if (roomHits.length > 0) return roomHits;

    // If user said "আমার ঘরের লাইট" ("my_room") and there is exactly 1 configured light/socket
    // or a primary bedroom device, match safely only when unambiguous.
    if (roomKey === 'my_room') {
      const bedroomHits = devices.filter((d) => normalizeRoomKey(d.room) === 'bedroom');
      if (bedroomHits.length > 0) return bedroomHits;
      if (devices.length === 1) return [devices[0]];
    }
  }

  return [];
}

/**
 * Validates provider configuration honestly and lists exact missing requirements.
 */
export function evaluateSmartSocketConfigRequirements(config: {
  provider: SmartSocketProviderId;
  baseUrl?: string;
  tokenConfigured?: boolean;
  region?: string;
  accessId?: string;
  accessSecretConfigured?: boolean;
  brokerUrl?: string;
  devices?: readonly SmartSocketDevice[];
}): { configured: boolean; missingRequirements: string[] } {
  const missing: string[] = [];
  switch (config.provider) {
    case 'unconfigured':
      missing.push('Select a Smart Socket provider (Home Assistant, Sonoff DIY LAN, Tuya/Smart Life, Tapo, MQTT, or Matter) in Settings.');
      break;
    case 'home_assistant':
      if (!config.baseUrl?.trim()) missing.push('Home Assistant URL (e.g., http://192.168.1.50:8123)');
      if (!config.tokenConfigured) missing.push('Home Assistant Long-Lived Access Token');
      break;
    case 'sonoff_ewelink':
      if (!config.baseUrl?.trim() && !(config.devices || []).some((d) => d.deviceHost?.trim())) {
        missing.push('At least one Sonoff DIY LAN device host/IP (e.g., http://192.168.1.44:8081)');
      }
      break;
    case 'tuya_smartlife':
      if (!config.region?.trim()) missing.push('Tuya API region (in, us, eu, or cn)');
      if (!config.accessId?.trim()) missing.push('Tuya Cloud Access ID');
      if (!config.accessSecretConfigured) missing.push('Tuya Cloud Access Secret');
      break;
    case 'tplink_tapo':
      if (!config.baseUrl?.trim()) missing.push('Local TP-Link Tapo / Home Assistant bridge URL');
      if (!config.tokenConfigured) missing.push('Tapo bridge authentication token');
      break;
    case 'mqtt':
      if (!config.brokerUrl?.trim() && !config.baseUrl?.trim()) {
        missing.push('MQTT broker URL or HTTP-to-MQTT bridge URL');
      }
      break;
    case 'matter':
      if (!config.baseUrl?.trim()) {
        missing.push('Home Assistant Matter Server bridge URL or Android Google Home Matter commissioning');
      }
      break;
  }

  return {
    configured: config.provider !== 'unconfigured' && missing.length === 0,
    missingRequirements: missing,
  };
}

/**
 * Formats an honest localized (Bengali / Hindi / English) response strictly reflecting
 * verified device outcomes — NEVER claims success if unconfigured, unreachable, or unverified.
 */
export function formatSmartSocketOutcome(
  result: SmartSocketExecutionResult,
  lang: string = 'bn-BD',
  affectionName: string = 'Boss'
): string {
  const name = affectionName || 'Boss';

  if (result.status === 'not_configured') {
    const reqs = result.missingRequirements.join('; ');
    if (lang === 'bn-BD') {
      return `${name}, স্মার্ট সকেট এখনো কনফিগার করা হয়নি। সেটিংস থেকে আপনার স্মার্ট সকেট প্রোভাইডার ও তথ্য যোগ করুন (${reqs || 'প্রোভাইডার ও ক্রেডেনশিয়াল প্রয়োজন'})।`;
    }
    if (lang === 'hi-IN') {
      return `${name}, स्मार्ट सॉकेट अभी कॉन्फ़िगर नहीं है। कृपया सेटिंग्स में प्रोवाइडर और विवरण जोड़ें (${reqs || 'प्रोवाइडर आवश्यक'})।`;
    }
    return `${name}, your Smart Socket provider is not configured yet. Please set it up in Settings (${reqs || 'provider credentials required'}).`;
  }

  if (result.status === 'provider_unsupported_direct') {
    if (lang === 'bn-BD') {
      return `${name}, নির্বাচিত স্মার্ট সকেট প্রোভাইডারটি (${result.provider}) সরাসরি সংযুক্ত নয়: ${result.message}`;
    }
    return `${name}, the selected smart socket provider (${result.provider}) requires its bridge setup: ${result.message}`;
  }

  if (result.status === 'device_not_found') {
    if (lang === 'bn-BD') {
      return `${name}, এই নামে কোনো কনফিগার করা স্মার্ট সকেট বা লাইট খুঁজে পাওয়া যায়নি। সেটিংসে আপনার রুম ও সকেট যুক্ত করুন।`;
    }
    if (lang === 'hi-IN') {
      return `${name}, इस नाम का कोई कॉन्फ़िगर किया गया स्मार्ट सॉकेट नहीं मिला। कृपया सेटिंग्स में डिवाइस जोड़ें।`;
    }
    return `${name}, I could not find a matching configured smart socket. Please add or discover your devices in Settings.`;
  }

  if (result.action === 'status') {
    if (!result.outcomes.length) {
      return result.message;
    }
    const parts = result.outcomes.map((o) => {
      if (lang === 'bn-BD') {
        const st = o.actualState === 'on' ? 'অন' : o.actualState === 'off' ? 'অফ' : 'সংযোগহীন';
        return `${o.name}: ${st}`;
      }
      return `${o.name}: ${o.actualState.toUpperCase()}`;
    });
    if (lang === 'bn-BD') {
      return `${name}, স্মার্ট সকেটের বর্তমান অবস্থা — ${parts.join(', ')}।`;
    }
    if (lang === 'hi-IN') {
      return `${name}, स्मार्ट सॉकेट की स्थिति — ${parts.join(', ')}।`;
    }
    return `${name}, current smart socket status — ${parts.join(', ')}.`;
  }

  if (result.success && result.verified) {
    const names = result.outcomes.map((o) => o.name).join(', ');
    if (lang === 'bn-BD') {
      const verb = result.action === 'on' ? 'অন করা হয়েছে এবং যাচাই সম্পন্ন হয়েছে' : 'বন্ধ করা হয়েছে এবং যাচাই সম্পন্ন হয়েছে';
      return `${name}, ${names} সফলভাবে ${verb}।`;
    }
    if (lang === 'hi-IN') {
      const verb = result.action === 'on' ? 'ऑन कर दिया गया और सत्यापित हो गया' : 'बंद कर दिया गया और सत्यापित हो गया';
      return `${name}, ${names} सफलतापूर्वक ${verb}।`;
    }
    return `${name}, ${names} turned ${result.action.toUpperCase()} and verified.`;
  }

  const failed = result.outcomes.filter((o) => !o.success || !o.verified);
  const reason = failed.map((f) => `${f.name}: ${f.errorMessage || f.actualState}`).join('; ') || result.message;
  if (lang === 'bn-BD') {
    return `${name}, স্মার্ট সকেট কন্ট্রোল যাচাই করা যায়নি (${reason})। সংযোগ ও ডিভাইস পরীক্ষা করুন।`;
  }
  if (lang === 'hi-IN') {
    return `${name}, स्मार्ट सॉकेट की स्थिति सत्यापित नहीं हो सकी (${reason})।`;
  }
  return `${name}, could not verify the smart socket change (${reason}).`;
}
