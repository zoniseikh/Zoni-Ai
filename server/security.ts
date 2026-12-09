/**
 * Zoni AI — Backend Security, Rate Limiting, CORS, Auth & URL Validation Middleware.
 *
 * Implements:
 * - Per-IP sliding-window HTTP rate limiting & WebSocket connection/message throttling
 * - Strict CORS origin policy (no wildcard `*` on authenticated endpoints; preserves Android WebView & Capacitor)
 * - Timing-safe optional Bearer token authentication (`ZONI_API_TOKEN`)
 * - SSRF-safe URL validation blocking cloud metadata endpoints (169.254.169.254, metadata.google.internal)
 * - Secret redaction for logs and error responses
 */

import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

const CLOUD_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'fd00:ec2::254',
  '0.0.0.0',
  '::',
]);

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
  'https://localhost',
  'http://localhost',
  'https://appassets.androidplatform.net',
  'capacitor://localhost',
  'ionic://localhost',
  'null', // Android WebView file:// local asset origin
]);

export function redactSecretsFromText(raw: string): string {
  let cleaned = String(raw || '');
  const envSecrets = [
    process.env.GEMINI_API_KEY,
    process.env.ZONI_API_TOKEN,
    process.env.ZONI_HA_TOKEN,
    process.env.ZONI_TUYA_ACCESS_SECRET,
  ];
  for (const secret of envSecrets) {
    if (secret && secret.trim().length > 4) {
      cleaned = cleaned.split(secret.trim()).join('[REDACTED]');
    }
  }
  cleaned = cleaned.replace(/AIza[0-9A-Za-z_\-]{12,}/g, '[REDACTED]');
  cleaned = cleaned.replace(/AQ\.[0-9A-Za-z._\-]{12,}/g, '[REDACTED]');
  cleaned = cleaned.replace(/Bearer\s+[A-Za-z0-9._\-~+/]+=*/gi, 'Bearer [REDACTED]');
  cleaned = cleaned.replace(/(?:api_?key|token|secret|password|authorization)=([^&\s]+)/gi, '$1=[REDACTED]');
  cleaned = cleaned.replace(/key=[A-Za-z0-9._\-~+=]+/gi, 'key=[REDACTED]');
  return cleaned;
}

export function maskSecretValue(raw: string | undefined): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.length <= 6) return '••••••';
  return `${clean.slice(0, 3)}••••${clean.slice(-3)}`;
}

export function isServerAuthTokenConfigured(): boolean {
  return Boolean(process.env.ZONI_API_TOKEN?.trim());
}

export function timingSafeTokenEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractRequestAuthToken(req: {
  headers: Record<string, string | string[] | undefined>;
  url?: string;
}): string {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]) return match[1].trim();
  }
  const altHeader = req.headers['x-zoni-token'];
  if (typeof altHeader === 'string' && altHeader.trim()) {
    return altHeader.trim();
  }
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const qToken = parsed.searchParams.get('token');
      if (qToken && qToken.trim()) return qToken.trim();
    } catch {
      // ignore malformed URL
    }
  }
  return '';
}

export function verifyRequestAuth(req: {
  headers: Record<string, string | string[] | undefined>;
  url?: string;
}): { authorized: boolean; reason?: string } {
  const expected = process.env.ZONI_API_TOKEN?.trim();
  if (!expected) {
    return { authorized: true };
  }
  const provided = extractRequestAuthToken(req);
  if (!provided) {
    return { authorized: false, reason: 'Missing Authorization Bearer token.' };
  }
  if (!timingSafeTokenEquals(provided, expected)) {
    return { authorized: false, reason: 'Invalid authentication token.' };
  }
  return { authorized: true };
}

export function createApiAuthMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS' || req.path === '/health') {
      return next();
    }
    const check = verifyRequestAuth(req);
    if (!check.authorized) {
      return res.status(401).json({
        error: check.reason || 'Unauthorized',
        code: 'UNAUTHORIZED',
        authRequired: true,
      });
    }
    next();
  };
}

