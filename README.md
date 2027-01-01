# Rattear Public API & MCP Server (`mcp.rattear.app`)

[![Rattear Bill Splitter & Group Settlement MCP connector – tool definition quality and endpoint health on Glama](https://glama.ai/mcp/connectors/io.github.rbezerra18/rattear-mcp/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.rbezerra18/rattear-mcp)
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/rbezerra18/rattear-mcp)
[![CI — Rattear MCP Worker](https://github.com/rbezerra18/rattear-mcp/actions/workflows/deploy-worker.yml/badge.svg)](https://github.com/rbezerra18/rattear-mcp/actions/workflows/deploy-worker.yml)

Free, stateless, read-only **bill splitting** and **minimum-transfer group settlement** REST API + **Streamable HTTP MCP server** maintained by [Rattear](https://rattear.app/). Official MCP Registry ID: [`io.github.rbezerra18/rattear-mcp`](https://registry.modelcontextprotocol.io/v0/servers?search=rattear).

- **100% free & no sign-up required** (v1 read-only calculation tools)
- **Zero PII stored** — calculations run purely in memory on Cloudflare Workers with `Cache-Control: no-store` and zero payload logging
- **Exact integer minor-unit math** — reconciles cents (and zero-decimal currencies like `JPY`, `CLP`, `KRW`, `PYG`) with zero rounding drift and exact zero-sum group settlements
- **Multilingual explanations & shareable messages** — Portuguese (`pt`), English (`en`), and Spanish (`es`)
- **Zero runtime dependencies** — pure auditable ES Modules

> Looking for the full mobile app (Android & iOS) or the **no-signup web AI receipt scanner**? Visit [rattear.app](https://rattear.app/) ([EN](https://rattear.app/en/) · [ES](https://rattear.app/es/)) or try the scanner directly at [rattear.app/en/scanner/](https://rattear.app/en/scanner/).

---

## Live Endpoints

| Endpoint | Method | Purpose |
|---|---|---|
| `https://mcp.rattear.app/mcp` | `POST` | Streamable HTTP MCP JSON-RPC 2.0 server |
| `https://mcp.rattear.app/.well-known/mcp.json` | `GET` | MCP server discovery metadata |
| `https://mcp.rattear.app/openapi.json` | `GET` | OpenAPI 3.1.0 specification |
| `https://mcp.rattear.app/api/v1/health` | `GET` | Health & capability check |
| `https://mcp.rattear.app/api/v1/split-bill` | `POST` | Itemized bill split with proportional tip & discount |
| `https://mcp.rattear.app/api/v1/calculate-settlement` | `POST` | Minimum-transfer debt simplification |

Documentation & API Privacy Policy:
- PT-BR: https://rattear.app/mcp/
- EN: https://rattear.app/en/mcp/
- ES: https://rattear.app/es/mcp/

---

## MCP Tools (v1 — Read-Only)

All 4 tools advertise `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, and `openWorldHint: false`:

1. **`split_bill`** — Splits a bill item by item across participants with proportional discount (`0–100%` or fixed amount) and proportional tip (`0–100%` or fixed amount) in exact integer currency minor units. Optionally accepts `paidBy` (single or multiple payers) to return immediate settlement transfers.
2. **`calculate_settlement`** — Simplifies group debts into the fewest possible transfers (`<= N - 1`), accepting either `expenses` (equal, percentage, or custom amount splits, single or multiple payers, optional manual FX `rates`) or pre-computed zero-sum `balances`.
3. **`explain_split`** — Produces a transparent, step-by-step plain-language breakdown in `pt`, `en`, or `es`.
4. **`create_share_text`** — Generates a clean, ready-to-copy summary message + `wa.me` pre-fill link in `pt`, `en`, or `es` (never sends messages automatically).

### Connect in MCP Clients

#### Cursor / VS Code / Generic Streamable HTTP MCP Client

```json
{
  "mcpServers": {
    "rattear": {
      "url": "https://mcp.rattear.app/mcp"
    }
  }
}
```

#### Quick Test via `curl` (MCP `tools/list`)

```bash
curl -s https://mcp.rattear.app/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

#### Quick Test via `curl` (REST `POST /api/v1/split-bill`)

```bash
curl -s https://mcp.rattear.app/api/v1/split-bill \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Friday Dinner",
    "currency": "BRL",
    "members": ["Ana", "Bruno", "Carla"],
    "items": [
      { "name": "Pizza", "price": 90, "assignedTo": ["Ana", "Bruno", "Carla"] },
      { "name": "Beer", "price": 60, "assignedTo": ["Ana", "Bruno"] },
      { "name": "Water", "price": 12, "assignedTo": ["Carla"] }
    ],
    "tipPercent": 10,
    "paidBy": "Ana"
  }'
```

---

## Privacy, Security & Honest Limitations

- **Zero PII retention:** Request payloads are processed purely in memory and never stored in a database, KV store, or log stream.
- **Read-only v1:** Does not access Rattear user accounts, does not execute real bank/Pix/Venmo/card transfers, and does not send WhatsApp messages automatically.
- **No unauthenticated image OCR in v1:** Receipt photo scanning with AI is available without sign-up on the web at [rattear.app/scanner.html](https://rattear.app/scanner.html) ([EN](https://rattear.app/en/scanner/) · [ES](https://rattear.app/es/escaner/)) and in the free Android/iOS apps.
- **No live FX feed:** Multi-currency settlement accepts explicit manual `rates` supplied by the caller so calculations remain deterministic and 100% free.
- **Edge limits:** Max `64 KB` request body, max `50` participants, max `200` items/expenses per call, and `60` POST requests/minute per IP.

---

## Gemini CLI Extension (Google)

Install directly in [Gemini CLI](https://geminicli.com/extensions) (uses [`gemini-extension.json`](./gemini-extension.json) + [`GEMINI.md`](./GEMINI.md) over Streamable HTTP `httpUrl`):

```bash
gemini extensions install https://github.com/rbezerra18/rattear-mcp
```

---

## OpenAI Plugin Package (ChatGPT & Codex)

This repository also includes a portable [Agent Plugins](https://agent-plugins.org/) bundle under [`openai-plugin/`](./openai-plugin/) (`plugin.json`, `mcp.json`, bundled `split-group-expenses` skill, and branding assets) plus an automated compliance validator:

```bash
node scripts/validate-openai-plugin.mjs
```

Domain verification for OpenAI Plugin Directory is supported natively at `GET /.well-known/openai-apps-challenge` when the Cloudflare Worker secret `OPENAI_APPS_CHALLENGE` is configured.

---

## Local Development & Testing

Requires Node.js >= 20 (zero `npm install` dependencies required to run the **24 automated tests**):

```bash
npm run check
npm test
node scripts/validate-openai-plugin.mjs
```

Run locally with Wrangler:

```bash
npx wrangler dev
```

Deploy to Cloudflare Workers (`mcp.rattear.app`):

```bash
npx wrangler login
npx wrangler deploy
```

---

## License

MIT © 2026 [Roberto Bezerra](https://robertojr.com.br) / [Rattear](https://rattear.app/)
