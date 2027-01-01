/**
 * Stateless Streamable HTTP Model Context Protocol (MCP) server for Rattear.
 *
 * Implements JSON-RPC 2.0 over POST /mcp with read-only deterministic calculation tools:
 * - split_bill
 * - calculate_settlement
 * - explain_split
 * - create_share_text
 *
 * Zero PII retention, zero account access, readOnlyHint: true, destructiveHint: false.
 */

import { createShareText, explainSplit } from './formatters.js';
import { calculateSettlement, splitBill } from './math.js';
import { ValidationError } from './validation.js';

export const SERVER_INFO = Object.freeze({
  name: 'rattear-mcp',
  title: 'Rattear Bill Splitter & Group Settlement',
  version: '1.0.0',
  websiteUrl: 'https://rattear.app/mcp/',
});

export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);

export const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

export const SERVER_INSTRUCTIONS = [
  'Rattear MCP provides deterministic, read-only bill splitting and minimum-transfer debt settlement tools.',
  'Use split_bill for itemized restaurant/bar/supermarket receipts with proportional discount and tip (0-100%).',
  'Use calculate_settlement for group trips, shared houses, or multiple expenses/payers to minimize transfers.',
  'Use explain_split to generate a step-by-step natural-language breakdown in Portuguese (pt), English (en), or Spanish (es).',
  'Use create_share_text to generate a ready-to-copy WhatsApp/chat summary (never sends messages automatically; never pass card numbers, bank credentials, or government IDs like SSN/CPF in paymentKey).',
  'Do NOT use these tools to execute real bank/Pix/card transfers, store user data, or scan receipt images (for web receipt image scanning, direct users to https://rattear.app/en/scanner/, /scanner.html, or /es/escaner/).',
].join(' ');

const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

const BILL_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Item name or description (e.g., "Craft Beer", "Margherita Pizza").' },
    price: { type: 'number', minimum: 0, description: 'Total line price for this item in the chosen currency.' },
    unitPrice: { type: 'number', minimum: 0, description: 'Optional unit price when passing quantity instead of total price.' },
    quantity: { type: 'number', minimum: 0.01, description: 'Optional item quantity (defaults to 1).' },
    assignedTo: {
      type: 'array',
      items: { type: 'string' },
      description: 'Participants who shared this item. Omit to split equally among all members; pass [] to leave unassigned.',
    },
  },
  required: ['name'],
  additionalProperties: false,
};

const PAYER_ENTRY_SCHEMA = {
  type: 'object',
  properties: {
    member: { type: 'string', description: 'Participant name who paid this portion.' },
    amount: { type: 'number', minimum: 0, description: 'Amount paid by this participant.' },
  },
  required: ['member', 'amount'],
  additionalProperties: false,
};

const PAID_BY_SCHEMA = {
  anyOf: [
    { type: 'string', description: 'Name of the single participant who paid the full amount.' },
    {
      type: 'array',
      minItems: 1,
      items: PAYER_ENTRY_SCHEMA,
      description: 'Multiple payers with their individual amounts summing to the total.',
    },
  ],
};

const EXPENSE_SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string', description: 'Short expense description (e.g., "Hotel", "Groceries").' },
    amount: { type: 'number', exclusiveMinimum: 0, description: 'Expense amount (> 0).' },
    currency: { type: 'string', description: 'Optional ISO 4217 currency code if different from base currency (requires manual rate in "rates").' },
    paidBy: PAID_BY_SCHEMA,
    splitAmong: {
      type: 'array',
      minItems: 1,
      items: { type: 'string' },
      description: 'Equal split among these participants (omit to split equally among all members).',
    },
    shares: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          member: { type: 'string' },
          percentage: { type: 'number', minimum: 0, maximum: 100 },
          amount: { type: 'number', minimum: 0 },
        },
        required: ['member'],
        additionalProperties: false,
      },
      description: 'Alternative to splitAmong: percentage shares summing to 100, or custom amounts summing to the expense amount.',
    },
  },
  required: ['amount', 'paidBy'],
  additionalProperties: false,
};

const BALANCE_ENTRY_SCHEMA = {
  type: 'object',
  properties: {
    member: { type: 'string', description: 'Participant name.' },
    netAmount: { type: 'number', description: 'Net balance (> 0 receives, < 0 owes). All netAmounts must sum to 0.' },
    paid: { type: 'number', minimum: 0, description: 'Optional total paid (alternative to netAmount when paired with owed).' },
    owed: { type: 'number', minimum: 0, description: 'Optional total owed (alternative to netAmount when paired with paid).' },
  },
  required: ['member'],
  additionalProperties: false,
};

