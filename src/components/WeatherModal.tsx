import React, { useState, useEffect, useCallback } from 'react';
import {
  CloudRain,
  Sun,
  CloudLightning,
  Wind,
  Droplets,
  MapPin,
  Search,
  RefreshCw,
  X,
  AlertTriangle,
  Loader2,
  Umbrella,
} from 'lucide-react';
import { SupportedLanguage } from '../types';
import { buildApiUrl, buildBackendAuthHeaders } from '../utils/apiConfig';
import type { LiveWeatherReport } from '../utils/weatherService';

interface WeatherModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeLanguage: SupportedLanguage;
  initialReport?: LiveWeatherReport | null;
  onReportLoaded?: (report: LiveWeatherReport) => void;
}

const SAVED_CITY_KEY = 'zoni_weather_last_city';

export const WeatherModal: React.FC<WeatherModalProps> = ({
  isOpen,
  onClose,
  activeLanguage,
  initialReport = null,
  onReportLoaded,
}) => {
  const [report, setReport] = useState<LiveWeatherReport | null>(initialReport);
  const [cityInput, setCityInput] = useState(() => {
    try {
      return window.localStorage.getItem(SAVED_CITY_KEY) || '';
    } catch {
      return '';
    }
  });
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (initialReport) setReport(initialReport);
  }, [initialReport]);

  const fetchByParams = useCallback(
    async (params: { city?: string; lat?: number; lon?: number }) => {
      setLoading(true);
      setErrorText(null);
      try {
        const qs = new URLSearchParams();
        if (params.city) qs.set('city', params.city);
        if (typeof params.lat === 'number' && typeof params.lon === 'number') {
          qs.set('lat', String(params.lat));
          qs.set('lon', String(params.lon));
        }
        qs.set('lang', activeLanguage);

        const resp = await fetch(buildApiUrl(`/api/weather?${qs.toString()}`), {
          headers: buildBackendAuthHeaders({ Accept: 'application/json' }),
        });
        const data = await resp.json();
        if (!resp.ok || !data?.report) {
          setErrorText(data?.error || 'Could not load live weather right now.');
        } else {
          const loaded = data.report as LiveWeatherReport;
          setReport(loaded);
          onReportLoaded?.(loaded);
          if (params.city) {
            try {
              window.localStorage.setItem(SAVED_CITY_KEY, params.city);
            } catch {
              // ignore storage quota errors
            }
          }
        }
      } catch (err: any) {
        setErrorText(err?.message || 'Network error while fetching live weather.');
      } finally {
        setLoading(false);
      }
    },
    [activeLanguage, onReportLoaded]
  );

  const handleUseGps = useCallback(() => {
    if (!navigator.geolocation) {
      setErrorText('GPS geolocation is unavailable in this browser. Enter a city name instead.');
      return;
    }
    setLoading(true);
    setErrorText(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void fetchByParams({ lat: pos.coords.latitude, lon: pos.coords.longitude });
      },
      () => {
        setLoading(false);
        setErrorText(
          activeLanguage === 'bn-BD'
            ? 'লোকেশন পারমিশন পাওয়া যায়নি। নিচে আপনার শহরের নাম লিখে সার্চ করুন।'
            : 'Location access denied. Enter your city name manually below.'
        );
      },
      { enableHighAccuracy: false, timeout: 7000 }
    );
  }, [activeLanguage, fetchByParams]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    if (!report && !loading) {
      if (cityInput.trim()) {
        void fetchByParams({ city: cityInput.trim() });
      } else {
        void fetchByParams({ city: 'Kolkata' });
      }
    }
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose, report, loading, cityInput, fetchByParams]);

  if (!isOpen) return null;

  const isBn = activeLanguage === 'bn-BD';
  const isHi = activeLanguage === 'hi-IN';

  return (
    <div
      className="zoni-modal-backdrop bg-black/80 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="zoni-weather-modal-title"
    >
      <div className="zoni-modal-card max-w-2xl bg-slate-950 border-2 border-cyan-500/45 rounded-2xl shadow-[0_0_55px_rgba(6,182,212,0.28)]">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between p-4 border-b border-cyan-500/20 bg-slate-900/75">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-cyan-950/80 border border-cyan-400/50 flex items-center justify-center text-cyan-300">
              <CloudRain className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3
                id="zoni-weather-modal-title"
                className="font-sci-fi text-sm font-bold tracking-wider text-cyan-100 uppercase truncate"
              >
                ZONI LIVE WEATHER INTELLIGENCE
              </h3>
              <p className="text-[11px] font-hud text-cyan-300/75 truncate">
                Real-Time Forecast · Rain &amp; Storm Alerts · 7-Day Outlook
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Weather Panel"
            className="p-1.5 rounded-lg border border-cyan-500/30 text-cyan-400 hover:bg-cyan-950/50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="zoni-modal-scroll p-4 space-y-4">
          {/* City Search + GPS Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (cityInput.trim()) void fetchByParams({ city: cityInput.trim() });
            }}
            className="flex flex-wrap gap-2"
          >
            <input
              type="text"
              value={cityInput}
              onChange={(e) => setCityInput(e.target.value)}
              placeholder={isBn ? 'শহরের নাম লিখুন (যেমন: Kolkata, Dhaka)...' : 'Enter city name (e.g., Kolkata, Dhaka, Delhi)...'}
              className="flex-1 min-w-[160px] px-3 py-2 rounded-xl bg-slate-900 border border-cyan-500/35 text-xs text-cyan-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              disabled={loading || !cityInput.trim()}
              className="px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-hud font-bold flex items-center gap-1.5 disabled:opacity-40"
            >
              <Search className="w-3.5 h-3.5" />
              <span>SEARCH</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={handleUseGps}
              className="px-3 py-2 rounded-xl border border-emerald-500/40 bg-emerald-950/40 hover:bg-emerald-900/50 text-emerald-300 text-xs font-hud font-bold flex items-center gap-1.5 disabled:opacity-40"
              title="Use current GPS location"
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>GPS</span>
            </button>
            {report && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void fetchByParams({ lat: report.latitude, lon: report.longitude, city: report.locationName })}
                className="p-2 rounded-xl border border-cyan-500/30 bg-slate-900 text-cyan-300 hover:border-cyan-400"
                title="Refresh live weather"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
          </form>

          {errorText && (
            <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-rose-200 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorText}</span>
            </div>
          )}

          {loading && !report && (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-cyan-300">
              <Loader2 className="w-7 h-7 animate-spin" />
              <span className="text-xs font-mono">FETCHING LIVE METEOROLOGICAL DATA...</span>
            </div>
          )}

          {report && (
            <>
              {/* Severe Weather Alerts */}
              {report.alerts.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-950/50 border border-amber-500/50 text-amber-200 text-xs space-y-1">
                  <div className="font-hud font-bold text-amber-300 flex items-center gap-1.5">
                    <CloudLightning className="w-4 h-4 text-amber-400" />
                    <span>SEVERE WEATHER ALERT</span>
                  </div>
                  {report.alerts.map((alert, i) => (
                    <p key={i}>{alert}</p>
                  ))}
                </div>
              )}

              {/* Current Weather Hero Card */}
              <div className="p-4 rounded-2xl bg-gradient-to-br from-slate-900 via-cyan-950/35 to-slate-950 border border-cyan-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-1.5 text-cyan-300 text-xs font-hud">
                    <MapPin className="w-3.5 h-3.5" />
                    <span className="font-bold">{report.locationName}</span>
                  </div>
                  <div className="flex items-baseline gap-3 mt-1">
                    <span className="font-sci-fi text-4xl font-black text-white">
                      {Math.round(report.current.temperatureC)}°C
                    </span>
                    <span className="text-sm text-cyan-200 font-hud">
                      {isBn ? report.current.conditionBn : isHi ? report.current.conditionHi : report.current.conditionEn}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 font-mono mt-1">
                    Feels like {Math.round(report.current.apparentTempC)}°C · Updated{' '}
                    {new Date(report.fetchedAtIso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-2 rounded-xl bg-slate-950/75 border border-cyan-500/20">
                    <Umbrella className="w-4 h-4 text-cyan-400 mx-auto" />
                    <div className="text-xs font-bold text-white mt-1">{report.current.rainProbabilityPct}%</div>
                    <div className="text-[9px] font-mono text-slate-400">RAIN</div>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-950/75 border border-cyan-500/20">
                    <Droplets className="w-4 h-4 text-sky-400 mx-auto" />
                    <div className="text-xs font-bold text-white mt-1">{report.current.humidityPct}%</div>
                    <div className="text-[9px] font-mono text-slate-400">HUMIDITY</div>
                  </div>
                  <div className="p-2 rounded-xl bg-slate-950/75 border border-cyan-500/20">
                    <Wind className="w-4 h-4 text-emerald-400 mx-auto" />
                    <div className="text-xs font-bold text-white mt-1">{Math.round(report.current.windSpeedKmh)} km/h</div>
                    <div className="text-[9px] font-mono text-slate-400">WIND</div>
                  </div>
                </div>
              </div>

              {/* 7-Day Forecast */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono text-cyan-300 uppercase">
                  <span>7-DAY LIVE FORECAST</span>
                  <span className="text-slate-400">SOURCE: OPEN-METEO</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {report.daily.slice(0, 7).map((day, idx) => (
                    <div
                      key={day.date}
                      className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${
                        day.isSevere
                          ? 'bg-amber-950/30 border-amber-500/40'
                          : 'bg-slate-900/65 border-cyan-500/15'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-hud font-bold text-cyan-100 flex items-center gap-1.5">
                          {day.weatherCode >= 95 ? (
                            <CloudLightning className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          ) : day.rainProbabilityPct >= 40 ? (
                            <CloudRain className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                          ) : (
                            <Sun className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                          )}
                          <span>{idx === 0 ? (isBn ? 'আজ' : 'Today') : idx === 1 ? (isBn ? 'আগামীকাল' : 'Tomorrow') : day.date}</span>
                        </div>
                        <div className="text-[10px] text-slate-400 truncate mt-0.5">
                          {isBn ? day.conditionBn : isHi ? day.conditionHi : day.conditionEn} · Rain {day.rainProbabilityPct}%
                        </div>
                      </div>
                      <div className="text-right font-mono text-xs shrink-0">
                        <span className="text-white font-bold">{Math.round(day.tempMaxC)}°</span>
                        <span className="text-slate-500 mx-1">/</span>
                        <span className="text-cyan-300">{Math.round(day.tempMinC)}°</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
