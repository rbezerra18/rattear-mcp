/**
 * Rattear Public API & Streamable HTTP MCP Server (Cloudflare Worker)
 * Host: https://mcp.rattear.app
 *
 * Routes:
 * - GET  /                              Service overview & links
 * - GET  /api/v1/health                 Health & capability status
 * - GET  /openapi.json                  OpenAPI 3.1 specification
 * - GET  /.well-known/mcp.json          MCP discovery metadata
 * - POST /api/v1/split-bill             Itemized bill split with proportional tip & discount
 * - POST /api/v1/calculate-settlement   Minimum-transfer group debt settlement
 * - POST /mcp                           Streamable HTTP MCP JSON-RPC 2.0 endpoint
 * - GET  /mcp                           405 for SSE stream probes; info JSON otherwise
 * - DELETE /mcp                         Stateless session teardown (204)
 */

import { calculateSettlement, splitBill } from './math.js';
import {
  DEFAULT_PROTOCOL_VERSION,
  MCP_TOOLS,
  SERVER_INFO,
  SUPPORTED_PROTOCOL_VERSIONS,
  buildWellKnownMcp,
  handleMcpRpcMessage,
} from './mcp.js';
import { buildOpenApiSpec } from './openapi.js';
import {
  buildSecurityHeaders,
  checkRateLimit,
  jsonResponse,
  readJsonBodyStrict,
} from './security.js';
import { ValidationError } from './validation.js';

function rateLimitResponse(retryAfterSeconds, isMcp = false) {
  const payload = isMcp
    ? {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32000,
          message: 'Too many requests. Please slow down and try again shortly.',
          data: { code: 'RATE_LIMIT_EXCEEDED', retryAfterSeconds },
        },
      }
    : {
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests. Please slow down and try again shortly.',
          retryAfterSeconds,
        },
      };

  return jsonResponse(payload, 429, {
    cacheControl: 'no-store',
    extraHeaders: { 'Retry-After': retryAfterSeconds },
  });
}

function errorResponse(err) {
  if (err instanceof ValidationError) {
    return jsonResponse(
      {
        error: {
          code: err.code || 'INVALID_INPUT',
          message: err.message,
          ...(err.field ? { field: err.field } : {}),
        },
      },
      err.status || 400,
      { cacheControl: 'no-store' }
    );
  }
  return jsonResponse(
    {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Unexpected server error.',
      },
    },
    500,
    { cacheControl: 'no-store' }
  );
}