export const MCP_TOOLS = Object.freeze([
  {
    name: 'split_bill',
    title: 'Split Bill by Item',
    description:
      'Use when splitting a restaurant, bar, delivery, or shopping bill item by item with proportional discount and tip (0-100%) in exact integer currency minor units (BRL, USD, EUR, ARS, JPY, etc.). Optionally includes paidBy to also suggest minimum transfers. Do not use for scanning receipt photos (direct users to https://rattear.app/en/scanner/) or executing payments.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Split Bill by Item' },
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Optional bill title (e.g., "Friday Dinner").' },
        currency: { type: 'string', default: 'BRL', description: '3-letter ISO 4217 currency code (e.g., BRL, USD, EUR, ARS, GBP, MXN, CLP, JPY).' },
        members: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: { type: 'string' },
          description: 'Unique list of participant names.',
        },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: BILL_ITEM_SCHEMA,
          description: 'Items on the bill with their prices and assignees.',
        },
        tipPercent: { type: 'number', minimum: 0, maximum: 100, description: 'Optional proportional tip/service charge percentage (0-100). Mutually exclusive with tipAmount.' },
        tipAmount: { type: 'number', minimum: 0, description: 'Optional fixed tip amount distributed proportionally to net consumption. Mutually exclusive with tipPercent.' },
        discountPercent: { type: 'number', minimum: 0, maximum: 100, description: 'Optional proportional discount percentage (0-100). Mutually exclusive with discountAmount.' },
        discountAmount: { type: 'number', minimum: 0, description: 'Optional fixed discount amount distributed proportionally to consumption. Mutually exclusive with discountPercent.' },
        paidBy: PAID_BY_SCHEMA,
      },
      required: ['members', 'items'],
      additionalProperties: false,
    },
  },
  {
    name: 'calculate_settlement',
    title: 'Calculate Minimum-Transfer Settlement',
    description:
      'Use when simplifying group debts (trips, shared houses, events, multiple expenses/payers, equal/percentage/custom splits, or pre-computed zero-sum balances) into the fewest possible transfers with exact integer-cent zero-sum accuracy. Supports optional manual FX rates for multi-currency trips. Do not use to move real money or query live exchange rates.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Calculate Minimum-Transfer Settlement' },
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Optional group or trip name.' },
        currency: { type: 'string', default: 'BRL', description: 'Base 3-letter ISO 4217 currency code.' },
        members: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: { type: 'string' },
          description: 'Unique participant names (required when providing "expenses").',
        },
        expenses: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: EXPENSE_SCHEMA,
          description: 'List of group expenses. Mutually exclusive with "balances".',
        },
        rates: {
          type: 'object',
          additionalProperties: { type: 'number', exclusiveMinimum: 0 },
          description: 'Optional manual exchange rates mapping foreign currency code to base currency units (e.g., { "USD": 5.5 } when base currency is BRL).',
        },
        balances: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: BALANCE_ENTRY_SCHEMA,
          description: 'Pre-computed participant balances summing to 0. Mutually exclusive with "expenses".',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'explain_split',
    title: 'Explain Split in Plain Language',
    description:
      'Use when the user wants a clear, transparent, step-by-step explanation of how a bill split or group settlement was calculated in Portuguese (pt), English (en), or Spanish (es). Pass the same fields as split_bill (items) or calculate_settlement (expenses/balances) plus language.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Explain Split in Plain Language' },
    inputSchema: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['pt', 'en', 'es'], default: 'en', description: 'Output explanation language: pt, en, or es.' },
        title: { type: 'string' },
        currency: { type: 'string', default: 'BRL' },
        members: { type: 'array', items: { type: 'string' } },
        items: { type: 'array', items: BILL_ITEM_SCHEMA },
        tipPercent: { type: 'number', minimum: 0, maximum: 100 },
        tipAmount: { type: 'number', minimum: 0 },
        discountPercent: { type: 'number', minimum: 0, maximum: 100 },
        discountAmount: { type: 'number', minimum: 0 },
        paidBy: PAID_BY_SCHEMA,
        expenses: { type: 'array', items: EXPENSE_SCHEMA },
        rates: { type: 'object', additionalProperties: { type: 'number', exclusiveMinimum: 0 } },
        balances: { type: 'array', items: BALANCE_ENTRY_SCHEMA },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_share_text',
    title: 'Create Shareable WhatsApp/Chat Summary',
    description:
      'Use when the user wants a clean, copy-ready summary message (plus a wa.me pre-fill link) to share a bill split or settlement in WhatsApp or group chat in Portuguese (pt), English (en), or Spanish (es). Never sends messages automatically. Do not pass credit/debit card numbers, bank passwords, or government IDs (such as SSN or CPF) in paymentKey.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Create Shareable WhatsApp/Chat Summary' },
    inputSchema: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['pt', 'en', 'es'], default: 'en', description: 'Message language: pt, en, or es.' },
        title: { type: 'string' },
        currency: { type: 'string', default: 'BRL' },
        paymentMethod: { type: 'string', description: 'Optional payment method label (e.g., "Pix", "Venmo", "Alias", "Zelle").' },
        paymentKey: { type: 'string', description: 'Optional non-sensitive public payment handle/alias (e.g., email, random Pix key, Venmo/Zelle handle, CBU/Alias). Never include card numbers, bank credentials, or government IDs (SSN/CPF).' },
        members: { type: 'array', items: { type: 'string' } },
        items: { type: 'array', items: BILL_ITEM_SCHEMA },
        tipPercent: { type: 'number', minimum: 0, maximum: 100 },
        tipAmount: { type: 'number', minimum: 0 },
        discountPercent: { type: 'number', minimum: 0, maximum: 100 },
        discountAmount: { type: 'number', minimum: 0 },
        paidBy: PAID_BY_SCHEMA,
        expenses: { type: 'array', items: EXPENSE_SCHEMA },
        rates: { type: 'object', additionalProperties: { type: 'number', exclusiveMinimum: 0 } },
        balances: { type: 'array', items: BALANCE_ENTRY_SCHEMA },
      },
      additionalProperties: false,
    },
  },
]);

