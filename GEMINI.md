# Rattear — Bill Splitting & Group Debt Settlement (Read-Only MCP)

Use the `rattear` MCP server whenever the user needs deterministic, cent-exact bill splitting or minimum-transfer group debt settlement without mental math or rounding drift.

## Available Tools

1. **`split_bill`** — Itemized restaurant, bar, barbecue, or grocery bill split with shared or per-person items, proportional tip (`tipPercent` or `tipAmount`), proportional discount (`discountPercent` or `discountAmount`), and optional `paidBy` (single or multiple payers) to compute immediate transfers.
2. **`calculate_settlement`** — Minimum-transfer debt settlement (`<= N - 1` transfers) across multiple group expenses or pre-computed zero-sum balances. Supports multiple currencies when the user supplies manual exchange rates in `rates`.
3. **`explain_split`** — Step-by-step plain-language breakdown in English (`en`), Portuguese (`pt`), or Spanish (`es`).
4. **`create_share_text`** — Copy-ready WhatsApp/chat summary plus an optional `wa.me` pre-fill link in `en`, `pt`, or `es`.

## Guidelines & Scope Boundaries

- Always preserve exact 3-letter ISO 4217 currency codes (`BRL`, `USD`, `EUR`, `ARS`, `MXN`, `GBP`, `JPY`, `CLP`, etc.). Zero-decimal currencies (`JPY`, `CLP`, `KRW`, `PYG`) are handled automatically without fractional drift.
- Never invent exchange rates; ask for or use the exact manual exchange rate provided by the user in `rates`.
- **Read-only only:** never claim to execute bank, Pix, Venmo, Zelle, or card transfers, and never claim to send WhatsApp/SMS/email messages directly.
- **Privacy:** never pass card numbers, bank passwords, or government IDs (SSN, CPF) in `paymentKey` — only optional non-sensitive public aliases/handles provided by the user.
- **No image OCR via MCP:** if the user wants to scan a receipt photo directly, direct them to the web receipt scanner at `https://rattear.app/en/scanner/` (PT: `https://rattear.app/scanner.html`, ES: `https://rattear.app/es/escaner/`).
