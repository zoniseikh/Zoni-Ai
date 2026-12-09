/**
 * Zoni AI — Pre-Start Backend Environment Validator & Smart Socket Provider Selector.
 *
 * Guarantees:
 * - Validates all backend environment variables BEFORE binding the HTTP/WebSocket port.
 * - Provides explicit single-provider selection for Smart Socket IoT (`ZONI_SMART_SOCKET_PROVIDER`)
 *   so Home Assistant, Tuya, Sonoff DIY, and MQTT credentials are NEVER required simultaneously.
 * - Rejects placeholder credentials (`YOUR_...`, `changeme`, `placeholder`, etc.) so fake config
 *   never silently passes validation.
 * - Never echoes or logs raw secret values in diagnostics or error messages.
 */

import type { SmartSocketProviderId } from '../src/utils/smartSocketIoT.ts';
import { validateSmartHomeEndpointUrl } from './security.ts';

export type SmartSocketProviderSelectionMode =
  | 'auto'
  | 'none'
  | SmartSocketProviderId;

export interface SmartSocketEnvResolution {
  requestedMode: string;
  selectedProvider: SmartSocketProviderId;
  detectedProvidersInEnv: SmartSocketProviderId[];
  baseUrl: string;
  accessToken: string;
  accessId: string;
  accessSecret: string;
  region: string;
  brokerUrl: string;
  configuredFromEnv: boolean;
  errors: string[];
  warnings: string[];
}

export interface EnvValidationIssue {
  variable: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface BackendEnvValidationReport {
  ok: boolean;
  nodeEnv: string;
  host: string;
  port: number;
  geminiConfigured: boolean;
  apiAuthEnabled: boolean;
  smartSocket: SmartSocketEnvResolution;
  errors: EnvValidationIssue[];
  warnings: EnvValidationIssue[];
}

const VALID_PROVIDER_MODES = new Set<string>([
  'auto',
  'none',
  'unconfigured',
  'home_assistant',
  'tuya_smartlife',
  'sonoff_ewelink',
  'tplink_tapo',
  'mqtt',
  'matter',
]);

const VALID_TUYA_REGIONS = new Set(['in', 'us', 'eu', 'cn']);
const GEMINI_KEY_REGEX = /^[A-Za-z0-9._\-~+=]{16,512}$/;
const PLACEHOLDER_PATTERNS = [
  /^your[_-]/i,
  /your_server_side_gemini_api_key/i,
  /^replace[_-]?me/i,
  /^change[_-]?me/i,
  /^placeholder/i,
  /^example/i,
  /^dummy/i,
  /^fake[_-]/i,
  /^todo/i,
  /^<.+>$/,
  /^xxx+$/i,
];

export function isPlaceholderSecret(raw: string | undefined): boolean {
  const clean = String(raw || '').trim();
  if (!clean) return false;
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(clean));
}

function validateMqttBrokerUrl(raw: string): { valid: boolean; normalizedUrl?: string; reason?: string } {
  const clean = raw.trim();
  if (!clean) return { valid: false, reason: 'ZONI_MQTT_BROKER_URL is empty.' };
  try {
    const parsed = new URL(clean);
    const proto = parsed.protocol.toLowerCase();
    if (proto !== 'mqtt:' && proto !== 'mqtts:' && proto !== 'ws:' && proto !== 'wss:') {
      return {
        valid: false,
        reason: 'ZONI_MQTT_BROKER_URL must use mqtt://, mqtts://, ws://, or wss://.',
      };
    }
    const host = parsed.hostname.toLowerCase();
    if (!host || host === '169.254.169.254' || host === 'metadata.google.internal') {
      return {
        valid: false,
        reason: `ZONI_MQTT_BROKER_URL points to a blocked host "${host}".`,
      };
    }
    return { valid: true, normalizedUrl: parsed.toString().replace(/\/+$/, '') };
  } catch {
    return { valid: false, reason: 'ZONI_MQTT_BROKER_URL is not a valid URL.' };
  }
}

/**
 * Resolves the single active Smart Socket provider from environment variables.
 * Never requires Home Assistant, Tuya, Sonoff, and MQTT credentials at the same time.
 */