export function getAllowedOriginsSet(): Set<string> {
  const origins = new Set(DEFAULT_ALLOWED_ORIGINS);
  const configured = (process.env.ALLOWED_ORIGINS || '').split(',');
  for (const item of configured) {
    const clean = item.trim();
    if (clean && clean !== '*') {
      origins.add(clean);
    }
  }
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    try {
      origins.add(new URL(appUrl).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }
  return origins;
}

export function isOriginAllowed(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (!origin) return true; // Native Android OkHttp / server-to-server requests omit Origin
  const trimmed = origin.trim();
  if (!trimmed) return true;

  const allowedSet = getAllowedOriginsSet();
  if (allowedSet.has(trimmed)) return true;

  // Allow exact same-origin requests matching the incoming Host header (Cloud Run / AI Studio preview)
  if (hostHeader) {
    try {
      const originUrl = new URL(trimmed);
      if (originUrl.host.toLowerCase() === hostHeader.toLowerCase()) {
        return true;
      }
      if (
        originUrl.hostname === 'localhost' ||
        originUrl.hostname === '127.0.0.1' ||
        originUrl.hostname.endsWith('.run.app')
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function createSecurityHeadersAndCorsMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self)');

    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const host = typeof req.headers.host === 'string' ? req.headers.host : undefined;

    if (origin) {
      if (isOriginAllowed(origin, host)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Zoni-Token');
      } else if (req.path.startsWith('/api/')) {
        return res.status(403).json({
          error: 'Origin not permitted by CORS policy.',
          code: 'CORS_ORIGIN_BLOCKED',
        });
      }
    }

    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  };
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxBuckets = 2000;

  constructor(private readonly options: RateLimitOptions) {}

  public check(clientKey: string, nowMs: number = Date.now()): {
    allowed: boolean;
    remaining: number;
    retryAfterSec: number;
  } {
    const key = `${this.options.keyPrefix || 'rl'}:${clientKey || 'unknown'}`;
    const cutoff = nowMs - this.options.windowMs;
    const existing = this.buckets.get(key) || [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= this.options.maxRequests) {
      const oldest = active[0] || nowMs;
      const retryAfterMs = Math.max(1000, this.options.windowMs - (nowMs - oldest));
      this.buckets.set(key, active);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
      };
    }

    active.push(nowMs);
    this.buckets.set(key, active);

    if (this.buckets.size > this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey) this.buckets.delete(oldestKey);
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.options.maxRequests - active.length),
      retryAfterSec: 0,
    };
  }

  public middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const forwarded = typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : '';
      const clientIp = forwarded || req.socket.remoteAddress || 'local';
      const verdict = this.check(clientIp);
      res.setHeader('X-RateLimit-Remaining', String(verdict.remaining));
      if (!verdict.allowed) {
        res.setHeader('Retry-After', String(verdict.retryAfterSec));
        return res.status(429).json({
          error: 'Too many requests. Please slow down and try again shortly.',
          code: 'RATE_LIMITED',
          retryAfterSec: verdict.retryAfterSec,
        });
      }
      next();
    };
  }
}

export function isLoopbackOrLinkLocalHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (CLOUD_METADATA_HOSTS.has(lower)) return true;
  if (lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower.startsWith('127.')) {
    return true;
  }
  if (lower.startsWith('169.254.') || lower.startsWith('fe80:')) {
    return true;
  }
  return false;
}

/**
 * Validates an outbound Smart Home hub / IoT provider URL safely.
 * Always blocks non-HTTP(S) schemes, embedded credentials, and cloud metadata / loopback SSRF targets.
 * Allows user-configured LAN smart-home hubs (192.168.x.x, 10.x.x.x, 172.16-31.x.x, *.local)
 * ONLY when `allowLanHubs` is true.
 */
export function validateSmartHomeEndpointUrl(
  rawUrl: string,
  options: { allowLanHubs?: boolean; allowedHosts?: readonly string[] } = {}
): { valid: boolean; normalizedUrl?: string; reason?: string } {
  const clean = String(rawUrl || '').trim();
  if (!clean) {
    return { valid: false, reason: 'Endpoint URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    return { valid: false, reason: 'Malformed URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Only http:// and https:// endpoints are permitted.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Do not embed credentials inside URLs.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (isLoopbackOrLinkLocalHost(host)) {
    return { valid: false, reason: `Blocked loopback or cloud metadata host "${host}".` };
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const allowed = options.allowedHosts.some((h) => host === h.toLowerCase());
    if (!allowed) {
      return { valid: false, reason: `Host "${host}" is not in the provider allowlist.` };
    }
  } else if (!options.allowLanHubs) {
    // Reject RFC1918 private IPs if LAN hubs are not allowed
    if (
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local')
    ) {
      return { valid: false, reason: `Private network host "${host}" is not permitted for this route.` };
    }
  }

  return { valid: true, normalizedUrl: parsed.toString().replace(/\/+$/, '') };
}

export function createRequestTimeoutMiddleware(timeoutMs: number = 25000) {
  return (req: Request, res: Response, next: NextFunction) => {
    const timer = setTimeout(() => {
      if (!res.headersSent) {
        res.status(504).json({
          error: 'Request timed out on the backend server.',
          code: 'REQUEST_TIMEOUT',
        });
      }
    }, timeoutMs);
    res.on('finish', () => clearTimeout(timer));
    res.on('close', () => clearTimeout(timer));
    next();
  };
}
