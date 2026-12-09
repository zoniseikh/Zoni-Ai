import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSmartSocketConfigRequirements,
  formatSmartSocketOutcome,
  parseSmartSocketVoiceCommand,
  resolveSmartSocketTargets,
  type SmartSocketDevice,
} from './smartSocketIoT';
import { buildEnhancedLocalTaskPlan } from './localCommandRouter';
import { validateGeminiToolCall } from './assistantActionRegistry';
import {
  SlidingWindowRateLimiter,
  isOriginAllowed,
  maskSecretValue,
  redactSecretsFromText,
  timingSafeTokenEquals,
  validateSmartHomeEndpointUrl,
  verifyRequestAuth,
} from '../../server/security';
import { SmartSocketManager, signTuyaOpenApiV2 } from '../../server/smartSocketService';
import {
  isPlaceholderSecret,
  resolveSmartSocketProviderFromEnv,
  validateBackendEnvironment,
} from '../../server/envConfig';

test('Smart Socket parser handles Bengali, English, and Hindi room/socket commands accurately', () => {
  const bnOn = parseSmartSocketVoiceCommand('আমার ঘরের লাইট অন করো');
  assert.ok(bnOn);
  assert.equal(bnOn.tool, 'smart_socket_control');
  assert.equal(bnOn.action, 'on');
  assert.equal(bnOn.room, 'my_room');
  assert.equal(bnOn.allDevices, false);

  const bnOff = parseSmartSocketVoiceCommand('বেডরুমের বাতি বন্ধ করো');
  assert.ok(bnOff);
  assert.equal(bnOff.tool, 'smart_socket_control');
  assert.equal(bnOff.action, 'off');
  assert.equal(bnOff.room, 'bedroom');

  const enOn = parseSmartSocketVoiceCommand('Turn on bedroom light');
  assert.ok(enOn);
  assert.equal(enOn.tool, 'smart_socket_control');
  assert.equal(enOn.action, 'on');
  assert.equal(enOn.room, 'bedroom');

  const enAllOff = parseSmartSocketVoiceCommand('Turn off all smart sockets');
  assert.ok(enAllOff);
  assert.equal(enAllOff.tool, 'smart_socket_control');
  assert.equal(enAllOff.action, 'off');
  assert.equal(enAllOff.allDevices, true);

  const hiOn = parseSmartSocketVoiceCommand('बेडरूम लाइट चालू करो');
  assert.ok(hiOn);
  assert.equal(hiOn.tool, 'smart_socket_control');
  assert.equal(hiOn.action, 'on');

  const statusCmd = parseSmartSocketVoiceCommand('রুমের লাইট এর অবস্থা কী');
  assert.ok(statusCmd);
  assert.equal(statusCmd.tool, 'smart_socket_status');

  const discoverCmd = parseSmartSocketVoiceCommand('discover smart sockets');
  assert.ok(discoverCmd);
  assert.equal(discoverCmd.tool, 'smart_socket_discover');
});

test('Phone flashlight commands stay strictly separated from Smart Light Socket IoT commands', () => {
  assert.equal(parseSmartSocketVoiceCommand('টর্চ জ্বালাও'), null);
  assert.equal(parseSmartSocketVoiceCommand('ফোনের ফ্ল্যাশলাইট অন করো'), null);
  assert.equal(parseSmartSocketVoiceCommand('Turn on flashlight'), null);
  assert.equal(parseSmartSocketVoiceCommand('Turn off phone torch'), null);
  assert.equal(parseSmartSocketVoiceCommand('লাইট অন করো'), null);

  const torchPlan = buildEnhancedLocalTaskPlan('ফোনের ফ্ল্যাশলাইট অন করো');
  assert.ok(torchPlan);
  assert.equal(torchPlan.steps[0]?.tool, 'flashlight');

  const roomLightPlan = buildEnhancedLocalTaskPlan('আমার ঘরের লাইট অন করো');
  assert.ok(roomLightPlan);
  assert.equal(roomLightPlan.steps[0]?.tool, 'smart_socket_control');
  assert.equal(roomLightPlan.steps[0]?.args.action, 'on');
});