function executeTool(name, args) {
  switch (name) {
    case 'split_bill': {
      const result = splitBill(args);
      return {
        text: JSON.stringify(result, null, 2),
        structuredContent: result,
      };
    }
    case 'calculate_settlement': {
      const result = calculateSettlement(args);
      return {
        text: JSON.stringify(result, null, 2),
        structuredContent: result,
      };
    }
    case 'explain_split': {
      const result = explainSplit(args);
      return {
        text: result.explanation,
        structuredContent: result,
      };
    }
    case 'create_share_text': {
      const result = createShareText(args);
      return {
        text: result.text,
        structuredContent: result,
      };
    }
    default:
      return null;
  }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message, data = undefined) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error };
}

export function handleMcpRpcMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return { response: rpcError(null, -32600, 'Invalid Request: expected a JSON-RPC 2.0 object.') };
  }

  const { jsonrpc, id, method, params } = message;
  const isNotification = id === undefined;

  if (!isNotification && id !== null && typeof id !== 'string' && (typeof id !== 'number' || !Number.isFinite(id))) {
    return { response: rpcError(null, -32600, 'Invalid Request: "id" must be a string, finite number, or null.') };
  }

  if (jsonrpc !== '2.0' || typeof method !== 'string' || !method) {
    return { response: rpcError(isNotification ? null : id, -32600, 'Invalid Request: jsonrpc must be "2.0" and method must be a string.') };
  }

  // Per JSON-RPC 2.0, notifications omit "id" and receive HTTP 202 Accepted without body
  if (isNotification) {
    return { notification: true };
  }

  switch (method) {
    case 'initialize': {
      const requestedVersion = params && typeof params.protocolVersion === 'string'
        ? params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : DEFAULT_PROTOCOL_VERSION;

      return {
        protocolVersion,
        response: rpcResult(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS,
        }),
      };
    }

    case 'ping':
      return { response: rpcResult(id, {}) };

    case 'tools/list':
      return {
        response: rpcResult(id, {
          tools: MCP_TOOLS,
        }),
      };

    case 'tools/call': {
      if (!params || typeof params !== 'object' || typeof params.name !== 'string') {
        return { response: rpcError(id, -32602, 'Invalid params: "name" is required.') };
      }

      const toolName = params.name;
      const exists = MCP_TOOLS.some((t) => t.name === toolName);
      if (!exists) {
        return { response: rpcError(id, -32602, `Unknown tool "${toolName}".`) };
      }

      try {
        const toolArgs = params.arguments ?? {};
        const output = executeTool(toolName, toolArgs);
        return {
          response: rpcResult(id, {
            content: [{ type: 'text', text: output.text }],
            structuredContent: output.structuredContent,
            isError: false,
          }),
        };
      } catch (err) {
        if (err instanceof ValidationError) {
          return {
            response: rpcResult(id, {
              content: [{ type: 'text', text: `Validation error (${err.code}): ${err.message}` }],
              isError: true,
            }),
          };
        }
        return {
          response: rpcError(id, -32603, 'Internal calculation error.'),
        };
      }
    }

    case 'resources/list':
      return { response: rpcResult(id, { resources: [] }) };

    case 'prompts/list':
      return { response: rpcResult(id, { prompts: [] }) };

    default:
      return { response: rpcError(id, -32601, `Method not found: "${method}".`) };
  }
}

export function buildWellKnownMcp(origin = 'https://mcp.rattear.app') {
  const base = origin.replace(/\/$/, '');
  return {
    name: SERVER_INFO.name,
    title: SERVER_INFO.title,
    version: SERVER_INFO.version,
    description:
      'Read-only, stateless bill splitting and minimum-transfer group debt settlement MCP server by Rattear.',
    transport: {
      type: 'streamable-http',
      url: `${base}/mcp`,
    },
    authentication: {
      required: false,
      type: 'none',
    },
    capabilities: {
      tools: MCP_TOOLS.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        readOnlyHint: true,
        destructiveHint: false,
      })),
    },
    documentation: 'https://rattear.app/en/mcp/',
    privacyPolicy: 'https://rattear.app/en/mcp/#privacy',
    openapi: `${base}/openapi.json`,
    repository: 'https://github.com/rbezerra18/rattear-mcp',
    contact: 'contato@rattear.app',
  };
}
