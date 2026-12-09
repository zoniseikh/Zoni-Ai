/**
 * Zoni AI — Server-Side Smart Light Socket / IoT Provider Adapter Engine.
 *
 * Implements real HTTP adapters with post-command state verification and safe bounded retries:
 * 1. Home Assistant REST API (`GET /api/states`, `POST /api/services/{domain}/turn_on|turn_off`,
 *    followed by `GET /api/states/{entity_id}` verification).
 * 2. Sonoff / eWeLink DIY LAN Mode (`POST /zeroconf/switch` + `POST /zeroconf/info` verification).
 * 3. Tuya / Smart Life Cloud OpenAPI v2.0 (HMAC-SHA256 signing + token/command/status verification).
 * 4. TP-Link Tapo, MQTT, and Matter adapters (honest setup requirements & bridge validation).
 *
 * Never fabricates connected devices or mock ON/OFF success.
 */

import crypto from 'crypto';
import {
  evaluateSmartSocketConfigRequirements,
  resolveSmartSocketTargets,
  type SmartSocketConfigInput,
  type SmartSocketConfigPublicView,
  type SmartSocketDevice,
  type SmartSocketDeviceOutcome,
  type SmartSocketExecutionResult,
  type SmartSocketPowerState,
  type SmartSocketProviderId,
} from '../src/utils/smartSocketIoT.ts';
import { resolveSmartSocketProviderFromEnv } from './envConfig.ts';
import { maskSecretValue, redactSecretsFromText, validateSmartHomeEndpointUrl } from './security.ts';

interface InternalSmartSocketConfig {
  provider: SmartSocketProviderId;
  baseUrl: string;
  accessToken: string;
  region: string;
  accessId: string;
  accessSecret: string;
  brokerUrl: string;
  devices: SmartSocketDevice[];
  lastError: string;
  updatedAtMs: number;
}

const TUYA_REGION_HOSTS: Record<string, string> = {
  in: 'https://openapi.tuyain.com',
  us: 'https://openapi.tuyaus.com',
  eu: 'https://openapi.tuyaeu.com',
  cn: 'https://openapi.tuyacn.com',
};

const MAX_RETRIES = 2;
const REQUEST_TIMEOUT_MS = 6500;

export function signTuyaOpenApiV2(params: {
  accessId: string;
  accessSecret: string;
  method: string;
  pathAndQuery: string;
  body?: string;
  accessToken?: string;
  timestampMs?: string;
  nonce?: string;
}): { sign: string; t: string; nonce: string } {
  const t = params.timestampMs || String(Date.now());
  const nonce = params.nonce || crypto.randomUUID().replace(/-/g, '');
  const contentSha256 = crypto
    .createHash('sha256')
    .update(params.body || '', 'utf8')
    .digest('hex');
  const stringToSign = [params.method.toUpperCase(), contentSha256, '', params.pathAndQuery].join('\n');
  const payload = `${params.accessId}${params.accessToken || ''}${t}${nonce}${stringToSign}`;
  const sign = crypto
    .createHmac('sha256', params.accessSecret)
    .update(payload, 'utf8')
    .digest('hex')
    .toUpperCase();
  return { sign, t, nonce };
}