test('Smart Socket target resolver matches rooms, Bengali aliases, and all-device requests', () => {
  const devices: SmartSocketDevice[] = [
    {
      id: 'dev_bed',
      name: 'Bedroom Main Light',
      room: 'bedroom',
      aliases: ['বেডরুম', 'শোবার ঘর'],
      provider: 'home_assistant',
      entityType: 'light',
      externalId: 'light.bedroom_main',
      powerState: 'off',
      reachable: true,
      lastVerifiedAtMs: 0,
    },
    {
      id: 'dev_kit',
      name: 'Kitchen Smart Plug',
      room: 'kitchen',
      aliases: ['রান্নাঘর'],
      provider: 'home_assistant',
      entityType: 'switch',
      externalId: 'switch.kitchen_plug',
      powerState: 'off',
      reachable: true,
      lastVerifiedAtMs: 0,
    },
  ];

  const bed = resolveSmartSocketTargets(devices, { target: 'bedroom', room: 'bedroom' });
  assert.equal(bed.length, 1);
  assert.equal(bed[0].id, 'dev_bed');

  const myRoom = resolveSmartSocketTargets(devices, { target: 'my_room', room: 'my_room' });
  assert.equal(myRoom.length, 1);
  assert.equal(myRoom[0].id, 'dev_bed');

  const all = resolveSmartSocketTargets(devices, { allDevices: true });
  assert.equal(all.length, 2);
});

test('Smart Socket config requirements honestly report unconfigured, incomplete, and bridge-only setups', () => {
  const unconf = evaluateSmartSocketConfigRequirements({
    provider: 'unconfigured',
    baseUrl: '',
    tokenConfigured: false,
    region: 'in',
    accessId: '',
    accessSecretConfigured: false,
    brokerUrl: '',
    devices: [],
  });
  assert.equal(unconf.configured, false);
  assert.ok(unconf.missingRequirements.length > 0);

  const tapo = evaluateSmartSocketConfigRequirements({
    provider: 'tplink_tapo',
    baseUrl: '',
    tokenConfigured: false,
    region: 'in',
    accessId: '',
    accessSecretConfigured: false,
    brokerUrl: '',
    devices: [],
  });
  assert.equal(tapo.configured, false);
  assert.ok(tapo.missingRequirements.some((r) => r.toLowerCase().includes('bridge')));
});