function normalizePath(pathname) {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const path = normalizePath(url.pathname);
    const method = request.method.toUpperCase();
    const origin = `${url.protocol}//${url.host}`;

    // CORS preflight
    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: buildSecurityHeaders({ cacheControl: 'public, max-age=86400', contentType: null }),
      });
    }

    // Static / discovery GET endpoints (no rate-limit penalty needed, cacheable)
    if (method === 'GET' && path === '/') {
      return jsonResponse(
        {
          name: SERVER_INFO.name,
          title: SERVER_INFO.title,
          version: SERVER_INFO.version,
          mode: 'read-only',
          piiStored: false,
          documentation: 'https://rattear.app/mcp/',
          privacyPolicy: 'https://rattear.app/en/mcp/#privacy',
          endpoints: {
            mcp: `${origin}/mcp`,
            mcpDiscovery: `${origin}/.well-known/mcp.json`,
            openapi: `${origin}/openapi.json`,
            health: `${origin}/api/v1/health`,
            splitBill: `${origin}/api/v1/split-bill`,
            calculateSettlement: `${origin}/api/v1/calculate-settlement`,
          },
          tools: MCP_TOOLS.map((t) => t.name),
        },
        200,
        { cacheControl: 'public, max-age=3600' }
      );
    }

    if (method === 'GET' && path === '/api/v1/health') {
      return jsonResponse(
        {
          status: 'ok',
          service: SERVER_INFO.name,
          version: SERVER_INFO.version,
          mode: 'read-only',
          piiStored: false,
          endpoints: {
            mcp: '/mcp',
            openapi: '/openapi.json',
            discovery: '/.well-known/mcp.json',
            splitBill: '/api/v1/split-bill',
            calculateSettlement: '/api/v1/calculate-settlement',
          },
        },
        200,
        { cacheControl: 'no-store' }
      );
    }

    if (method === 'GET' && path === '/openapi.json') {
      return jsonResponse(buildOpenApiSpec(origin), 200, { cacheControl: 'public, max-age=3600' });
    }

    if (method === 'GET' && path === '/.well-known/mcp.json') {
      return jsonResponse(buildWellKnownMcp(origin), 200, { cacheControl: 'public, max-age=3600' });
    }

    if (method === 'GET' && path === '/.well-known/openai-apps-challenge' && env?.OPENAI_APPS_CHALLENGE) {
      return new Response(String(env.OPENAI_APPS_CHALLENGE).trim(), {
        status: 200,
        headers: buildSecurityHeaders({ cacheControl: 'no-store', contentType: 'text/plain; charset=utf-8' }),
      });
    }

    // Streamable HTTP MCP stateless GET/DELETE handling
    if (path === '/mcp' && method === 'DELETE') {
      return new Response(null, {
        status: 204,
        headers: buildSecurityHeaders({ cacheControl: 'no-store', contentType: null }),
      });
    }

    if (path === '/mcp' && method === 'GET') {
      const accept = (request.headers.get('Accept') || '').toLowerCase();
      if (accept.includes('text/event-stream')) {
        // Stateless MCP server does not push unsolicited SSE streams on GET
        return jsonResponse(
          {
            error: {
              code: 'METHOD_NOT_ALLOWED',
              message: 'This stateless MCP server handles JSON-RPC over POST /mcp; SSE GET streams are not used.',
            },
          },
          405,
          {
            cacheControl: 'no-store',
            extraHeaders: { Allow: 'POST, DELETE, OPTIONS' },
          }
        );
      }
      return jsonResponse(buildWellKnownMcp(origin), 200, { cacheControl: 'public, max-age=3600' });
    }

    // Edge rate limiting on all POST compute endpoints
    if (method === 'POST' && (path === '/mcp' || path === '/api/v1/split-bill' || path === '/api/v1/calculate-settlement')) {
      const rl = await checkRateLimit(request, env);
      if (!rl.allowed) {
        return rateLimitResponse(rl.retryAfterSeconds, path === '/mcp');
      }

      const rateHeaders = rl.limit
        ? {
            'X-RateLimit-Limit': rl.limit,
            'X-RateLimit-Remaining': rl.remaining,
          }
        : {};

      try {
        const body = await readJsonBodyStrict(request);

        if (path === '/api/v1/split-bill') {
          const result = splitBill(body);
          return jsonResponse(result, 200, { cacheControl: 'no-store', extraHeaders: rateHeaders });
        }

        if (path === '/api/v1/calculate-settlement') {
          const result = calculateSettlement(body);
          return jsonResponse(result, 200, { cacheControl: 'no-store', extraHeaders: rateHeaders });
        }

        if (path === '/mcp') {
          const clientHeaderVersion = (request.headers.get('MCP-Protocol-Version') || '').trim();
          const negotiatedFallback = SUPPORTED_PROTOCOL_VERSIONS.includes(clientHeaderVersion)
            ? clientHeaderVersion
            : DEFAULT_PROTOCOL_VERSION;

          // Support single JSON-RPC message or JSON-RPC batch array
          if (Array.isArray(body)) {
            if (body.length === 0 || body.length > 20) {
              return jsonResponse(
                {
                  jsonrpc: '2.0',
                  id: null,
                  error: { code: -32600, message: 'Invalid Request: batch must contain 1 to 20 messages.' },
                },
                400,
                { cacheControl: 'no-store', extraHeaders: rateHeaders }
              );
            }
            const responses = [];
            let protocolVersion = negotiatedFallback;
            for (const msg of body) {
              const handled = handleMcpRpcMessage(msg);
              if (handled.protocolVersion) protocolVersion = handled.protocolVersion;
              if (!handled.notification && handled.response) {
                responses.push(handled.response);
              }
            }
            if (responses.length === 0) {
              return new Response(null, {
                status: 202,
                headers: buildSecurityHeaders({ cacheControl: 'no-store', contentType: null }),
              });
            }
            return jsonResponse(responses, 200, {
              cacheControl: 'no-store',
              extraHeaders: { ...rateHeaders, 'MCP-Protocol-Version': protocolVersion },
            });
          }

          const handled = handleMcpRpcMessage(body);
          if (handled.notification) {
            return new Response(null, {
              status: 202,
              headers: buildSecurityHeaders({ cacheControl: 'no-store', contentType: null }),
            });
          }
          return jsonResponse(handled.response, 200, {
            cacheControl: 'no-store',
            extraHeaders: {
              ...rateHeaders,
              'MCP-Protocol-Version': handled.protocolVersion || negotiatedFallback,
            },
          });
        }
      } catch (err) {
        if (path === '/mcp' && err instanceof ValidationError) {
          const rpcCode = err.code === 'INVALID_JSON' ? -32700 : -32600;
          return jsonResponse(
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: rpcCode, message: err.message },
            },
            err.status || 400,
            { cacheControl: 'no-store', extraHeaders: rateHeaders }
          );
        }
        return errorResponse(err);
      }
    }

    // Method not allowed on known paths
    if (path === '/api/v1/split-bill' || path === '/api/v1/calculate-settlement') {
      return jsonResponse(
        { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST with Content-Type: application/json.' } },
        405,
        { cacheControl: 'no-store', extraHeaders: { Allow: 'POST, OPTIONS' } }
      );
    }

    return jsonResponse(
      {
        error: {
          code: 'NOT_FOUND',
          message: `Route "${path}" not found. See GET /openapi.json or https://rattear.app/mcp/.`,
        },
      },
      404,
      { cacheControl: 'no-store' }
    );
  },
};
