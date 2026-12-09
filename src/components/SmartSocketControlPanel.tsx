import React, { useState, useEffect, useCallback } from 'react';
import {
  PlugZap,
  RefreshCw,
  Search,
  Power,
  Plus,
  Trash2,
  AlertTriangle,
  Check,
  ShieldCheck,
  Lightbulb,
} from 'lucide-react';
import { buildBackendAuthHeaders, buildServerApiUrl } from '../utils/apiConfig';
import {
  SMART_SOCKET_PROVIDERS,
  type SmartSocketConfigPublicView,
  type SmartSocketDevice,
  type SmartSocketExecutionResult,
  type SmartSocketProviderId,
} from '../utils/smartSocketIoT';

export interface SmartSocketSummarySnapshot {
  loaded: boolean;
  configured: boolean;
  ready: boolean;
  provider: SmartSocketProviderId;
  providerLabel: string;
  deviceCount: number;
  statusLabel: string;
  lastError: string;
}

interface SmartSocketControlPanelProps {
  isOpen: boolean;
  onStatusSummaryChange?: (summary: SmartSocketSummarySnapshot) => void;
}

const ROOM_OPTIONS = [
  { value: 'bedroom', label: 'Bedroom (বেডরুম)' },
  { value: 'my_room', label: 'My Room (আমার ঘর)' },
  { value: 'living_room', label: 'Living Room (ড্রইংরুম)' },
  { value: 'kitchen', label: 'Kitchen (রান্নাঘর)' },
  { value: 'study_room', label: 'Study / Office (পড়ার ঘর)' },
  { value: 'bathroom', label: 'Bathroom (বাথরুম)' },
  { value: 'balcony', label: 'Balcony (বারান্দা)' },
];

function getProviderMeta(id: SmartSocketProviderId) {
  return SMART_SOCKET_PROVIDERS.find((p) => p.id === id) || null;
}

