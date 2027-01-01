import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';
import { resetRateLimiterForTests } from '../src/security.js';

function makeReq(path, { method = 'GET', body = undefined, headers = {} } = {}) {
  const init = {
    method,
    headers: {
      'CF-Connecting-IP': '203.0.113.10',
      ...headers,
    },
  };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!init.headers['Content-Type']) {
      init.headers['Content-Type'] = 'application/json';
    }
  }
  return new Request(`https://mcp.rattear.app${path}`, init);
}

test.beforeEach(() => {
  resetRateLimiterForTests();
});

test('GET /, /api/v1/health, /openapi.json and /.well-known/mcp.json respond with valid metadata', async () => {
  const rootRes = await worker.fetch(makeReq('/'));
  assert.equal(rootRes.status, 200);
  const root = await rootRes.json();
  assert.equal(root.piiStored, false);
  assert.equal(root.mode, 'read-only');
  assert.deepEqual(root.tools, ['split_bill', 'calculate_settlement', 'explain_split', 'create_share_text']);

  const healthRes = await worker.fetch(makeReq('/api/v1/health'));
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('Cache-Control'), 'no-store');
  assert.equal((await healthRes.json()).status, 'ok');

  const openapiRes = await worker.fetch(makeReq('/openapi.json'));
  assert.equal(openapiRes.status, 200);
  const openapi = await openapiRes.json();
  assert.equal(openapi.openapi, '3.1.0');
  assert.ok(openapi.paths['/api/v1/split-bill']);
  assert.ok(openapi.paths['/api/v1/calculate-settlement']);
  assert.ok(openapi.paths['/mcp']);

  const wellKnownRes = await worker.fetch(makeReq('/.well-known/mcp.json'));
  assert.equal(wellKnownRes.status, 200);
  const discovery = await wellKnownRes.json();
  assert.equal(discovery.transport.type, 'streamable-http');
  assert.equal(discovery.transport.url, 'https://mcp.rattear.app/mcp');
  assert.equal(discovery.authentication.required, false);
});