export function resolveSmartSocketProviderFromEnv(
  env: Record<string, string | undefined> = process.env
): SmartSocketEnvResolution {
  const rawMode = (env.ZONI_SMART_SOCKET_PROVIDER || 'auto').trim().toLowerCase() || 'auto';
  const errors: string[] = [];
  const warnings: string[] = [];

  const haUrl = (env.ZONI_HA_URL || '').trim();
  const haToken = (env.ZONI_HA_TOKEN || '').trim();
  const tuyaId = (env.ZONI_TUYA_ACCESS_ID || '').trim();
  const tuyaSecret = (env.ZONI_TUYA_ACCESS_SECRET || '').trim();
  const tuyaRegionRaw = (env.ZONI_TUYA_REGION || '').trim().toLowerCase();
  const tuyaRegion = tuyaRegionRaw || 'in';
  const sonoffUrl = (env.ZONI_SONOFF_LAN_URL || '').trim();
  const mqttBrokerUrl = (env.ZONI_MQTT_BROKER_URL || '').trim();

  const detected: SmartSocketProviderId[] = [];
  if (haUrl || haToken) detected.push('home_assistant');
  if (tuyaId || tuyaSecret) detected.push('tuya_smartlife');
  if (sonoffUrl) detected.push('sonoff_ewelink');
  if (mqttBrokerUrl) detected.push('mqtt');

  if (!VALID_PROVIDER_MODES.has(rawMode)) {
    errors.push(
      `Invalid ZONI_SMART_SOCKET_PROVIDER="${rawMode}". Valid values: auto, none, home_assistant, tuya_smartlife, sonoff_ewelink, tplink_tapo, mqtt, matter.`
    );
    return {
      requestedMode: rawMode,
      selectedProvider: 'unconfigured',
      detectedProvidersInEnv: detected,
      baseUrl: '',
      accessToken: '',
      accessId: '',
      accessSecret: '',
      region: 'in',
      brokerUrl: '',
      configuredFromEnv: false,
      errors,
      warnings,
    };
  }

  let selectedProvider: SmartSocketProviderId = 'unconfigured';

  if (rawMode === 'none' || rawMode === 'unconfigured') {
    selectedProvider = 'unconfigured';
  } else if (rawMode === 'auto') {
    if (detected.length === 0) {
      selectedProvider = 'unconfigured';
    } else if (detected.length === 1) {
      selectedProvider = detected[0];
    } else {
      errors.push(
        `Multiple Smart Socket providers have environment variables set (${detected.join(', ')}). Set ZONI_SMART_SOCKET_PROVIDER explicitly to select one active provider.`
      );
      selectedProvider = 'unconfigured';
    }
  } else {
    selectedProvider = rawMode as SmartSocketProviderId;
  }

  let resolvedBaseUrl = '';
  let resolvedAccessToken = '';
  let resolvedAccessId = '';
  let resolvedAccessSecret = '';
  let resolvedRegion = 'in';
  let resolvedBrokerUrl = '';
  let configuredFromEnv = false;

  if (selectedProvider === 'home_assistant') {
    if (!haUrl) {
      errors.push('ZONI_HA_URL is required when ZONI_SMART_SOCKET_PROVIDER is home_assistant.');
    } else if (isPlaceholderSecret(haUrl)) {
      errors.push('ZONI_HA_URL contains a placeholder value. Set your real Home Assistant URL.');
    } else {
      const check = validateSmartHomeEndpointUrl(haUrl, { allowLanHubs: true });
      if (!check.valid || !check.normalizedUrl) {
        errors.push(`ZONI_HA_URL is invalid: ${check.reason}`);
      } else {
        resolvedBaseUrl = check.normalizedUrl;
      }
    }

    if (!haToken) {
      errors.push('ZONI_HA_TOKEN is required when ZONI_SMART_SOCKET_PROVIDER is home_assistant.');
    } else if (isPlaceholderSecret(haToken) || haToken.length < 12) {
      errors.push(
        'ZONI_HA_TOKEN looks like a placeholder or is too short. Use a real Home Assistant Long-Lived Access Token.'
      );
    } else {
      resolvedAccessToken = haToken;
    }

    configuredFromEnv = Boolean(resolvedBaseUrl && resolvedAccessToken);
  } else if (selectedProvider === 'tuya_smartlife') {
    if (!tuyaId) {
      errors.push('ZONI_TUYA_ACCESS_ID is required when ZONI_SMART_SOCKET_PROVIDER is tuya_smartlife.');
    } else if (isPlaceholderSecret(tuyaId)) {
      errors.push('ZONI_TUYA_ACCESS_ID contains a placeholder value.');
    } else {
      resolvedAccessId = tuyaId;
    }

    if (!tuyaSecret) {
      errors.push('ZONI_TUYA_ACCESS_SECRET is required when ZONI_SMART_SOCKET_PROVIDER is tuya_smartlife.');
    } else if (isPlaceholderSecret(tuyaSecret) || tuyaSecret.length < 12) {
      errors.push('ZONI_TUYA_ACCESS_SECRET looks like a placeholder or is too short.');
    } else {
      resolvedAccessSecret = tuyaSecret;
    }

    if (!VALID_TUYA_REGIONS.has(tuyaRegion)) {
      errors.push(`Invalid ZONI_TUYA_REGION="${tuyaRegion}". Allowed values: in, us, eu, cn.`);
    } else {
      resolvedRegion = tuyaRegion;
    }

    configuredFromEnv = Boolean(resolvedAccessId && resolvedAccessSecret && VALID_TUYA_REGIONS.has(tuyaRegion));
  } else if (selectedProvider === 'sonoff_ewelink') {
    if (sonoffUrl) {
      const check = validateSmartHomeEndpointUrl(sonoffUrl, { allowLanHubs: true });
      if (!check.valid || !check.normalizedUrl) {
        errors.push(`ZONI_SONOFF_LAN_URL is invalid: ${check.reason}`);
      } else {
        resolvedBaseUrl = check.normalizedUrl;
        configuredFromEnv = true;
      }
    } else {
      warnings.push(
        'ZONI_SONOFF_LAN_URL is not set; register per-device Sonoff DIY LAN URLs (http://<ip>:8081) in Settings -> Smart Light Socket.'
      );
    }
  } else if (selectedProvider === 'mqtt') {
    if (!mqttBrokerUrl) {
      errors.push('ZONI_MQTT_BROKER_URL is required when ZONI_SMART_SOCKET_PROVIDER is mqtt.');
    } else {
      const check = validateMqttBrokerUrl(mqttBrokerUrl);
      if (!check.valid || !check.normalizedUrl) {
        errors.push(check.reason || 'ZONI_MQTT_BROKER_URL is invalid.');
      } else {
        resolvedBrokerUrl = check.normalizedUrl;
        warnings.push(
          'MQTT broker URL validated, but direct HTTP-to-MQTT relay requires an active HTTP/Home Assistant MQTT bridge.'
        );
      }
    }
  } else if (selectedProvider === 'tplink_tapo' || selectedProvider === 'matter') {
    warnings.push(
      `Provider "${selectedProvider}" requires a local bridge (such as Home Assistant) for direct smart-socket control.`
    );
  }

  return {
    requestedMode: rawMode,
    selectedProvider,
    detectedProvidersInEnv: detected,
    baseUrl: resolvedBaseUrl,
    accessToken: resolvedAccessToken,
    accessId: resolvedAccessId,
    accessSecret: resolvedAccessSecret,
    region: resolvedRegion,
    brokerUrl: resolvedBrokerUrl,
    configuredFromEnv,
    errors,
    warnings,
  };
}