export const SmartSocketControlPanel: React.FC<SmartSocketControlPanelProps> = ({
  isOpen,
  onStatusSummaryChange,
}) => {
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [provider, setProvider] = useState<SmartSocketProviderId>('unconfigured');
  const [baseUrl, setBaseUrl] = useState('');
  const [region, setRegion] = useState('in');
  const [accessId, setAccessId] = useState('');
  const [accessIdMasked, setAccessIdMasked] = useState('');
  const [accessTokenDraft, setAccessTokenDraft] = useState('');
  const [accessSecretDraft, setAccessSecretDraft] = useState('');
  const [tokenConfigured, setTokenConfigured] = useState(false);
  const [devices, setDevices] = useState<SmartSocketDevice[]>([]);
  const [configured, setConfigured] = useState(false);
  const [missingRequirements, setMissingRequirements] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Add-device inline form
  const [showAddDevice, setShowAddDevice] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRoom, setNewRoom] = useState('bedroom');
  const [newEntityType, setNewEntityType] = useState<'light' | 'switch' | 'socket'>('light');
  const [newExternalId, setNewExternalId] = useState('');
  const [newAliases, setNewAliases] = useState('');
  const [newDeviceHost, setNewDeviceHost] = useState('');

  const publishSummary = useCallback(
    (cfg: SmartSocketConfigPublicView | null, overrideError: string = '') => {
      if (!onStatusSummaryChange) return;
      if (!cfg) {
        onStatusSummaryChange({
          loaded: true,
          configured: false,
          ready: false,
          provider: 'unconfigured',
          providerLabel: 'Not Configured',
          deviceCount: 0,
          statusLabel: 'UNREACHABLE',
          lastError: overrideError,
        });
        return;
      }
      const meta = getProviderMeta(cfg.provider);
      const providerLabel = meta?.displayName || 'Not Configured';
      const isBridgeOnly = Boolean(meta && !meta.supportsDirectHttpControl);
      const isReady = cfg.configured && cfg.devices.length > 0 && !isBridgeOnly;
      const statusLabel = isReady
        ? `READY (${providerLabel} · ${cfg.devices.length} ${cfg.devices.length === 1 ? 'DEVICE' : 'DEVICES'})`
        : isBridgeOnly
        ? `BRIDGE REQUIRED (${providerLabel})`
        : cfg.provider === 'unconfigured'
        ? 'NOT CONFIGURED'
        : cfg.configured
        ? `ADD DEVICES (${providerLabel})`
        : `SETUP INCOMPLETE (${providerLabel})`;

      onStatusSummaryChange({
        loaded: true,
        configured: cfg.provider !== 'unconfigured',
        ready: isReady,
        provider: cfg.provider,
        providerLabel,
        deviceCount: cfg.devices.length,
        statusLabel,
        lastError: overrideError || cfg.lastError || '',
      });
    },
    [onStatusSummaryChange]
  );

  const applyConfig = useCallback(
    (cfg: SmartSocketConfigPublicView) => {
      setProvider(cfg.provider || 'unconfigured');
      setBaseUrl(cfg.baseUrl || '');
      setRegion(cfg.region || 'in');
      setAccessIdMasked(cfg.accessIdMasked || '');
      setTokenConfigured(Boolean(cfg.tokenConfigured));
      setDevices(Array.isArray(cfg.devices) ? cfg.devices : []);
      setConfigured(Boolean(cfg.configured));
      setMissingRequirements(Array.isArray(cfg.missingRequirements) ? cfg.missingRequirements : []);
      publishSummary(cfg);
    },
    [publishSummary]
  );

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(buildServerApiUrl('/api/iot/config'), {
        method: 'GET',
        headers: buildBackendAuthHeaders({ Accept: 'application/json' }),
      });
      const data = (await res.json()) as { config?: SmartSocketConfigPublicView; error?: string };
      if (!res.ok || !data?.config) {
        const errMsg = data?.error || `Failed to load Smart Socket config (HTTP ${res.status}).`;
        setFeedback({ ok: false, text: errMsg });
        publishSummary(null, errMsg);
        return;
      }
      applyConfig(data.config);
    } catch {
      const errMsg = 'Could not reach the Smart Socket backend endpoint.';
      setFeedback({ ok: false, text: errMsg });
      publishSummary(null, errMsg);
    } finally {
      setLoading(false);
    }
  }, [applyConfig, publishSummary]);

  useEffect(() => {
    if (!isOpen) return;
    void loadConfig();
  }, [isOpen, loadConfig]);

  const handleSaveConfig = async (e?: React.FormEvent, overrideDevices?: SmartSocketDevice[]) => {
    if (e) e.preventDefault();
    setBusyAction('save');
    setFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        provider,
        baseUrl: baseUrl.trim(),
        region: region.trim() || 'in',
        devices: overrideDevices ?? devices,
      };
      if (accessId.trim()) {
        payload.accessId = accessId.trim();
      }
      if (accessTokenDraft.trim()) {
        payload.accessToken = accessTokenDraft.trim();
      }
      if (accessSecretDraft.trim()) {
        payload.accessSecret = accessSecretDraft.trim();
      }
      const res = await fetch(buildServerApiUrl('/api/iot/config'), {
        method: 'POST',
        headers: buildBackendAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        config?: SmartSocketConfigPublicView;
      };
      if (!res.ok || !data.ok || !data.config) {
        setFeedback({
          ok: false,
          text: data?.error || `Could not save Smart Socket settings (HTTP ${res.status}).`,
        });
        return;
      }
      setAccessTokenDraft('');
      setAccessSecretDraft('');
      applyConfig(data.config);
      setFeedback({
        ok: true,
        text: data.config.configured
          ? 'Smart Socket configuration saved.'
          : 'Configuration saved. Complete the remaining setup requirements below.',
      });
    } catch {
      setFeedback({ ok: false, text: 'Network error while saving Smart Socket configuration.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiscoverDevices = async () => {
    setBusyAction('discover');
    setFeedback(null);
    try {
      const res = await fetch(buildServerApiUrl('/api/iot/discover'), {
        method: 'POST',
        headers: buildBackendAuthHeaders({ 'Content-Type': 'application/json' }),
      });
      const data = (await res.json()) as {
        result?: SmartSocketExecutionResult;
        config?: SmartSocketConfigPublicView;
      };
      if (data?.config) {
        applyConfig(data.config);
      }
      const outcome = data?.result;
      setFeedback({
        ok: Boolean(outcome?.success),
        text: outcome?.message || 'Discovery completed.',
      });
    } catch {
      setFeedback({ ok: false, text: 'Could not reach the Smart Socket discovery endpoint.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckAllStatus = async () => {
    setBusyAction('status');
    setFeedback(null);
    try {
      const res = await fetch(buildServerApiUrl('/api/iot/status?allDevices=true&lang=en-US'), {
        method: 'GET',
        headers: buildBackendAuthHeaders({ Accept: 'application/json' }),
      });
      const data = (await res.json()) as {
        result?: SmartSocketExecutionResult;
        spokenReply?: string;
        config?: SmartSocketConfigPublicView;
      };
      if (data?.config) {
        applyConfig(data.config);
      }
      setFeedback({
        ok: Boolean(data?.result?.success),
        text: data?.spokenReply || data?.result?.message || 'Status check completed.',
      });
    } catch {
      setFeedback({ ok: false, text: 'Could not check live Smart Socket status.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleControlDevice = async (device: SmartSocketDevice, action: 'on' | 'off') => {
    const busyKey = `${device.id}:${action}`;
    setBusyAction(busyKey);
    setFeedback(null);
    try {
      const res = await fetch(buildServerApiUrl('/api/iot/control'), {
        method: 'POST',
        headers: buildBackendAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          action,
          target: device.id,
          room: device.room,
          lang: 'en-US',
        }),
      });
      const data = (await res.json()) as {
        result?: SmartSocketExecutionResult;
        spokenReply?: string;
        config?: SmartSocketConfigPublicView;
        error?: string;
      };
      if (data?.config) {
        applyConfig(data.config);
      }
      const outcome = data?.result;
      setFeedback({
        ok: Boolean(outcome?.success && outcome?.verified),
        text:
          data?.spokenReply ||
          outcome?.message ||
          data?.error ||
          `Failed to switch ${device.name} ${action.toUpperCase()}.`,
      });
    } catch {
      setFeedback({
        ok: false,
        text: `Network error while sending ${action.toUpperCase()} command to ${device.name}.`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newName.trim();
    const cleanExtId = newExternalId.trim();
    if (!cleanName || !cleanExtId) {
      setFeedback({ ok: false, text: 'Enter both a device name and an external entity/device ID.' });
      return;
    }
    const aliasList = newAliases
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const added: SmartSocketDevice = {
      id: `sock_${Date.now().toString(36)}`,
      name: cleanName,
      room: newRoom,
      aliases: aliasList,
      provider,
      entityType: newEntityType,
      externalId: cleanExtId,
      ...(newDeviceHost.trim() ? { deviceHost: newDeviceHost.trim() } : {}),
      powerState: 'unknown',
      reachable: false,
      lastVerifiedAtMs: 0,
    };

    const nextDevices = [...devices, added];
    setDevices(nextDevices);
    setNewName('');
    setNewExternalId('');
    setNewAliases('');
    setNewDeviceHost('');
    setShowAddDevice(false);
    await handleSaveConfig(undefined, nextDevices);
  };

  const handleRemoveDevice = async (deviceId: string) => {
    const nextDevices = devices.filter((d) => d.id !== deviceId);
    setDevices(nextDevices);
    await handleSaveConfig(undefined, nextDevices);
  };

  const providerMeta = getProviderMeta(provider);
  const isBridgeOnly = Boolean(providerMeta && !providerMeta.supportsDirectHttpControl);
  const isReady = configured && devices.length > 0 && !isBridgeOnly;

  return (
    <section
      data-testid="smart-socket-settings-section"
      className="p-4 rounded-xl bg-slate-900/60 border border-amber-500/30 space-y-3 font-mono text-xs"
    >
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-amber-500/20">
        <div className="flex items-center gap-2 min-w-0">
          <PlugZap className="w-4 h-4 text-amber-400 shrink-0" />
          <h4 className="font-sci-fi text-[11px] text-amber-200 tracking-wider uppercase truncate">
            4B. Smart Light Socket / IoT Control (স্মার্ট লাইট ও সকেট)
          </h4>
        </div>
        <span
          data-testid="smart-socket-status-badge"
          className={`text-[10px] font-bold px-2 py-0.5 rounded border shrink-0 ${
            isReady
              ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
              : isBridgeOnly
              ? 'bg-amber-950/60 border-amber-500/50 text-amber-200'
              : 'bg-slate-950 border-slate-700 text-slate-300'
          }`}
        >
          {loading
            ? 'CHECKING...'
            : isReady
            ? 'READY'
            : isBridgeOnly
            ? 'BRIDGE REQUIRED'
            : 'NOT CONFIGURED'}
        </span>
      </div>

      {/* Hardware separation clarity */}
      <div className="p-2.5 rounded-lg bg-slate-950/75 border border-amber-500/20 font-sans text-[11px] text-slate-300 leading-relaxed flex items-start gap-2">
        <Lightbulb className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
        <span>
          Room lights &amp; smart sockets (
          <span className="text-amber-200">&ldquo;আমার ঘরের লাইট অন করো&rdquo;</span>,{' '}
          <span className="text-amber-200">&ldquo;Turn off bedroom socket&rdquo;</span>) run through
          a real configured smart-home hub and stay completely separate from your phone&apos;s camera
          flashlight (<span className="text-cyan-200">&ldquo;টর্চ জ্বালাও&rdquo;</span>). Zoni never
          fakes ON/OFF success without verified device confirmation.
        </span>
      </div>

      {/* Provider Configuration Form */}
      <form onSubmit={(e) => void handleSaveConfig(e)} className="space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label htmlFor="smart-socket-provider" className="text-[10px] text-slate-400 block uppercase">
              Smart Home Provider
            </label>
            <select
              id="smart-socket-provider"
              data-testid="smart-socket-provider-select"
              value={provider}
              onChange={(e) => setProvider(e.target.value as SmartSocketProviderId)}
              className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-950 border border-amber-500/35 text-xs text-amber-100 focus:outline-none focus:border-amber-400"
            >
              <option value="unconfigured">Not Configured</option>
              {SMART_SOCKET_PROVIDERS.map((meta) => (
                <option key={meta.id} value={meta.id}>
                  {meta.displayName}
                </option>
              ))}
            </select>
          </div>

          {(provider === 'home_assistant' || provider === 'sonoff_ewelink') && (
            <div className="space-y-1">
              <label htmlFor="smart-socket-base-url" className="text-[10px] text-slate-400 block uppercase">
                {provider === 'home_assistant' ? 'Home Assistant Hub URL' : 'Sonoff DIY LAN URL'}
              </label>
              <input
                id="smart-socket-base-url"
                data-testid="smart-socket-url-input"
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={
                  provider === 'home_assistant'
                    ? 'http://192.168.1.50:8123'
                    : 'http://192.168.1.60:8081'
                }
                className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-950 border border-amber-500/35 text-xs text-amber-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>
          )}

          {provider === 'tuya_smartlife' && (
            <div className="space-y-1">
              <label htmlFor="smart-socket-region" className="text-[10px] text-slate-400 block uppercase">
                Tuya Data Center Region
              </label>
              <select
                id="smart-socket-region"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-950 border border-amber-500/35 text-xs text-amber-100 focus:outline-none focus:border-amber-400"
              >
                <option value="in">India (openapi.tuyain.com)</option>
                <option value="eu">Central Europe (openapi.tuyaeu.com)</option>
                <option value="us">Western America (openapi.tuyaus.com)</option>
                <option value="cn">China (openapi.tuyacn.com)</option>
              </select>
            </div>
          )}
        </div>

        {provider === 'home_assistant' && (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="smart-socket-token" className="text-[10px] text-slate-400 uppercase">
                Long-Lived Access Token
              </label>
              {tokenConfigured && (
                <span className="text-[10px] text-emerald-300 flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3" />
                  <span>Stored on server</span>
                </span>
              )}
            </div>
            <input
              id="smart-socket-token"
              type="password"
              autoComplete="off"
              value={accessTokenDraft}
              onChange={(e) => setAccessTokenDraft(e.target.value)}
              placeholder={
                tokenConfigured
                  ? 'Leave blank to keep stored token, or paste a new token'
                  : 'Paste Home Assistant Long-Lived Access Token'
              }
              className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-950 border border-amber-500/35 text-xs text-amber-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
            />
          </div>
        )}

        {provider === 'tuya_smartlife' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="smart-socket-tuya-id" className="text-[10px] text-slate-400 uppercase">
                  Tuya Cloud Access ID
                </label>
                {accessIdMasked && (
                  <span className="text-[10px] text-emerald-300">{accessIdMasked}</span>
                )}
              </div>
              <input
                id="smart-socket-tuya-id"
                type="text"
                autoComplete="off"
                value={accessId}
                onChange={(e) => setAccessId(e.target.value)}
                placeholder={accessIdMasked ? 'Leave blank to keep stored ID' : 'Tuya Cloud Client ID'}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-950 border border-amber-500/35 text-xs text-amber-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="smart-socket-tuya-secret" className="text-[10px] text-slate-400 uppercase">
                  Tuya Cloud Access Secret
                </label>
                {tokenConfigured && (
                  <span className="text-[10px] text-emerald-300">Stored on server</span>
                )}
              </div>
              <input
                id="smart-socket-tuya-secret"
                type="password"
                autoComplete="off"
                value={accessSecretDraft}
                onChange={(e) => setAccessSecretDraft(e.target.value)}
                placeholder={tokenConfigured ? 'Leave blank to keep stored secret' : 'Tuya Cloud Secret'}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-950 border border-amber-500/35 text-xs text-amber-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>
          </div>
        )}

        {isBridgeOnly && providerMeta && (
          <div className="p-2.5 rounded-lg bg-amber-950/35 border border-amber-500/35 text-amber-200 font-sans text-[11px] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>{providerMeta.setupSummary}</span>
          </div>
        )}

        {/* Action Buttons Row */}
        <div className="flex flex-wrap gap-2 pt-1 font-hud">
          <button
            type="submit"
            disabled={busyAction !== null}
            data-testid="smart-socket-save-btn"
            className="min-h-[44px] px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{busyAction === 'save' ? 'SAVING...' : 'SAVE SETUP'}</span>
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            data-testid="smart-socket-discover-btn"
            onClick={() => void handleDiscoverDevices()}
            className="min-h-[44px] px-3 py-2 rounded-lg border border-cyan-500/45 bg-cyan-950/50 hover:bg-cyan-900/60 text-cyan-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Search className="w-3.5 h-3.5" />
            <span>{busyAction === 'discover' ? 'DISCOVERING...' : 'DISCOVER DEVICES'}</span>
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            data-testid="smart-socket-status-btn"
            onClick={() => void handleCheckAllStatus()}
            className="min-h-[44px] px-3 py-2 rounded-lg border border-emerald-500/45 bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'status' ? 'animate-spin' : ''}`} />
            <span>{busyAction === 'status' ? 'CHECKING...' : 'CHECK LIVE STATUS'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowAddDevice((prev) => !prev)}
            className="min-h-[44px] px-3 py-2 rounded-lg border border-amber-500/40 bg-slate-950 hover:bg-slate-900 text-amber-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showAddDevice ? 'HIDE ADD FORM' : 'ADD DEVICE'}</span>
          </button>
        </div>
      </form>

      {/* Missing Requirements (Honest Setup Guide) */}
      {missingRequirements.length > 0 && (
        <div
          data-testid="smart-socket-missing-requirements"
          className="p-2.5 rounded-lg bg-slate-950/85 border border-amber-500/25 space-y-1 font-sans text-[11px]"
        >
          <div className="text-[10px] font-mono uppercase tracking-wider text-amber-300 font-bold">
            Required Setup Steps
          </div>
          <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
            {missingRequirements.map((req, idx) => (
              <li key={idx}>{req}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          data-testid="smart-socket-feedback"
          className={`p-2.5 rounded-lg border font-sans text-[11px] flex items-start gap-2 ${
            feedback.ok
              ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
          }`}
        >
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Add Device Inline Form */}
      {showAddDevice && (
        <form
          onSubmit={(e) => void handleAddDevice(e)}
          className="p-3 rounded-lg bg-slate-950/90 border border-cyan-500/30 space-y-2.5"
        >
          <div className="text-[10px] font-mono uppercase text-cyan-300 font-bold">
            Register Real Smart Socket / Light Entity
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Device Name (e.g. Bedroom Main Light)"
              className="min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
            <select
              value={newRoom}
              onChange={(e) => setNewRoom(e.target.value)}
              className="min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
            >
              {ROOM_OPTIONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={newExternalId}
              onChange={(e) => setNewExternalId(e.target.value)}
              placeholder="Entity / Device ID (e.g. light.bedroom_main)"
              className="min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
            <select
              value={newEntityType}
              onChange={(e) => setNewEntityType(e.target.value as 'light' | 'switch' | 'socket')}
              className="min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-cyan-400"
            >
              <option value="light">Smart Light</option>
              <option value="switch">Smart Switch</option>
              <option value="socket">Smart Socket / Plug</option>
            </select>
            <input
              type="text"
              value={newAliases}
              onChange={(e) => setNewAliases(e.target.value)}
              placeholder="Voice aliases (e.g. বেডরুম, ঘরের বাতি)"
              className="min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
            {provider === 'sonoff_ewelink' && (
              <input
                type="url"
                value={newDeviceHost}
                onChange={(e) => setNewDeviceHost(e.target.value)}
                placeholder="Optional Device LAN URL (http://192.168.1.60:8081)"
                className="min-h-[44px] px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
              />
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busyAction !== null}
              className="min-h-[44px] px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-hud text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              SAVE DEVICE
            </button>
            <button
              type="button"
              onClick={() => setShowAddDevice(false)}
              className="min-h-[44px] px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-900 text-slate-300 font-hud text-xs font-bold cursor-pointer"
            >
              CANCEL
            </button>
          </div>
        </form>
      )}

      {/* Registered Devices & Manual Verified ON/OFF Controls */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[10px] text-slate-400 uppercase">
          <span>Registered Devices ({devices.length})</span>
          <span>Live Verified Control</span>
        </div>

        {devices.length === 0 ? (
          <div className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 font-sans text-[11px] text-slate-400">
            No smart light or socket devices registered yet. Configure a hub above and tap{' '}
            <span className="text-cyan-300 font-medium">Discover Devices</span> or{' '}
            <span className="text-amber-300 font-medium">Add Device</span>.
          </div>
        ) : (
          <div className="space-y-2">
            {devices.map((dev) => {
              const stateCls =
                dev.powerState === 'on'
                  ? 'text-emerald-300 border-emerald-500/40 bg-emerald-950/50'
                  : dev.powerState === 'off'
                  ? 'text-slate-300 border-slate-600 bg-slate-900'
                  : 'text-amber-300 border-amber-500/40 bg-amber-950/40';
              return (
                <div
                  key={dev.id}
                  data-testid={`smart-socket-device-${dev.id}`}
                  className="p-2.5 rounded-lg bg-slate-950/85 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-hud text-xs font-bold text-slate-100 truncate">
                        {dev.name}
                      </span>
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${stateCls}`}>
                        {dev.powerState.toUpperCase()}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {dev.room} · {dev.entityType}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-500 truncate">
                      ID: {dev.externalId}
                      {dev.aliases.length > 0 ? ` · Aliases: ${dev.aliases.join(', ')}` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 font-hud">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleControlDevice(dev, 'on')}
                      className="min-h-[44px] px-3 py-1.5 rounded-lg border border-emerald-500/50 bg-emerald-950/60 hover:bg-emerald-900/70 text-emerald-200 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Power className="w-3.5 h-3.5" />
                      <span>{busyAction === `${dev.id}:on` ? '...' : 'ON'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleControlDevice(dev, 'off')}
                      className="min-h-[44px] px-3 py-1.5 rounded-lg border border-slate-600 bg-slate-900 hover:bg-slate-800 text-slate-200 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Power className="w-3.5 h-3.5" />
                      <span>{busyAction === `${dev.id}:off` ? '...' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      aria-label={`Remove ${dev.name}`}
                      onClick={() => void handleRemoveDevice(dev.id)}
                      className="min-h-[44px] min-w-[44px] px-2 py-1.5 rounded-lg border border-rose-500/35 bg-rose-950/40 hover:bg-rose-900/50 text-rose-300 flex items-center justify-center cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