test('POST /api/v1/split-bill and /api/v1/calculate-settlement compute correctly with no-store & security headers', async () => {
  const splitRes = await worker.fetch(
    makeReq('/api/v1/split-bill', {
      method: 'POST',
      body: {
        currency: 'BRL',
        members: ['Ana', 'Bruno'],
        items: [{ name: 'Sushi', price: 120 }],
        tipPercent: 10,
        paidBy: 'Ana',
      },
    })
  );
  assert.equal(splitRes.status, 200);
  assert.equal(splitRes.headers.get('Cache-Control'), 'no-store');
  assert.equal(splitRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(splitRes.headers.get('Access-Control-Allow-Origin'), '*');
  const splitData = await splitRes.json();
  assert.equal(splitData.summary.grandTotal, 132);
  assert.equal(splitData.settlement.transfers[0].from, 'Bruno');
  assert.equal(splitData.settlement.transfers[0].to, 'Ana');
  assert.equal(splitData.settlement.transfers[0].amount, 66);

  const settleRes = await worker.fetch(
    makeReq('/api/v1/calculate-settlement', {
      method: 'POST',
      body: {
        currency: 'USD',
        balances: [
          { member: 'Alex', netAmount: 40 },
          { member: 'Sam', netAmount: -40 },
        ],
      },
    })
  );
  assert.equal(settleRes.status, 200);
  const settleData = await settleRes.json();
  assert.equal(settleData.transfers.length, 1);
  assert.equal(settleData.transfers[0].amount, 40);
});

test('POST /mcp implements Streamable HTTP JSON-RPC 2.0 end-to-end (initialize, tools/list, tools/call)', async () => {
  // 1. initialize
  const initRes = await worker.fetch(
    makeReq('/mcp', {
      method: 'POST',
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      },
    })
  );
  assert.equal(initRes.status, 200);
  const initJson = await initRes.json();
  assert.equal(initJson.result.protocolVersion, '2025-03-26');
  assert.equal(initJson.result.serverInfo.name, 'rattear-mcp');

  // 2. notifications/initialized -> 202 Accepted
  const notifRes = await worker.fetch(
    makeReq('/mcp', {
      method: 'POST',
      body: { jsonrpc: '2.0', method: 'notifications/initialized' },
    })
  );
  assert.equal(notifRes.status, 202);

  // 3. tools/list -> all 4 tools marked readOnlyHint: true, destructiveHint: false
  const listRes = await worker.fetch(
    makeReq('/mcp', {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.result.tools.length, 4);
  for (const tool of listJson.result.tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.idempotentHint, true);
    assert.equal(tool.annotations.openWorldHint, false);
  }

  // 4. tools/call -> explain_split in pt
  const callRes = await worker.fetch(
    makeReq('/mcp', {
      method: 'POST',
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'explain_split',
          arguments: {
            language: 'pt',
            currency: 'BRL',
            members: ['Ana', 'Bruno'],
            items: [{ name: 'Churrasco', price: 150 }],
            tipPercent: 10,
          },
        },
      },
    })
  );
  assert.equal(callRes.status, 200);
  const callJson = await callRes.json();
  assert.equal(callJson.result.isError, false);
  assert.ok(callJson.result.content[0].text.includes('Total final: R$ 165,00'));
  assert.equal(callJson.result.structuredContent.calculation.summary.grandTotal, 165);

  // 5. tools/call with invalid arguments returns MCP tool isError: true (not 500)
  const errCallRes = await worker.fetch(
    makeReq('/mcp', {
      method: 'POST',
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'split_bill',
          arguments: { currency: 'BRL', members: ['Ana'], items: [{ name: 'Bad', price: -5 }] },
        },
      },
    })
  );
  assert.equal(errCallRes.status, 200);
  const errCallJson = await errCallRes.json();
  assert.equal(errCallJson.result.isError, true);
  assert.ok(errCallJson.result.content[0].text.includes('Validation error'));
});

test('GET /mcp returns 405 for SSE stream probes and DELETE /mcp returns 204', async () => {
  const sseRes = await worker.fetch(makeReq('/mcp', { headers: { Accept: 'text/event-stream' } }));
  assert.equal(sseRes.status, 405);

  const delRes = await worker.fetch(makeReq('/mcp', { method: 'DELETE' }));
  assert.equal(delRes.status, 204);
});