/**
 * Validates all backend environment variables before server boot.
 */
export function validateBackendEnvironment(
  env: Record<string, string | undefined> = process.env,
  cliOverrides: { port?: string; host?: string } = {}
): BackendEnvValidationReport {
  const errors: EnvValidationIssue[] = [];
  const warnings: EnvValidationIssue[] = [];

  // 1. NODE_ENV
  const rawNodeEnv = (env.NODE_ENV || 'development').trim().toLowerCase();
  const validNodeEnvs = new Set(['development', 'production', 'test']);
  const nodeEnv = validNodeEnvs.has(rawNodeEnv) ? rawNodeEnv : 'development';
  if (env.NODE_ENV && !validNodeEnvs.has(rawNodeEnv)) {
    warnings.push({
      variable: 'NODE_ENV',
      severity: 'warning',
      message: `Unrecognized NODE_ENV="${env.NODE_ENV}". Expected development, production, or test.`,
    });
  }
  const isProd = nodeEnv === 'production';

  // 2. PORT & HOST
  const rawPort = cliOverrides.port || (isProd ? env.PORT : undefined) || '3000';
  const parsedPort = Number(rawPort);
  const port = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 3000;
  const envPortRaw = (env.PORT || '').trim();
  const parsedEnvPort = envPortRaw ? Number(envPortRaw) : NaN;
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    errors.push({
      variable: 'PORT',
      severity: 'error',
      message: `Invalid PORT="${rawPort}". Must be an integer between 1 and 65535.`,
    });
  } else if (
    envPortRaw &&
    (!Number.isInteger(parsedEnvPort) || parsedEnvPort < 1 || parsedEnvPort > 65535)
  ) {
    errors.push({
      variable: 'PORT',
      severity: 'error',
      message: `Invalid PORT="${envPortRaw}". Must be an integer between 1 and 65535.`,
    });
  }

  const host = (cliOverrides.host || env.HOST || '0.0.0.0').trim() || '0.0.0.0';

  // 3. GEMINI_API_KEY
  const rawGeminiKey = (env.GEMINI_API_KEY || '').trim();
  let geminiConfigured = false;
  if (!rawGeminiKey) {
    warnings.push({
      variable: 'GEMINI_API_KEY',
      severity: 'warning',
      message:
        'GEMINI_API_KEY is not set on the server. Server-proxied AI chat/TTS/Live routes will be unavailable until set (client BYOK key mode still works).',
    });
  } else if (isPlaceholderSecret(rawGeminiKey)) {
    errors.push({
      variable: 'GEMINI_API_KEY',
      severity: 'error',
      message:
        'GEMINI_API_KEY is set to a placeholder string. Replace it with a real Google AI Studio Gemini API key or leave it unset for BYOK-only mode.',
    });
  } else if (/\s/.test(rawGeminiKey) || !GEMINI_KEY_REGEX.test(rawGeminiKey)) {
    errors.push({
      variable: 'GEMINI_API_KEY',
      severity: 'error',
      message:
        'GEMINI_API_KEY format looks invalid (must be 16-512 URL-safe characters with no spaces).',
    });
  } else {
    geminiConfigured = true;
  }

  // 4. ZONI_API_TOKEN (Optional shared Bearer token for /api/* and /live)
  const rawApiToken = (env.ZONI_API_TOKEN || '').trim();
  let apiAuthEnabled = false;
  if (rawApiToken) {
    if (isPlaceholderSecret(rawApiToken)) {
      errors.push({
        variable: 'ZONI_API_TOKEN',
        severity: 'error',
        message: 'ZONI_API_TOKEN contains a placeholder value. Generate a strong random token.',
      });
    } else if (/\s/.test(rawApiToken) || rawApiToken.length < 16) {
      errors.push({
        variable: 'ZONI_API_TOKEN',
        severity: 'error',
        message: 'ZONI_API_TOKEN must be at least 16 characters with no whitespace.',
      });
    } else {
      apiAuthEnabled = true;
    }
  } else if (isProd) {
    warnings.push({
      variable: 'ZONI_API_TOKEN',
      severity: 'warning',
      message:
        'ZONI_API_TOKEN is empty in production. Set a strong random token if your backend is exposed on the public internet.',
    });
  }

  // 5. APP_URL
  const rawAppUrl = (env.APP_URL || '').trim();
  if (rawAppUrl) {
    try {
      const parsed = new URL(rawAppUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.push({
          variable: 'APP_URL',
          severity: 'error',
          message: 'APP_URL must start with http:// or https://.',
        });
      }
    } catch {
      errors.push({
        variable: 'APP_URL',
        severity: 'error',
        message: 'APP_URL is not a valid URL.',
      });
    }
  }

  // 6. ALLOWED_ORIGINS
  const rawAllowedOrigins = (env.ALLOWED_ORIGINS || '').trim();
  if (rawAllowedOrigins) {
    const items = rawAllowedOrigins.split(',').map((s) => s.trim()).filter(Boolean);
    for (const origin of items) {
      if (origin === '*') {
        errors.push({
          variable: 'ALLOWED_ORIGINS',
          severity: 'error',
          message: 'Wildcard "*" is not permitted in ALLOWED_ORIGINS. List explicit origins instead.',
        });
        continue;
      }
      try {
        const parsed = new URL(origin);
        if (parsed.origin !== origin.replace(/\/+$/, '')) {
          warnings.push({
            variable: 'ALLOWED_ORIGINS',
            severity: 'warning',
            message: `ALLOWED_ORIGINS entry "${origin}" includes a path; only the origin "${parsed.origin}" is used.`,
          });
        }
      } catch {
        errors.push({
          variable: 'ALLOWED_ORIGINS',
          severity: 'error',
          message: `Invalid origin "${origin}" in ALLOWED_ORIGINS. Expected format: https://example.com`,
        });
      }
    }
  }

  // 7. DISABLE_HMR
  const rawDisableHmr = (env.DISABLE_HMR || '').trim().toLowerCase();
  if (rawDisableHmr && rawDisableHmr !== 'true' && rawDisableHmr !== 'false') {
    warnings.push({
      variable: 'DISABLE_HMR',
      severity: 'warning',
      message: `DISABLE_HMR="${env.DISABLE_HMR}" should be "true" or "false".`,
    });
  }

  // 8. Smart Socket single-provider selection & validation
  const smartSocket = resolveSmartSocketProviderFromEnv(env);
  for (const msg of smartSocket.errors) {
    errors.push({
      variable: 'ZONI_SMART_SOCKET_PROVIDER',
      severity: 'error',
      message: msg,
    });
  }
  for (const msg of smartSocket.warnings) {
    warnings.push({
      variable: 'ZONI_SMART_SOCKET_PROVIDER',
      severity: 'warning',
      message: msg,
    });
  }

  return {
    ok: errors.length === 0,
    nodeEnv,
    host,
    port,
    geminiConfigured,
    apiAuthEnabled,
    smartSocket,
    errors,
    warnings,
  };
}