export class SmartSocketManager {
  private config: InternalSmartSocketConfig;

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    env: Record<string, string | undefined> = process.env
  ) {
    const resolved = resolveSmartSocketProviderFromEnv(env);

    this.config = {
      provider: resolved.errors.length === 0 ? resolved.selectedProvider : 'unconfigured',
      baseUrl: resolved.baseUrl,
      accessToken: resolved.accessToken,
      region: resolved.region,
      accessId: resolved.accessId,
      accessSecret: resolved.accessSecret,
      brokerUrl: resolved.brokerUrl,
      devices: [],
      lastError: resolved.errors.length > 0 ? resolved.errors[0] : '',
      updatedAtMs: Date.now(),
    };
  }

  public getPublicConfig(): SmartSocketConfigPublicView {
    const reqCheck = evaluateSmartSocketConfigRequirements({
      provider: this.config.provider,
      baseUrl: this.config.baseUrl,
      tokenConfigured: Boolean(this.config.accessToken),
      region: this.config.region,
      accessId: this.config.accessId,
      accessSecretConfigured: Boolean(this.config.accessSecret),
      brokerUrl: this.config.brokerUrl,
      devices: this.config.devices,
    });

    return {
      provider: this.config.provider,
      configured: reqCheck.configured,
      baseUrl: this.config.baseUrl,
      region: this.config.region,
      accessIdMasked: maskSecretValue(this.config.accessId),
      tokenConfigured: Boolean(this.config.accessToken || this.config.accessSecret),
      missingRequirements: reqCheck.missingRequirements,
      devices: this.config.devices.map((d) => ({ ...d, aliases: [...d.aliases] })),
      lastError: this.config.lastError,
      updatedAtMs: this.config.updatedAtMs,
    };
  }

  public updateConfig(input: SmartSocketConfigInput): { ok: boolean; error?: string; config: SmartSocketConfigPublicView } {
    const provider = input.provider || 'unconfigured';

    let normalizedBaseUrl = this.config.baseUrl;
    if (typeof input.baseUrl === 'string') {
      const trimmed = input.baseUrl.trim();
      if (!trimmed) {
        normalizedBaseUrl = '';
      } else {
        const check = validateSmartHomeEndpointUrl(trimmed, { allowLanHubs: true });
        if (!check.valid || !check.normalizedUrl) {
          return {
            ok: false,
            error: check.reason || 'Invalid Smart Home endpoint URL.',
            config: this.getPublicConfig(),
          };
        }
        normalizedBaseUrl = check.normalizedUrl;
      }
    }

    const sanitizedDevices: SmartSocketDevice[] = Array.isArray(input.devices)
      ? input.devices
          .slice(0, 40)
          .filter((d) => d && typeof d.name === 'string' && d.name.trim() && typeof d.externalId === 'string' && d.externalId.trim())
          .map((d, idx) => {
            let safeDeviceHost: string | undefined;
            if (typeof d.deviceHost === 'string' && d.deviceHost.trim()) {
              const hostCheck = validateSmartHomeEndpointUrl(d.deviceHost.trim(), { allowLanHubs: true });
              if (hostCheck.valid && hostCheck.normalizedUrl) {
                safeDeviceHost = hostCheck.normalizedUrl;
              }
            }
            return {
              id: (d.id && d.id.trim()) || `sock_${idx + 1}_${d.externalId.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 24)}`,
              name: d.name.trim().slice(0, 80),
              room: (d.room || 'room').trim().slice(0, 60),
              aliases: Array.isArray(d.aliases)
                ? d.aliases.map((a) => String(a).trim()).filter(Boolean).slice(0, 12)
                : [],
              provider,
              entityType: d.entityType === 'light' || d.entityType === 'socket' ? d.entityType : 'switch',
              externalId: d.externalId.trim().slice(0, 120),
              deviceHost: safeDeviceHost,
              powerState: 'unknown',
              reachable: false,
              lastVerifiedAtMs: 0,
            };
          })
      : this.config.devices;

    this.config = {
      provider,
      baseUrl: normalizedBaseUrl,
      accessToken:
        typeof input.accessToken === 'string' && input.accessToken.trim()
          ? input.accessToken.trim()
          : this.config.accessToken,
      region:
        typeof input.region === 'string' && input.region.trim()
          ? input.region.trim().toLowerCase()
          : this.config.region || 'in',
      accessId:
        typeof input.accessId === 'string'
          ? input.accessId.trim()
          : this.config.accessId,
      accessSecret:
        typeof input.accessSecret === 'string' && input.accessSecret.trim()
          ? input.accessSecret.trim()
          : this.config.accessSecret,
      brokerUrl:
        typeof input.brokerUrl === 'string'
          ? input.brokerUrl.trim().slice(0, 200)
          : this.config.brokerUrl,
      devices: sanitizedDevices,
      lastError: '',
      updatedAtMs: Date.now(),
    };

    return { ok: true, config: this.getPublicConfig() };
  }

  public async discoverDevices(): Promise<SmartSocketExecutionResult> {
    const pub = this.getPublicConfig();
    if (!pub.configured) {
      return {
        success: false,
        verified: false,
        status: 'not_configured',
        provider: this.config.provider,
        action: 'discover',
        message: `Smart Socket provider is not configured: ${pub.missingRequirements.join('; ')}`,
        missingRequirements: pub.missingRequirements,
        outcomes: [],
        devices: [],
      };
    }

    if (this.config.provider === 'home_assistant') {
      try {
        const res = await this.fetchWithTimeout(`${this.config.baseUrl}/api/states`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.config.accessToken}`,
            'Content-Type': 'application/json',
          },
        });
        if (!res.ok) {
          const msg = `Home Assistant returned HTTP ${res.status} while discovering entities.`;
          this.config.lastError = msg;
          return {
            success: false,
            verified: false,
            status: 'connection_failed',
            provider: 'home_assistant',
            action: 'discover',
            message: msg,
            missingRequirements: [],
            outcomes: [],
            devices: this.config.devices,
          };
        }
        const states: any[] = await res.json();
        const discovered: SmartSocketDevice[] = [];
        for (const item of Array.isArray(states) ? states : []) {
          const entityId = String(item?.entity_id || '');
          if (!entityId.startsWith('light.') && !entityId.startsWith('switch.')) continue;
          const friendly = String(item?.attributes?.friendly_name || entityId);
          const rawState = String(item?.state || '').toLowerCase();
          const powerState: SmartSocketPowerState =
            rawState === 'on' ? 'on' : rawState === 'off' ? 'off' : rawState === 'unavailable' ? 'unreachable' : 'unknown';
          const inferredRoom = String(item?.attributes?.area_name || item?.attributes?.room || 'room');
          discovered.push({
            id: `ha_${entityId.replace(/[^a-zA-Z0-9_]/g, '_')}`,
            name: friendly,
            room: inferredRoom,
            aliases: [entityId],
            provider: 'home_assistant',
            entityType: entityId.startsWith('light.') ? 'light' : 'switch',
            externalId: entityId,
            powerState,
            reachable: rawState !== 'unavailable',
            lastVerifiedAtMs: Date.now(),
          });
        }
        if (discovered.length > 0) {
          this.config.devices = discovered;
        }
        this.config.lastError = '';
        this.config.updatedAtMs = Date.now();
        return {
          success: true,
          verified: true,
          status: 'executed_verified',
          provider: 'home_assistant',
          action: 'discover',
          message:
            discovered.length > 0
              ? `Discovered ${discovered.length} real light/switch entities from Home Assistant.`
              : 'Connected to Home Assistant, but no light.* or switch.* entities were found.',
          missingRequirements: [],
          outcomes: [],
          devices: this.config.devices,
        };
      } catch (err: any) {
        const msg = redactSecretsFromText(err?.message || 'Failed to reach Home Assistant.');
        this.config.lastError = msg;
        return {
          success: false,
          verified: false,
          status: 'connection_failed',
          provider: 'home_assistant',
          action: 'discover',
          message: `Could not connect to Home Assistant: ${msg}`,
          missingRequirements: [],
          outcomes: [],
          devices: this.config.devices,
        };
      }
    }

    if (this.config.provider === 'sonoff_ewelink') {
      return {
        success: true,
        verified: false,
        status: 'executed_verified',
        provider: 'sonoff_ewelink',
        action: 'discover',
        message:
          'Sonoff DIY LAN mode requires entering each smart plug local IP address (port 8081) in Settings; mDNS auto-discovery requires running on the same LAN subnet.',
        missingRequirements: [],
        outcomes: [],
        devices: this.config.devices,
      };
    }

    return {
      success: false,
      verified: false,
      status: 'provider_unsupported_direct',
      provider: this.config.provider,
      action: 'discover',
      message: `Automatic cloud/LAN discovery for ${this.config.provider} requires pairing devices in the provider app or linking via Home Assistant.`,
      missingRequirements: pub.missingRequirements,
      outcomes: [],
      devices: this.config.devices,
    };
  }

  public async controlSockets(params: {
    action: 'on' | 'off';
    target?: string;
    room?: string;
    allDevices?: boolean;
  }): Promise<SmartSocketExecutionResult> {
    const pub = this.getPublicConfig();
    if (!pub.configured) {
      return {
        success: false,
        verified: false,
        status: 'not_configured',
        provider: this.config.provider,
        action: params.action,
        message: `Smart Socket provider is not configured: ${pub.missingRequirements.join('; ')}`,
        missingRequirements: pub.missingRequirements,
        outcomes: [],
      };
    }

    const targets = resolveSmartSocketTargets(this.config.devices, {
      target: params.target,
      room: params.room,
      allDevices: params.allDevices,
    });

    if (targets.length === 0) {
      return {
        success: false,
        verified: false,
        status: 'device_not_found',
        provider: this.config.provider,
        action: params.action,
        message:
          this.config.devices.length === 0
            ? 'No smart sockets have been discovered or registered yet. Add or discover devices in Settings.'
            : `No configured smart socket matched "${params.room || params.target || 'requested device'}".`,
        missingRequirements: this.config.devices.length === 0 ? ['Register or discover at least one Smart Socket device'] : [],
        outcomes: [],
      };
    }

    const outcomes: SmartSocketDeviceOutcome[] = [];
    for (const device of targets) {
      const outcome = await this.executeSingleDeviceControlWithRetry(device, params.action);
      outcomes.push(outcome);
      device.powerState = outcome.actualState;
      device.reachable = outcome.actualState !== 'unreachable';
      if (outcome.verified) {
        device.lastVerifiedAtMs = Date.now();
      }
    }

    const allVerified = outcomes.every((o) => o.success && o.verified);
    const anySucceeded = outcomes.some((o) => o.success && o.verified);

    return {
      success: allVerified,
      verified: allVerified,
      status: allVerified
        ? 'executed_verified'
        : anySucceeded
        ? 'partial_failure'
        : outcomes.some((o) => o.errorCode === 'PROVIDER_BRIDGE_REQUIRED')
        ? 'provider_unsupported_direct'
        : 'verification_failed',
      provider: this.config.provider,
      action: params.action,
      message: allVerified
        ? `Verified ${outcomes.length} smart socket(s) switched ${params.action.toUpperCase()}.`
        : outcomes
            .filter((o) => !o.verified)
            .map((o) => `${o.name}: ${o.errorMessage || 'state verification failed'}`)
            .join('; '),
      missingRequirements: [],
      outcomes,
      devices: this.config.devices,
    };
  }

  public async getSocketsStatus(params: {
    target?: string;
    room?: string;
    allDevices?: boolean;
  }): Promise<SmartSocketExecutionResult> {
    const pub = this.getPublicConfig();
    if (!pub.configured) {
      return {
        success: false,
        verified: false,
        status: 'not_configured',
        provider: this.config.provider,
        action: 'status',
        message: `Smart Socket provider is not configured: ${pub.missingRequirements.join('; ')}`,
        missingRequirements: pub.missingRequirements,
        outcomes: [],
      };
    }

    const targets = resolveSmartSocketTargets(this.config.devices, {
      target: params.target,
      room: params.room,
      allDevices: params.allDevices ?? true,
    });
    if (targets.length === 0) {
      return {
        success: false,
        verified: false,
        status: 'device_not_found',
        provider: this.config.provider,
        action: 'status',
        message: 'No configured smart sockets found.',
        missingRequirements: ['Add or discover smart socket devices in Settings'],
        outcomes: [],
      };
    }

    const outcomes: SmartSocketDeviceOutcome[] = [];
    for (const device of targets) {
      const checked = await this.readSingleDeviceState(device);
      outcomes.push(checked);
      device.powerState = checked.actualState;
      device.reachable = checked.actualState !== 'unreachable';
      if (checked.verified) device.lastVerifiedAtMs = Date.now();
    }

    const allOk = outcomes.every((o) => o.success && o.verified);
    return {
      success: allOk,
      verified: allOk,
      status: allOk ? 'executed_verified' : 'partial_failure',
      provider: this.config.provider,
      action: 'status',
      message: outcomes.map((o) => `${o.name}: ${o.actualState.toUpperCase()}`).join(', '),
      missingRequirements: [],
      outcomes,
      devices: this.config.devices,
    };
  }

  private async executeSingleDeviceControlWithRetry(
    device: SmartSocketDevice,
    action: 'on' | 'off'
  ): Promise<SmartSocketDeviceOutcome> {
    let lastOutcome: SmartSocketDeviceOutcome | null = null;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      lastOutcome = await this.executeSingleDeviceControlOnce(device, action, attempt);
      if (lastOutcome.success && lastOutcome.verified) {
        return lastOutcome;
      }
      if (lastOutcome.errorCode === 'PROVIDER_BRIDGE_REQUIRED' || lastOutcome.errorCode === 'INVALID_ENDPOINT') {
        return lastOutcome;
      }
      if (attempt < MAX_RETRIES) {
        await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
    return (
      lastOutcome || {
        deviceId: device.id,
        name: device.name,
        room: device.room,
        externalId: device.externalId,
        requestedAction: action,
        success: false,
        verified: false,
        actualState: 'unknown',
        attempts: MAX_RETRIES,
        errorCode: 'EXECUTION_FAILED',
        errorMessage: 'Smart socket command failed.',
      }
    );
  }

  private async executeSingleDeviceControlOnce(
    device: SmartSocketDevice,
    action: 'on' | 'off',
    attempt: number
  ): Promise<SmartSocketDeviceOutcome> {
    if (this.config.provider === 'home_assistant') {
      const domain = device.externalId.includes('.')
        ? device.externalId.split('.')[0]
        : device.entityType === 'light'
        ? 'light'
        : 'switch';
      const service = action === 'on' ? 'turn_on' : 'turn_off';
      try {
        const res = await this.fetchWithTimeout(`${this.config.baseUrl}/api/services/${domain}/${service}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.config.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ entity_id: device.externalId }),
        });
        if (!res.ok) {
          return {
            deviceId: device.id,
            name: device.name,
            room: device.room,
            externalId: device.externalId,
            requestedAction: action,
            success: false,
            verified: false,
            actualState: 'unreachable',
            attempts: attempt,
            errorCode: `HA_HTTP_${res.status}`,
            errorMessage: `Home Assistant service call returned HTTP ${res.status}.`,
          };
        }

        // Mandatory post-action state verification
        const verifiedRead = await this.readSingleDeviceState(device);
        const matchesExpected = verifiedRead.verified && verifiedRead.actualState === action;
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: action,
          success: matchesExpected,
          verified: matchesExpected,
          actualState: verifiedRead.actualState,
          attempts: attempt,
          errorCode: matchesExpected ? undefined : 'STATE_MISMATCH',
          errorMessage: matchesExpected
            ? undefined
            : `Command sent, but verified entity state is "${verifiedRead.actualState}" instead of "${action}".`,
        };
      } catch (err: any) {
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: action,
          success: false,
          verified: false,
          actualState: 'unreachable',
          attempts: attempt,
          errorCode: 'CONNECTION_ERROR',
          errorMessage: redactSecretsFromText(err?.message || 'Unable to reach Home Assistant.'),
        };
      }
    }

    if (this.config.provider === 'sonoff_ewelink') {
      const host = device.deviceHost || this.config.baseUrl;
      const hostCheck = validateSmartHomeEndpointUrl(host, { allowLanHubs: true });
      if (!hostCheck.valid || !hostCheck.normalizedUrl) {
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: action,
          success: false,
          verified: false,
          actualState: 'unreachable',
          attempts: attempt,
          errorCode: 'INVALID_ENDPOINT',
          errorMessage: hostCheck.reason || 'Missing valid Sonoff DIY LAN device URL.',
        };
      }
      try {
        const res = await this.fetchWithTimeout(`${hostCheck.normalizedUrl}/zeroconf/switch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceid: device.externalId, data: { switch: action } }),
        });
        const json: any = await res.json().catch(() => ({}));
        if (!res.ok || (typeof json.error === 'number' && json.error !== 0)) {
          return {
            deviceId: device.id,
            name: device.name,
            room: device.room,
            externalId: device.externalId,
            requestedAction: action,
            success: false,
            verified: false,
            actualState: 'unreachable',
            attempts: attempt,
            errorCode: 'SONOFF_LAN_ERROR',
            errorMessage: `Sonoff DIY LAN switch failed (HTTP ${res.status}, error=${json.error ?? 'unknown'}).`,
          };
        }
        const verifiedRead = await this.readSingleDeviceState(device);
        const ok = verifiedRead.verified && verifiedRead.actualState === action;
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: action,
          success: ok,
          verified: ok,
          actualState: verifiedRead.actualState,
          attempts: attempt,
          errorCode: ok ? undefined : 'STATE_MISMATCH',
          errorMessage: ok ? undefined : `Sonoff reported state "${verifiedRead.actualState}" instead of "${action}".`,
        };
      } catch (err: any) {
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: action,
          success: false,
          verified: false,
          actualState: 'unreachable',
          attempts: attempt,
          errorCode: 'CONNECTION_ERROR',
          errorMessage: redactSecretsFromText(err?.message || 'Unable to reach Sonoff DIY LAN device.'),
        };
      }
    }

    if (this.config.provider === 'tuya_smartlife') {
      const tuyaBase = TUYA_REGION_HOSTS[this.config.region] || TUYA_REGION_HOSTS.in;
      try {
        const token = await this.fetchTuyaAccessToken(tuyaBase);
        const cmdPath = `/v1.0/iot-03/devices/${encodeURIComponent(device.externalId)}/commands`;
        const body = JSON.stringify({ commands: [{ code: 'switch_1', value: action === 'on' }] });
        const sig = signTuyaOpenApiV2({
          accessId: this.config.accessId,
          accessSecret: this.config.accessSecret,
          method: 'POST',
          pathAndQuery: cmdPath,
          body,
          accessToken: token,
        });
        const cmdRes = await this.fetchWithTimeout(`${tuyaBase}${cmdPath}`, {
          method: 'POST',
          headers: {
            client_id: this.config.accessId,
            access_token: token,
            sign: sig.sign,
            t: sig.t,
            nonce: sig.nonce,
            sign_method: 'HMAC-SHA256',
            'Content-Type': 'application/json',
          },
          body,
        });
        const cmdJson: any = await cmdRes.json().catch(() => ({}));
        if (!cmdRes.ok || !cmdJson.success) {
          return {
            deviceId: device.id,
            name: device.name,
            room: device.room,
            externalId: device.externalId,
            requestedAction: action,
            success: false,
            verified: false,
            actualState: 'unknown',
            attempts: attempt,
            errorCode: 'TUYA_API_ERROR',
            errorMessage: redactSecretsFromText(cmdJson.msg || `Tuya command failed (HTTP ${cmdRes.status}).`),
          };
        }
        const verifiedRead = await this.readSingleDeviceState(device);
        const ok = verifiedRead.verified && verifiedRead.actualState === action;
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: action,
          success: ok,
          verified: ok,
          actualState: verifiedRead.actualState,
          attempts: attempt,
          errorCode: ok ? undefined : 'STATE_MISMATCH',
          errorMessage: ok ? undefined : `Tuya verified state was "${verifiedRead.actualState}" instead of "${action}".`,
        };
      } catch (err: any) {
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: action,
          success: false,
          verified: false,
          actualState: 'unreachable',
          attempts: attempt,
          errorCode: 'TUYA_CONNECTION_ERROR',
          errorMessage: redactSecretsFromText(err?.message || 'Could not reach Tuya OpenAPI.'),
        };
      }
    }

    return {
      deviceId: device.id,
      name: device.name,
      room: device.room,
      externalId: device.externalId,
      requestedAction: action,
      success: false,
      verified: false,
      actualState: 'unknown',
      attempts: attempt,
      errorCode: 'PROVIDER_BRIDGE_REQUIRED',
      errorMessage: `Direct protocol execution for "${this.config.provider}" requires linking your device via a Home Assistant / local HTTP bridge.`,
    };
  }

  private async readSingleDeviceState(device: SmartSocketDevice): Promise<SmartSocketDeviceOutcome> {
    if (this.config.provider === 'home_assistant') {
      try {
        const res = await this.fetchWithTimeout(
          `${this.config.baseUrl}/api/states/${encodeURIComponent(device.externalId)}`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${this.config.accessToken}` },
          }
        );
        if (!res.ok) {
          return {
            deviceId: device.id,
            name: device.name,
            room: device.room,
            externalId: device.externalId,
            requestedAction: 'status',
            success: false,
            verified: false,
            actualState: 'unreachable',
            attempts: 1,
            errorCode: `HA_HTTP_${res.status}`,
            errorMessage: `Home Assistant state check returned HTTP ${res.status}.`,
          };
        }
        const json: any = await res.json();
        const raw = String(json?.state || '').toLowerCase();
        const actualState: SmartSocketPowerState =
          raw === 'on' ? 'on' : raw === 'off' ? 'off' : raw === 'unavailable' ? 'unreachable' : 'unknown';
        const verified = actualState === 'on' || actualState === 'off';
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: 'status',
          success: verified,
          verified,
          actualState,
          attempts: 1,
          errorMessage: verified ? undefined : `Entity reported "${raw || 'unknown'}".`,
        };
      } catch (err: any) {
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: 'status',
          success: false,
          verified: false,
          actualState: 'unreachable',
          attempts: 1,
          errorCode: 'CONNECTION_ERROR',
          errorMessage: redactSecretsFromText(err?.message || 'Unable to verify Home Assistant state.'),
        };
      }
    }

    if (this.config.provider === 'sonoff_ewelink') {
      const host = device.deviceHost || this.config.baseUrl;
      const hostCheck = validateSmartHomeEndpointUrl(host, { allowLanHubs: true });
      if (!hostCheck.valid || !hostCheck.normalizedUrl) {
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: 'status',
          success: false,
          verified: false,
          actualState: 'unreachable',
          attempts: 1,
          errorCode: 'INVALID_ENDPOINT',
          errorMessage: hostCheck.reason || 'Invalid Sonoff DIY LAN host.',
        };
      }
      try {
        const res = await this.fetchWithTimeout(`${hostCheck.normalizedUrl}/zeroconf/info`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceid: device.externalId, data: {} }),
        });
        const json: any = await res.json().catch(() => ({}));
        const sw = String(json?.data?.switch || '').toLowerCase();
        const actualState: SmartSocketPowerState = sw === 'on' ? 'on' : sw === 'off' ? 'off' : 'unknown';
        const verified = actualState === 'on' || actualState === 'off';
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: 'status',
          success: verified,
          verified,
          actualState,
          attempts: 1,
        };
      } catch (err: any) {
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: 'status',
          success: false,
          verified: false,
          actualState: 'unreachable',
          attempts: 1,
          errorMessage: redactSecretsFromText(err?.message || 'Sonoff info check failed.'),
        };
      }
    }

    if (this.config.provider === 'tuya_smartlife') {
      const tuyaBase = TUYA_REGION_HOSTS[this.config.region] || TUYA_REGION_HOSTS.in;
      try {
        const token = await this.fetchTuyaAccessToken(tuyaBase);
        const statusPath = `/v1.0/iot-03/devices/${encodeURIComponent(device.externalId)}/status`;
        const sig = signTuyaOpenApiV2({
          accessId: this.config.accessId,
          accessSecret: this.config.accessSecret,
          method: 'GET',
          pathAndQuery: statusPath,
          accessToken: token,
        });
        const res = await this.fetchWithTimeout(`${tuyaBase}${statusPath}`, {
          method: 'GET',
          headers: {
            client_id: this.config.accessId,
            access_token: token,
            sign: sig.sign,
            t: sig.t,
            nonce: sig.nonce,
            sign_method: 'HMAC-SHA256',
          },
        });
        const json: any = await res.json().catch(() => ({}));
        const items: any[] = Array.isArray(json?.result) ? json.result : [];
        const swItem = items.find((it) => String(it?.code || '').startsWith('switch'));
        const actualState: SmartSocketPowerState =
          swItem?.value === true ? 'on' : swItem?.value === false ? 'off' : 'unknown';
        const verified = actualState === 'on' || actualState === 'off';
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: 'status',
          success: verified,
          verified,
          actualState,
          attempts: 1,
        };
      } catch (err: any) {
        return {
          deviceId: device.id,
          name: device.name,
          room: device.room,
          externalId: device.externalId,
          requestedAction: 'status',
          success: false,
          verified: false,
          actualState: 'unreachable',
          attempts: 1,
          errorMessage: redactSecretsFromText(err?.message || 'Tuya state check failed.'),
        };
      }
    }

    return {
      deviceId: device.id,
      name: device.name,
      room: device.room,
      externalId: device.externalId,
      requestedAction: 'status',
      success: false,
      verified: false,
      actualState: 'unknown',
      attempts: 1,
      errorCode: 'PROVIDER_BRIDGE_REQUIRED',
      errorMessage: `Status polling for "${this.config.provider}" requires an active bridge.`,
    };
  }

  private async fetchTuyaAccessToken(tuyaBase: string): Promise<string> {
    const tokenPath = '/v1.0/token?grant_type=1';
    const sig = signTuyaOpenApiV2({
      accessId: this.config.accessId,
      accessSecret: this.config.accessSecret,
      method: 'GET',
      pathAndQuery: tokenPath,
    });
    const res = await this.fetchWithTimeout(`${tuyaBase}${tokenPath}`, {
      method: 'GET',
      headers: {
        client_id: this.config.accessId,
        sign: sig.sign,
        t: sig.t,
        nonce: sig.nonce,
        sign_method: 'HMAC-SHA256',
      },
    });
    const json: any = await res.json().catch(() => ({}));
    const token = json?.result?.access_token;
    if (!res.ok || !token) {
      throw new Error(json?.msg || `Tuya token request failed (HTTP ${res.status}).`);
    }
    return String(token);
  }

  private fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    return this.fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }
}