test('security guards enforce Content-Type 415, oversized payload 413, and rate-limit 429', async () => {
  // Wrong content-type
  const badCt = await worker.fetch(
    makeReq('/api/v1/split-bill', {
      method: 'POST',
      body: 'not json',
      headers: { 'Content-Type': 'text/plain' },
    })
  );
  assert.equal(badCt.status, 415);

  // Oversized payload (> 64 KB)
  const hugeBody = JSON.stringify({ pad: 'a'.repeat(70 * 1024) });
  const tooBig = await worker.fetch(
    makeReq('/api/v1/split-bill', {
      method: 'POST',
      body: hugeBody,
      headers: { 'Content-Type': 'application/json' },
    })
  );
  assert.equal(tooBig.status, 413);

  // Rate limit with low threshold in env (fresh IP bucket)
  resetRateLimiterForTests();
  const env = { RATE_LIMIT_MAX: '2', RATE_LIMIT_WINDOW_MS: '60000' };
  const r1 = await worker.fetch(
    makeReq('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'ping' } }),
    env
  );
  const r2 = await worker.fetch(
    makeReq('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 2, method: 'ping' } }),
    env
  );
  const r3 = await worker.fetch(
    makeReq('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 3, method: 'ping' } }),
    env
  );
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r3.status, 429);
  assert.ok(Number(r3.headers.get('Retry-After')) >= 1);
});

test('POST /mcp supports JSON-RPC batching and create_share_text tool', async () => {
  const batchRes = await worker.fetch(
    makeReq('/mcp', {
      method: 'POST',
      body: [
        { jsonrpc: '2.0', id: 'a', method: 'ping' },
        {
          jsonrpc: '2.0',
          id: 'b',
          method: 'tools/call',
          params: {
            name: 'create_share_text',
            arguments: {
              language: 'en',
              currency: 'USD',
              title: 'Team Lunch',
              members: ['Alex', 'Sam'],
              items: [{ name: 'Tacos', price: 40 }],
              tipPercent: 15,
              paidBy: 'Alex',
              paymentMethod: 'Venmo',
              paymentKey: '@alex',
            },
          },
        },
      ],
    })
  );
  assert.equal(batchRes.status, 200);
  const batchJson = await batchRes.json();
  assert.equal(batchJson.length, 2);
  assert.equal(batchJson[0].id, 'a');
  assert.equal(batchJson[1].id, 'b');
  assert.equal(batchJson[1].result.isError, false);
  assert.ok(batchJson[1].result.content[0].text.includes('Venmo: @alex'));
  assert.ok(batchJson[1].result.structuredContent.whatsappUrl.startsWith('https://wa.me/?text='));
});

test('POST /mcp enforces JSON-RPC 2.0 id validation and returns JSON-RPC envelope on 429', async () => {
  const badIdRes = await worker.fetch(
    makeReq('/mcp', {
      method: 'POST',
      body: { jsonrpc: '2.0', id: { bad: true }, method: 'ping' },
    })
  );
  assert.equal(badIdRes.status, 200);
  const badIdJson = await badIdRes.json();
  assert.equal(badIdJson.error.code, -32600);

  resetRateLimiterForTests();
  const env = { RATE_LIMIT_MAX: '1', RATE_LIMIT_WINDOW_MS: '60000' };
  await worker.fetch(makeReq('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'ping' } }), env);
  const limited = await worker.fetch(makeReq('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 2, method: 'ping' } }), env);
  assert.equal(limited.status, 429);
  const limitedJson = await limited.json();
  assert.equal(limitedJson.jsonrpc, '2.0');
  assert.equal(limitedJson.error.code, -32000);
});

test('POST /mcp negotiates latest protocol version, echoes header, uses anyOf, and serves OpenAI domain challenge', async () => {
  // Unknown newer version negotiates to latest supported (2025-06-18)
  const initRes = await worker.fetch(
    makeReq('/mcp', {
      method: 'POST',
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2026-01-01', capabilities: {} },
      },
    })
  );
  assert.equal(initRes.status, 200);
  assert.equal(initRes.headers.get('MCP-Protocol-Version'), '2025-06-18');
  const initJson = await initRes.json();
  assert.equal(initJson.result.protocolVersion, '2025-06-18');

  // Subsequent request preserves client MCP-Protocol-Version header
  const listRes = await worker.fetch(
    makeReq('/mcp', {
      method: 'POST',
      headers: { 'MCP-Protocol-Version': '2025-03-26' },
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers.get('MCP-Protocol-Version'), '2025-03-26');
  const listText = await listRes.text();
  assert.ok(!listText.includes('"oneOf"'), 'Tool schemas should use anyOf instead of oneOf');

  // Domain verification challenge returns 404 when unset and 200 text/plain when configured
  const unsetRes = await worker.fetch(makeReq('/.well-known/openai-apps-challenge'));
  assert.equal(unsetRes.status, 404);

  const setRes = await worker.fetch(
    makeReq('/.well-known/openai-apps-challenge'),
    { OPENAI_APPS_CHALLENGE: 'verify-token-123' }
  );
  assert.equal(setRes.status, 200);
  assert.equal(setRes.headers.get('Content-Type'), 'text/plain; charset=utf-8');
  assert.equal(await setRes.text(), 'verify-token-123');
});