export function getSanitizedEnvDiagnostics(report: BackendEnvValidationReport) {
  return {
    valid: report.ok,
    nodeEnv: report.nodeEnv,
    geminiConfigured: report.geminiConfigured,
    apiAuthEnabled: report.apiAuthEnabled,
    smartSocketProvider: report.smartSocket.selectedProvider,
    smartSocketConfiguredFromEnv: report.smartSocket.configuredFromEnv,
    errorsCount: report.errors.length,
    warningsCount: report.warnings.length,
    warnings: report.warnings.map((w) => `${w.variable}: ${w.message}`),
  };
}

export function formatStartupValidationSummary(report: BackendEnvValidationReport): string[] {
  const lines: string[] = [
    `[ZONI-ENV] Environment check: ${report.ok ? 'PASSED' : 'FAILED'} (NODE_ENV=${report.nodeEnv}, PORT=${report.port})`,
    `[ZONI-ENV] GEMINI_API_KEY=${report.geminiConfigured ? 'CONFIGURED' : 'NOT SET (BYOK mode only)'} | ZONI_API_TOKEN=${
      report.apiAuthEnabled ? 'ENABLED (Bearer auth active)' : 'DISABLED (open local/dev mode)'
    } | SMART_SOCKET_PROVIDER=${report.smartSocket.selectedProvider}`,
  ];
  for (const w of report.warnings) {
    lines.push(`[ZONI-ENV][WARN] ${w.variable}: ${w.message}`);
  }
  for (const e of report.errors) {
    lines.push(`[ZONI-ENV][ERROR] ${e.variable}: ${e.message}`);
  }
  return lines;
}