test('SmartSocketManager verifies real Home Assistant ON/OFF state and never fabricates success', async () => {
  // 1. Unconfigured manager MUST return honest not_configured
  const unconfigured = new SmartSocketManager(async () => {
    throw new Error('fetch should not be called when unconfigured');
  });
  const unconfRes = await unconfigured.controlSockets({ action: 'on', room: 'bedroom' });
  assert.equal(unconfRes.success, false);
  assert.equal(unconfRes.verified, false);
  assert.equal(unconfRes.status, 'not_configured');
  const bnReply = formatSmartSocketOutcome(unconfRes, 'bn-BD', 'Boss');
  assert.ok(bnReply.includes('Settings') || bnReply.includes('কনফিগার'));

  // 2. Configured Home Assistant with verified post-action state
  let currentLightState = 'off';
  const mockHaFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (url.endsWith('/api/states') && method === 'GET') {
      return new Response(
        JSON.stringify([
          {
            entity_id: 'light.bedroom_main',
            state: currentLightState,
            attributes: { friendly_name: 'Bedroom Main Light' },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/api/services/light/turn_on') && method === 'POST') {
      currentLightState = 'on';
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/api/states/light.bedroom_main') && method === 'GET') {
      return new Response(
        JSON.stringify({
          entity_id: 'light.bedroom_main',
          state: currentLightState,
          attributes: { friendly_name: 'Bedroom Main Light' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  const haManager = new SmartSocketManager(mockHaFetch);
  const cfgRes = haManager.updateConfig({
    provider: 'home_assistant',
    baseUrl: 'http://192.168.1.50:8123',
    accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.token',
  });
  assert.equal(cfgRes.ok, true);

  const discRes = await haManager.discoverDevices();
  assert.equal(discRes.success, true);
  assert.equal(discRes.verified, true);
  assert.equal(discRes.devices?.length, 1);

  const onRes = await haManager.controlSockets({ action: 'on', room: 'bedroom' });
  assert.equal(onRes.success, true);
  assert.equal(onRes.verified, true);
  assert.equal(onRes.outcomes[0]?.actualState, 'on');

  // 3. Post-action verification mismatch (hub reports still OFF even after HTTP 200) -> MUST fail honestly
  const lyingHubFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (url.endsWith('/api/services/light/turn_on') && method === 'POST') {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.endsWith('/api/states/light.bedroom_main') && method === 'GET') {
      return new Response(
        JSON.stringify({
          entity_id: 'light.bedroom_main',
          state: 'off',
          attributes: { friendly_name: 'Bedroom Main Light' },
        }),
        { status: 200 }
      );
    }
    return new Response('Not Found', { status: 404 });
  };
  const mismatchMgr = new SmartSocketManager(lyingHubFetch);
  mismatchMgr.updateConfig({
    provider: 'home_assistant',
    baseUrl: 'http://192.168.1.50:8123',
    accessToken: 'valid-token-123456',
    devices: [
      {
        name: 'Bedroom Main Light',
        room: 'bedroom',
        entityType: 'light',
        externalId: 'light.bedroom_main',
      },
    ],
  });
  const mismatchRes = await mismatchMgr.controlSockets({ action: 'on', room: 'bedroom' });
  assert.equal(mismatchRes.success, false);
  assert.equal(mismatchRes.verified, false);
});

test('SmartSocketManager Sonoff DIY LAN adapter verifies switch state via /zeroconf/info', async () => {
  let switchState = 'off';
  const mockSonoffFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/zeroconf/switch')) {
      switchState = 'on';
      return new Response(JSON.stringify({ error: 0 }), { status: 200 });
    }
    if (url.endsWith('/zeroconf/info')) {
      return new Response(JSON.stringify({ error: 0, data: { switch: switchState } }), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };

  const sonoffMgr = new SmartSocketManager(mockSonoffFetch);
  sonoffMgr.updateConfig({
    provider: 'sonoff_ewelink',
    baseUrl: 'http://192.168.1.60:8081',
    devices: [
      {
        name: 'Bedroom Socket',
        room: 'bedroom',
        entityType: 'socket',
        externalId: '1000abcdef',
        deviceHost: 'http://192.168.1.60:8081',
      },
    ],
  });

  const res = await sonoffMgr.controlSockets({ action: 'on', room: 'bedroom' });
  assert.equal(res.success, true);
  assert.equal(res.verified, true);
  assert.equal(res.outcomes[0]?.actualState, 'on');
});

test('Tuya OpenAPI v2.0 HMAC-SHA256 signer produces deterministic uppercase hex signature', () => {
  const sigA = signTuyaOpenApiV2({
    accessId: 'testAccessId',
    accessSecret: 'testSecret',
    method: 'GET',
    pathAndQuery: '/v1.0/token?grant_type=1',
    body: '',
    timestampMs: '1700000000000',
    nonce: 'fixed-nonce-001',
  });
  const sigB = signTuyaOpenApiV2({
    accessId: 'testAccessId',
    accessSecret: 'testSecret',
    method: 'GET',
    pathAndQuery: '/v1.0/token?grant_type=1',
    body: '',
    timestampMs: '1700000000000',
    nonce: 'fixed-nonce-001',
  });
  assert.equal(sigA.sign, sigB.sign);
  assert.match(sigA.sign, /^[A-F0-9]{64}$/);
});

test('Backend security hardening: rate limiting, CORS origin check, auth token, URL safety, redaction, allowlist', () => {
  // 1. Sliding window rate limiter
  const limiter = new SlidingWindowRateLimiter({ windowMs: 1000, maxRequests: 2 });
  assert.equal(limiter.check('client_1', 100).allowed, true);
  assert.equal(limiter.check('client_1', 200).allowed, true);
  const blocked = limiter.check('client_1', 300);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
  // Window expiry re-allows
  assert.equal(limiter.check('client_1', 1200).allowed, true);

  // 2. Origin validation (same-host & localhost allowed, arbitrary third-party blocked)
  assert.equal(isOriginAllowed(undefined, 'localhost:3000'), true);
  assert.equal(isOriginAllowed('http://localhost:3000', 'localhost:3000'), true);
  assert.equal(isOriginAllowed('https://evil.example.net', 'zoni.example.com'), false);

  // 3. Timing-safe token check & Bearer auth enforcement
  assert.equal(timingSafeTokenEquals('secret-token-123', 'secret-token-123'), true);
  assert.equal(timingSafeTokenEquals('secret-token-123', 'secret-token-124'), false);
  const prevToken = process.env.ZONI_API_TOKEN;
  try {
    process.env.ZONI_API_TOKEN = 'zoni-test-server-secret-token';
    assert.equal(verifyRequestAuth({ headers: {} }).authorized, false);
    assert.equal(
      verifyRequestAuth({ headers: { authorization: 'Bearer wrong-token' } }).authorized,
      false
    );
    assert.equal(
      verifyRequestAuth({ headers: { authorization: 'Bearer zoni-test-server-secret-token' } })
        .authorized,
      true
    );
  } finally {
    if (prevToken === undefined) delete process.env.ZONI_API_TOKEN;
    else process.env.ZONI_API_TOKEN = prevToken;
  }

  // 4. Smart home endpoint URL validation blocks loopback/metadata/file schemes while allowing LAN hubs when opted in
  assert.equal(validateSmartHomeEndpointUrl('http://169.254.169.254/latest/meta-data', { allowLanHubs: true }).valid, false);
  assert.equal(validateSmartHomeEndpointUrl('http://metadata.google.internal/computeMetadata', { allowLanHubs: true }).valid, false);
  assert.equal(validateSmartHomeEndpointUrl('http://127.0.0.1:8123', { allowLanHubs: true }).valid, false);
  assert.equal(validateSmartHomeEndpointUrl('file:///etc/passwd', { allowLanHubs: true }).valid, false);
  assert.equal(validateSmartHomeEndpointUrl('http://admin:pass@192.168.1.50:8123', { allowLanHubs: true }).valid, false);
  assert.equal(validateSmartHomeEndpointUrl('http://192.168.1.50:8123/').valid, false);
  const lanOk = validateSmartHomeEndpointUrl('http://192.168.1.50:8123/', { allowLanHubs: true });
  assert.equal(lanOk.valid, true);
  assert.equal(lanOk.normalizedUrl, 'http://192.168.1.50:8123');

  // 5. Secret redaction & masking
  const leaked = 'Failed with key AIzaSyB1234567890abcdefghijkLMNOPQRST and Bearer supersecretjwt1234567890';
  const redacted = redactSecretsFromText(leaked);
  assert.ok(!redacted.includes('AIzaSyB1234567890'));
  assert.ok(!redacted.includes('supersecretjwt1234567890'));
  const masked = maskSecretValue('abcdefghijklmnop');
  assert.ok(masked.includes('••••'));
  assert.ok(!masked.includes('efghijkl'));

  // 6. Strict allowlist enforcement for new IoT tools & rejection of arbitrary actions
  const validIoT = validateGeminiToolCall('smart_socket_control', {
    action: 'on',
    room: 'bedroom',
  });
  assert.equal(validIoT.valid, true);
  assert.equal(validIoT.request?.actionType, 'smart_socket_control');

  const rejectedArbitrary = validateGeminiToolCall('run_shell_command', { cmd: 'rm -rf /' });
  assert.equal(rejectedArbitrary.valid, false);
  assert.ok(rejectedArbitrary.blockedReason);

  // 7. Android WebViewAssetLoader origin is allowed by default
  assert.equal(isOriginAllowed('https://appassets.androidplatform.net', 'zoni.example.com'), true);
});

test('Smart Socket provider selector never requires Home Assistant, Tuya, and MQTT simultaneously', () => {
  // 1. Disabled / none requires zero IoT variables
  const noneRes = resolveSmartSocketProviderFromEnv({ ZONI_SMART_SOCKET_PROVIDER: 'none' });
  assert.equal(noneRes.selectedProvider, 'unconfigured');
  assert.equal(noneRes.errors.length, 0);

  // 2. Home Assistant ONLY succeeds without Tuya or MQTT variables
  const haOnly = resolveSmartSocketProviderFromEnv({
    ZONI_SMART_SOCKET_PROVIDER: 'home_assistant',
    ZONI_HA_URL: 'http://192.168.1.50:8123',
    ZONI_HA_TOKEN: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.real-ha-token',
  });
  assert.equal(haOnly.selectedProvider, 'home_assistant');
  assert.equal(haOnly.configuredFromEnv, true);
  assert.equal(haOnly.errors.length, 0);
  assert.equal(haOnly.baseUrl, 'http://192.168.1.50:8123');

  // 3. Tuya ONLY succeeds without Home Assistant or MQTT variables
  const tuyaOnly = resolveSmartSocketProviderFromEnv({
    ZONI_SMART_SOCKET_PROVIDER: 'tuya_smartlife',
    ZONI_TUYA_ACCESS_ID: 'tuya_client_id_real_123',
    ZONI_TUYA_ACCESS_SECRET: 'tuya_client_secret_real_987654',
    ZONI_TUYA_REGION: 'in',
  });
  assert.equal(tuyaOnly.selectedProvider, 'tuya_smartlife');
  assert.equal(tuyaOnly.configuredFromEnv, true);
  assert.equal(tuyaOnly.errors.length, 0);
  assert.equal(tuyaOnly.region, 'in');

  // 4. Sonoff DIY ONLY succeeds without HA/Tuya/MQTT
  const sonoffOnly = resolveSmartSocketProviderFromEnv({
    ZONI_SMART_SOCKET_PROVIDER: 'sonoff_ewelink',
    ZONI_SONOFF_LAN_URL: 'http://192.168.1.60:8081',
  });
  assert.equal(sonoffOnly.selectedProvider, 'sonoff_ewelink');
  assert.equal(sonoffOnly.configuredFromEnv, true);
  assert.equal(sonoffOnly.errors.length, 0);

  // 5. Auto mode detects single configured provider cleanly
  const autoHa = resolveSmartSocketProviderFromEnv({
    ZONI_HA_URL: 'http://192.168.1.50:8123',
    ZONI_HA_TOKEN: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.real-ha-token',
  });
  assert.equal(autoHa.selectedProvider, 'home_assistant');
  assert.equal(autoHa.errors.length, 0);

  // 6. Auto mode fails cleanly when multiple providers are configured simultaneously without explicit selection
  const multiConflict = resolveSmartSocketProviderFromEnv({
    ZONI_HA_URL: 'http://192.168.1.50:8123',
    ZONI_HA_TOKEN: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.real-ha-token',
    ZONI_TUYA_ACCESS_ID: 'tuya_client_id_real_123',
    ZONI_TUYA_ACCESS_SECRET: 'tuya_client_secret_real_987654',
  });
  assert.ok(multiConflict.errors.some((msg) => msg.includes('ZONI_SMART_SOCKET_PROVIDER')));

  // 7. Missing required field for explicitly selected provider fails with clear error
  const haMissingToken = resolveSmartSocketProviderFromEnv({
    ZONI_SMART_SOCKET_PROVIDER: 'home_assistant',
    ZONI_HA_URL: 'http://192.168.1.50:8123',
  });
  assert.ok(haMissingToken.errors.some((msg) => msg.includes('ZONI_HA_TOKEN')));
});

test('Pre-start backend environment validator catches placeholders, invalid origins, and malformed tokens', () => {
  // Valid minimal local dev environment passes cleanly
  const devValid = validateBackendEnvironment({
    NODE_ENV: 'development',
    PORT: '3000',
    ZONI_SMART_SOCKET_PROVIDER: 'none',
  });
  assert.equal(devValid.ok, true);
  assert.equal(devValid.errors.length, 0);
  assert.equal(devValid.apiAuthEnabled, false);

  // Placeholder secret detection works
  assert.equal(isPlaceholderSecret('YOUR_SERVER_SIDE_GEMINI_API_KEY'), true);
  assert.equal(isPlaceholderSecret('CHANGE_ME_SECRET_123456'), true);
  assert.equal(isPlaceholderSecret('AIzaSyRealLookingKey1234567890abcdef'), false);

  // Rejects placeholder GEMINI_API_KEY, short ZONI_API_TOKEN, and wildcard ALLOWED_ORIGINS
  const invalidEnv = validateBackendEnvironment({
    GEMINI_API_KEY: 'YOUR_SERVER_SIDE_GEMINI_API_KEY',
    ZONI_API_TOKEN: 'short',
    ALLOWED_ORIGINS: '*',
    PORT: '99999',
  });
  assert.equal(invalidEnv.ok, false);
  assert.ok(invalidEnv.errors.some((e) => e.variable === 'GEMINI_API_KEY'));
  assert.ok(invalidEnv.errors.some((e) => e.variable === 'ZONI_API_TOKEN'));
  assert.ok(invalidEnv.errors.some((e) => e.variable === 'ALLOWED_ORIGINS'));
  assert.ok(invalidEnv.errors.some((e) => e.variable === 'PORT'));

  // Valid production env with real-format GEMINI_API_KEY + ZONI_API_TOKEN + single provider passes
  const prodValid = validateBackendEnvironment({
    NODE_ENV: 'production',
    PORT: '8080',
    APP_URL: 'https://zoni-ai.example.run.app',
    GEMINI_API_KEY: 'AIzaSyProdRealFormatKey1234567890abcdef',
    ZONI_API_TOKEN: 'prod_strong_random_secret_token_32chars',
    ZONI_SMART_SOCKET_PROVIDER: 'tuya_smartlife',
    ZONI_TUYA_ACCESS_ID: 'tuya_prod_client_id_888',
    ZONI_TUYA_ACCESS_SECRET: 'tuya_prod_secret_999888777',
    ZONI_TUYA_REGION: 'in',
  });
  assert.equal(prodValid.ok, true);
  assert.equal(prodValid.apiAuthEnabled, true);
  assert.equal(prodValid.geminiConfigured, true);
  assert.equal(prodValid.smartSocket.selectedProvider, 'tuya_smartlife');
});
