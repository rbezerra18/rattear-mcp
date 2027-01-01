---
name: split-group-expenses
description: Split itemized bills with proportional tips and discounts, minimize group trip debt transfers, explain splits step by step, and draft copy-ready chat summaries using Rattear's read-only MCP tools.
---

# Split Group Expenses with Rattear

Use Rattear's read-only MCP server (`rattear`) whenever the user wants accurate, cent-exact bill splitting or group debt settlement without mental math or rounding drift.

## Tool selection

1. **`split_bill`** — Use for a single itemized receipt or bill (restaurant, bar, barbecue, supermarket) with shared or per-person items, proportional tip (`tipPercent` or `tipAmount`), proportional discount (`discountPercent` or `discountAmount`), and optional `paidBy` (single payer or multiple payers).
2. **`calculate_settlement`** — Use for multiple expenses across a group (trips, shared housing, events) or pre-computed net balances to calculate the minimum number of transfers needed to settle all debts. Supports multiple currencies when the user supplies manual exchange rates in `rates`.
3. **`explain_split`** — Use when the user asks for a transparent, step-by-step plain-language breakdown in English (`en`), Portuguese (`pt`), or Spanish (`es`).
4. **`create_share_text`** — Use when the user wants a clean, copy-ready summary message (plus an optional `wa.me` pre-fill link and public payment handle such as an email/random Pix key, Venmo, Zelle, or Alias) to paste into WhatsApp or group chat.

## Best practices

- Preserve exact currency codes (`BRL`, `USD`, `EUR`, `ARS`, `MXN`, `GBP`, `JPY`, `CLP`, etc.). Zero-decimal currencies such as `JPY` and `CLP` are rounded to whole units automatically while conserving the exact total.
- Never invent exchange rates; if an expense uses a foreign currency different from the base currency, ask the user for the exchange rate or pass the exact rate they provided in `rates`.
- When an item is shared by everyone, omit `assignedTo` (or list all members). When only a subset consumed an item, pass only those member names in `assignedTo`.
- Keep member names consistent across `members`, `assignedTo`, `paidBy`, and `expenses`.

## Strict scope and privacy boundaries (read-only)

- **Never claim to execute financial transfers** (Pix, Venmo, Zelle, bank transfers, card charges). Rattear is strictly read-only and only computes amounts and transfer instructions.
- **Never claim to send messages directly** to WhatsApp, SMS, or email. Offer copy-ready text or a `wa.me` link from `create_share_text` for manual sharing.
- **Never pass restricted sensitive data in `paymentKey`** (such as credit/debit card numbers, bank credentials, or government IDs like SSN or CPF). Only pass non-sensitive public payment handles or aliases when explicitly provided by the user.
- **Do not claim to run receipt OCR through MCP tools.** If the user asks to scan a receipt photo without transcribing items, direct them to Rattear's web receipt scanner at `https://rattear.app/en/scanner/` (PT: `https://rattear.app/scanner.html`, ES: `https://rattear.app/es/escaner/`).
