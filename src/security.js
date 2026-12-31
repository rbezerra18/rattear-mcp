/**
 * Security, CORS, body-size guard, and edge rate limiting for Rattear MCP & REST Worker.
 * Zero PII logging: never logs request bodies, participant names, or item descriptions.
 */

import { LIMITS, ValidationError } from './validation.js';

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_REQUESTS = 60;
const MAX_TRACKED_KEYS = 2000;

// In-isolate fallback rate limiter (defense-in-depth alongside Cloudflare Rate Limiting binding)
const isolateBuckets = new Map();

export function resetRateLimiterForTests() {
  isolateBuckets.clear();
}

export function getClientKey(request) {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp) return `ip:${cfIp.trim()}`;
  const xff = request.headers.get('X-Forwarded-For');
  if (xff) return `ip:${xff.split(',')[0].trim()}`;
  return 'ip:local';
}

export async function checkRateLimit(request, env = {}) {
  const key = getClientKey(request);

  // 1. Prefer native Cloudflare Workers Rate Limiting binding if bound
  if (env && env.RATE_LIMITER && typeof env.RATE_LIMITER.limit === 'function') {
    const outcome = await env.RATE_LIMITER.limit({ key });
    if (!outcome.success) {
      return { allowed: false, retryAfterSeconds: 60 };
    }
  }

  // 2. Lightweight in-isolate sliding-window guard
  const maxReq = Number(env?.RATE_LIMIT_MAX) > 0 ? Number(env.RATE_LIMIT_MAX) : DEFAULT_MAX_REQUESTS;
  const windowMs = Number(env?.RATE_LIMIT_WINDOW_MS) > 0 ? Number(env.RATE_LIMIT_WINDOW_MS) : DEFAULT_WINDOW_MS;
  const now = Date.now();

  if (isolateBuckets.size > MAX_TRACKED_KEYS) {
    for (const [bucketKey, entry] of isolateBuckets.entries()) {
      if (now >= entry.resetAt) isolateBuckets.delete(bucketKey);
    }
  }

  let entry = isolateBuckets.get(key);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + windowMs };
    isolateBuckets.set(key, entry);
  }

  entry.count += 1;
  if (entry.count > maxReq) {
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return { allowed: false, retryAfterSeconds, remaining: 0, limit: maxReq };
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(0, maxReq - entry.count),
    limit: maxReq,
  };
}

export function buildSecurityHeaders({ cacheControl = 'no-store', contentType = 'application/json; charset=utf-8' } = {}) {
  const headers = new Headers();
  if (contentType) {
    headers.set('Content-Type', contentType);
  }
  headers.set('Cache-Control', cacheControl);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  // Public stateless API/MCP without cookies or credentials
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version');
  headers.set('Access-Control-Expose-Headers', 'Mcp-Session-Id, MCP-Protocol-Version, X-RateLimit-Limit, X-RateLimit-Remaining');
  headers.set('Access-Control-Max-Age', '86400');

  return headers;
}

export function jsonResponse(data, status = 200, options = {}) {
  const headers = buildSecurityHeaders(options);
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers.set(k, String(v));
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export async function readJsonBodyStrict(request) {
  const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    const err = new ValidationError('Content-Type must be "application/json".', 'Content-Type', 'UNSUPPORTED_MEDIA_TYPE');
    err.status = 415;
    throw err;
  }

  const declaredLen = Number(request.headers.get('Content-Length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > LIMITS.MAX_BODY_BYTES) {
    const err = new ValidationError(
      `Request body exceeds maximum size of ${LIMITS.MAX_BODY_BYTES} bytes.`,
      'body',
      'PAYLOAD_TOO_LARGE'
    );
    err.status = 413;
    throw err;
  }

  const buf = await request.arrayBuffer();
  if (buf.byteLength > LIMITS.MAX_BODY_BYTES) {
    const err = new ValidationError(
      `Request body exceeds maximum size of ${LIMITS.MAX_BODY_BYTES} bytes.`,
      'body',
      'PAYLOAD_TOO_LARGE'
    );
    err.status = 413;
    throw err;
  }

  if (buf.byteLength === 0) {
    throw new ValidationError('Request body cannot be empty.', 'body', 'EMPTY_BODY');
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new ValidationError('Request body is not valid JSON.', 'body', 'INVALID_JSON');
  }
}
