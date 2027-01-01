/**
 * OpenAPI 3.1.0 specification for the public Rattear REST API & MCP server.
 */

import { MCP_TOOLS, SERVER_INFO } from './mcp.js';

export function buildOpenApiSpec(origin = 'https://mcp.rattear.app') {
  const base = origin.replace(/\/$/, '');
  const splitTool = MCP_TOOLS.find((t) => t.name === 'split_bill');
  const settlementTool = MCP_TOOLS.find((t) => t.name === 'calculate_settlement');

  return {
    openapi: '3.1.0',
    info: {
      title: 'Rattear Public Bill Splitting & Settlement API',
      version: SERVER_INFO.version,
      summary: 'Free, read-only, zero-PII deterministic bill splitting and minimum-transfer debt settlement API + MCP server.',
      description:
        'Public, stateless REST API and Streamable HTTP MCP server maintained by Rattear (https://rattear.app). Performs exact integer minor-unit calculations with proportional discounts/tips and minimum-transfer debt simplification. Zero PII stored, zero authentication required in v1, rate-limited at the edge.',
      contact: {
        name: 'Rattear',
        url: 'https://rattear.app/mcp/',
        email: 'contato@rattear.app',
      },
      license: {
        name: 'MIT',
        url: 'https://github.com/rbezerra18/rattear-mcp/blob/main/LICENSE',
      },
    },
    servers: [
      {
        url: base,
        description: 'Cloudflare Workers production edge',
      },
    ],
    externalDocs: {
      description: 'Documentation, MCP setup & API Privacy Policy',
      url: 'https://rattear.app/mcp/',
    },
    paths: {
      '/api/v1/health': {
        get: {
          operationId: 'getHealth',
          summary: 'Service health and capability metadata',
          responses: {
            200: {
              description: 'Service is healthy.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      status: { type: 'string', enum: ['ok'] },
                      service: { type: 'string' },
                      version: { type: 'string' },
                      mode: { type: 'string', enum: ['read-only'] },
                      piiStored: { type: 'boolean', enum: [false] },
                      endpoints: { type: 'object' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/split-bill': {
        post: {
          operationId: 'splitBill',
          summary: 'Split a bill item by item with proportional discount and tip',
          description:
            'Calculates each participant share in exact integer minor units (reconciled with Largest Remainder) so per-person totals sum strictly to the grand total. Optionally calculates minimum transfers when paidBy is provided.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: splitTool.inputSchema,
                example: {
                  title: 'Friday Dinner',
                  currency: 'BRL',
                  members: ['Ana', 'Bruno', 'Carla'],
                  items: [
                    { name: 'Pizza Margherita', price: 90, assignedTo: ['Ana', 'Bruno', 'Carla'] },
                    { name: 'Craft Beer', price: 60, assignedTo: ['Ana', 'Bruno'] },
                    { name: 'Sparkling Water', price: 12, assignedTo: ['Carla'] },
                  ],
                  tipPercent: 10,
                  discountPercent: 0,
                  paidBy: 'Ana',
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Itemized bill split calculated successfully.',
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
            400: { description: 'Validation error (invalid currency, negative price, unknown participant, etc.).' },
            413: { description: 'Payload too large (> 64 KB).' },
            415: { description: 'Content-Type must be application/json.' },
            429: { description: 'Rate limit exceeded.' },
          },
        },
      },
      '/api/v1/calculate-settlement': {
        post: {
          operationId: 'calculateSettlement',
          summary: 'Simplify group debts into the fewest possible transfers',
          description:
            'Accepts either a list of group expenses (supporting equal, percentage, and custom amount splits, multiple payers, and optional manual FX rates) or pre-computed zero-sum net balances. Returns exact integer minor-unit transfers.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: settlementTool.inputSchema,
                example: {
                  title: 'Weekend Trip',
                  currency: 'BRL',
                  members: ['Ana', 'Bruno', 'Carla', 'Diego'],
                  rates: { USD: 5.5 },
                  expenses: [
                    {
                      description: 'Hotel',
                      amount: 400,
                      currency: 'USD',
                      paidBy: 'Ana',
                      splitAmong: ['Ana', 'Bruno', 'Carla', 'Diego'],
                    },
                    {
                      description: 'Groceries',
                      amount: 400,
                      currency: 'BRL',
                      paidBy: 'Carla',
                      splitAmong: ['Ana', 'Bruno', 'Carla', 'Diego'],
                    },
                  ],
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Minimum-transfer settlement calculated successfully.',
              content: {
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
            400: { description: 'Validation error (non-zero-sum balances, missing rate, invalid split, etc.).' },
            413: { description: 'Payload too large (> 64 KB).' },
            415: { description: 'Content-Type must be application/json.' },
            429: { description: 'Rate limit exceeded.' },
          },
        },
      },
      '/mcp': {
        post: {
          operationId: 'mcpEndpoint',
          summary: 'Streamable HTTP MCP JSON-RPC 2.0 endpoint',
          description:
            'Stateless Model Context Protocol (MCP) endpoint exposing 4 read-only tools: split_bill, calculate_settlement, explain_split, and create_share_text.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    jsonrpc: { type: 'string', enum: ['2.0'] },
                    id: { anyOf: [{ type: 'string' }, { type: 'integer' }] },
                    method: { type: 'string', enum: ['initialize', 'ping', 'tools/list', 'tools/call', 'notifications/initialized'] },
                    params: { type: 'object' },
                  },
                  required: ['jsonrpc', 'method'],
                },
              },
            },
          },
          responses: {
            200: { description: 'JSON-RPC 2.0 response.' },
            202: { description: 'JSON-RPC 2.0 notification accepted.' },
            429: { description: 'Rate limit exceeded.' },
          },
        },
      },
      '/.well-known/mcp.json': {
        get: {
          operationId: 'getMcpDiscovery',
          summary: 'MCP server discovery metadata',
          responses: {
            200: { description: 'Discovery metadata JSON.' },
          },
        },
      },
    },
  };
}
