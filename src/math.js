/**
 * Pure deterministic calculation engine for Rattear API & MCP server.
 *
 * Guarantees:
 * - Integer minor-unit arithmetic (cents / zero-decimal currencies like JPY, CLP)
 * - Exact sum reconciliation via Largest Remainder (Hamilton) distribution
 * - Exact zero-sum net balances for debt settlement
 * - Minimum-transfer settlement (exact-match pass + greedy max-debtor/max-creditor, always <= N - 1)
 * - Zero PII retention, zero side effects, deterministic tie-breaking
 */

import { fromMinorUnits, toMinorUnits } from './currencies.js';
import {
  LIMITS,
  ValidationError,
  assertCurrency,
  assertFiniteNumber,
  assertMemberList,
  assertNonEmptyString,
  assertNonNegativeAmount,
  assertOptionalString,
  assertPercent,
  assertPlainObject,
  assertPositiveAmount,
} from './validation.js';

/**
 * Splits an integer minor-unit total equally among `count` shares with exact sum preservation.
 */
export function splitMinorEqually(totalMinor, count) {
  if (count <= 0) return [];
  const base = Math.floor(totalMinor / count);
  const remainder = totalMinor - base * count;
  const parts = new Array(count);
  for (let i = 0; i < count; i++) {
    parts[i] = base + (i < remainder ? 1 : 0);
  }
  return parts;
}

/**
 * Allocates `totalMinor` proportionally to non-negative integer `weights` using the
 * Largest Remainder (Hamilton) method.
 *
 * Invariants:
 * - Elements with weight === 0 ALWAYS receive 0.
 * - Sum of returned array === totalMinor (when sum(weights) > 0).
 * - Deterministic tie-breaking by original index.
 */
export function allocateProportionally(totalMinor, weights) {
  const n = weights.length;
  const result = new Array(n).fill(0);
  if (totalMinor <= 0 || n === 0) return result;

  let weightSum = 0;
  for (let i = 0; i < n; i++) {
    if (weights[i] > 0) weightSum += weights[i];
  }
  if (weightSum <= 0) return result;

  const remainders = [];
  let allocated = 0;

  for (let i = 0; i < n; i++) {
    const w = weights[i];
    if (w <= 0) continue;
    const exact = (totalMinor * w) / weightSum;
    const floorVal = Math.floor(exact);
    result[i] = floorVal;
    allocated += floorVal;
    remainders.push({ index: i, frac: exact - floorVal, weight: w });
  }

  let leftover = totalMinor - allocated;
  remainders.sort((a, b) => (b.frac - a.frac) || (b.weight - a.weight) || (a.index - b.index));

  for (let i = 0; i < leftover && i < remainders.length; i++) {
    result[remainders[i].index] += 1;
  }

  return result;
}

/**
 * Minimum-transfer debt simplification in integer minor units.
 * Expects `entries` = [{ member, netMinor }] whose sum is strictly 0.
 */
export function simplifyDebtsMinor(entries, decimals = 2) {
  const creditors = [];
  const debtors = [];

  for (const entry of entries) {
    const net = Math.round(entry.netMinor);
    if (net > 0) {
      creditors.push({ member: entry.member, amountMinor: net });
    } else if (net < 0) {
      debtors.push({ member: entry.member, amountMinor: -net });
    }
  }

  // Deterministic sort: largest absolute amount first, then lexicographical
  creditors.sort((a, b) => (b.amountMinor - a.amountMinor) || a.member.localeCompare(b.member));
  debtors.sort((a, b) => (b.amountMinor - a.amountMinor) || a.member.localeCompare(b.member));

  const transfers = [];

  // Pass 1: exact matches (reduces transfers further when debtor == creditor)
  for (const debtor of debtors) {
    if (debtor.amountMinor === 0) continue;
    const exactCreditor = creditors.find((c) => c.amountMinor === debtor.amountMinor);
    if (exactCreditor) {
      const amt = debtor.amountMinor;
      transfers.push({
        from: debtor.member,
        to: exactCreditor.member,
        amountMinor: amt,
        amount: fromMinorUnits(amt, decimals),
      });
      debtor.amountMinor = 0;
      exactCreditor.amountMinor = 0;
    }
  }

  // Pass 2: greedy matching of remaining largest debtor & largest creditor
  const remCreditors = creditors.filter((c) => c.amountMinor > 0);
  const remDebtors = debtors.filter((d) => d.amountMinor > 0);

  let i = 0;
  let j = 0;
  while (i < remDebtors.length && j < remCreditors.length) {
    const d = remDebtors[i];
    const c = remCreditors[j];
    const amt = Math.min(d.amountMinor, c.amountMinor);

    if (amt > 0) {
      transfers.push({
        from: d.member,
        to: c.member,
        amountMinor: amt,
        amount: fromMinorUnits(amt, decimals),
      });
    }

    d.amountMinor -= amt;
    c.amountMinor -= amt;

    if (d.amountMinor === 0) i++;
    if (c.amountMinor === 0) j++;
  }

  return transfers;
}

/**
 * Resolves a member name case-insensitively against the canonical list.
 */
function buildMemberLookup(members) {
  const map = new Map();
  for (const name of members) {
    map.set(name.toLowerCase(), name);
  }
  return map;
}

function resolveMember(rawName, lookup, field) {
  const name = assertNonEmptyString(rawName, field, LIMITS.MAX_NAME_LENGTH);
  const canonical = lookup.get(name.toLowerCase());
  if (!canonical) {
    throw new ValidationError(
      `Unknown participant "${name}" in "${field}". Every participant must appear in "members".`,
      field
    );
  }
  return canonical;
}

/**
 * Parses paidBy: either a single member string or an array of { member, amount }.
 */
function parsePayers(rawPaidBy, totalMinor, lookup, decimals, field = 'paidBy') {
  const paidMinorMap = Object.create(null);

  if (typeof rawPaidBy === 'string') {
    const payer = resolveMember(rawPaidBy, lookup, field);
    paidMinorMap[payer] = totalMinor;
    return paidMinorMap;
  }

  if (Array.isArray(rawPaidBy) && rawPaidBy.length > 0) {
    if (rawPaidBy.length > LIMITS.MAX_MEMBERS) {
      throw new ValidationError(`"${field}" supports at most ${LIMITS.MAX_MEMBERS} payers.`, field);
    }
    let paidSumMinor = 0;
    for (let i = 0; i < rawPaidBy.length; i++) {
      const entry = assertPlainObject(rawPaidBy[i], `${field}[${i}]`);
      const payer = resolveMember(entry.member ?? entry.name, lookup, `${field}[${i}].member`);
      const amt = assertNonNegativeAmount(entry.amount, `${field}[${i}].amount`);
      const amtMinor = toMinorUnits(amt, decimals);
      paidMinorMap[payer] = (paidMinorMap[payer] || 0) + amtMinor;
      paidSumMinor += amtMinor;
    }

    if (paidSumMinor !== totalMinor) {
      const diff = fromMinorUnits(paidSumMinor - totalMinor, decimals);
      throw new ValidationError(
        `Sum of "${field}" amounts (${fromMinorUnits(paidSumMinor, decimals)}) must equal the total (${fromMinorUnits(totalMinor, decimals)}); difference is ${diff}.`,
        field
      );
    }
    return paidMinorMap;
  }

  throw new ValidationError(
    `"${field}" must be a participant name string or a non-empty array of { member, amount }.`,
    field
  );
}

/**
 * Item-by-item bill split with proportional discount & tip (0-100% or fixed amount),
 * reconciled to exact minor units per currency, plus optional immediate settlement if paidBy is provided.
 */
export function splitBill(input) {
  const body = assertPlainObject(input, 'input');
  const currency = assertCurrency(body.currency, 'currency');
  const decimals = currency.decimals;
  const members = assertMemberList(body.members, 'members');
  const lookup = buildMemberLookup(members);
  const title = assertOptionalString(body.title, 'title', LIMITS.MAX_TITLE_LENGTH);

  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new ValidationError('"items" must be a non-empty array of bill items.', 'items');
  }
  if (body.items.length > LIMITS.MAX_ITEMS) {
    throw new ValidationError(`"items" supports at most ${LIMITS.MAX_ITEMS} items per request.`, 'items');
  }

  const hasTipPercent = body.tipPercent !== undefined && body.tipPercent !== null;
  const hasTipAmount = body.tipAmount !== undefined && body.tipAmount !== null;
  if (hasTipPercent && hasTipAmount) {
    throw new ValidationError('Provide either "tipPercent" or "tipAmount", not both.', 'tipPercent');
  }

  const hasDiscountPercent = body.discountPercent !== undefined && body.discountPercent !== null;
  const hasDiscountAmount = body.discountAmount !== undefined && body.discountAmount !== null;
  if (hasDiscountPercent && hasDiscountAmount) {
    throw new ValidationError('Provide either "discountPercent" or "discountAmount", not both.', 'discountPercent');
  }

  const tipPercent = hasTipPercent ? assertPercent(body.tipPercent, 'tipPercent') : 0;
  const discountPercent = hasDiscountPercent ? assertPercent(body.discountPercent, 'discountPercent') : 0;
  const fixedTipMinor = hasTipAmount ? toMinorUnits(assertNonNegativeAmount(body.tipAmount, 'tipAmount'), decimals) : null;
  const fixedDiscountMinor = hasDiscountAmount
    ? toMinorUnits(assertNonNegativeAmount(body.discountAmount, 'discountAmount'), decimals)
    : null;

  const memberBaseMinor = Object.create(null);
  const memberItems = Object.create(null);
  for (const name of members) {
    memberBaseMinor[name] = 0;
    memberItems[name] = [];
  }

  let subtotalMinor = 0;
  let assignedSubtotalMinor = 0;
  let unassignedSubtotalMinor = 0;
  const normalizedItems = [];

  for (let i = 0; i < body.items.length; i++) {
    const raw = assertPlainObject(body.items[i], `items[${i}]`);
    const itemName = assertNonEmptyString(
      raw.name ?? raw.description,
      `items[${i}].name`,
      LIMITS.MAX_DESC_LENGTH
    );

    let itemTotalMinor;
    let quantity = 1;
    let unitPriceMinor;

    const hasTotal = (raw.price !== undefined && raw.price !== null) || (raw.total !== undefined && raw.total !== null);
    const hasUnit = raw.unitPrice !== undefined && raw.unitPrice !== null;

    if (hasTotal && hasUnit) {
      throw new ValidationError(
        `items[${i}] cannot specify both "price"/"total" and "unitPrice".`,
        `items[${i}].price`
      );
    }

    if (hasTotal) {
      const priceVal = assertNonNegativeAmount(raw.price ?? raw.total, `items[${i}].price`);
      if (raw.quantity !== undefined && raw.quantity !== null) {
        quantity = assertFiniteNumber(raw.quantity, `items[${i}].quantity`, { min: 0.01, max: LIMITS.MAX_QUANTITY });
      }
      itemTotalMinor = toMinorUnits(priceVal, decimals);
      unitPriceMinor = quantity === 1 ? itemTotalMinor : Math.round(itemTotalMinor / quantity);
    } else if (hasUnit) {
      const unitVal = assertNonNegativeAmount(raw.unitPrice, `items[${i}].unitPrice`);
      quantity = raw.quantity !== undefined && raw.quantity !== null
        ? assertFiniteNumber(raw.quantity, `items[${i}].quantity`, { min: 0.01, max: LIMITS.MAX_QUANTITY })
        : 1;
      unitPriceMinor = toMinorUnits(unitVal, decimals);
      itemTotalMinor = toMinorUnits(unitVal * quantity, decimals);
    } else {
      throw new ValidationError(
        `items[${i}] must specify "price" (line total) or "unitPrice".`,
        `items[${i}].price`
      );
    }

    const rawAssigned = raw.assignedTo !== undefined ? raw.assignedTo : raw.assignees;
    let assignees;
    if (rawAssigned === undefined || rawAssigned === null) {
      // Omitting assignedTo means shared equally among all members
      assignees = members.slice();
    } else if (Array.isArray(rawAssigned)) {
      const seenAssignees = new Set();
      assignees = [];
      for (let j = 0; j < rawAssigned.length; j++) {
        const canonical = resolveMember(rawAssigned[j], lookup, `items[${i}].assignedTo[${j}]`);
        if (!seenAssignees.has(canonical)) {
          seenAssignees.add(canonical);
          assignees.push(canonical);
        }
      }
    } else {
      throw new ValidationError(`"items[${i}].assignedTo" must be an array of participant names.`, `items[${i}].assignedTo`);
    }

    subtotalMinor += itemTotalMinor;

    if (assignees.length > 0) {
      assignedSubtotalMinor += itemTotalMinor;
      const sharesMinor = splitMinorEqually(itemTotalMinor, assignees.length);
      assignees.forEach((memberName, idx) => {
        memberBaseMinor[memberName] += sharesMinor[idx];
        memberItems[memberName].push({
          name: itemName,
          shareMinor: sharesMinor[idx],
          share: fromMinorUnits(sharesMinor[idx], decimals),
          sharedWith: assignees.length,
        });
      });
    } else {
      unassignedSubtotalMinor += itemTotalMinor;
    }

    normalizedItems.push({
      name: itemName,
      quantity,
      unitPriceMinor,
      unitPrice: fromMinorUnits(unitPriceMinor, decimals),
      totalMinor: itemTotalMinor,
      total: fromMinorUnits(itemTotalMinor, decimals),
      assignedTo: assignees,
    });
  }

  if (fixedDiscountMinor !== null && fixedDiscountMinor > assignedSubtotalMinor) {
    throw new ValidationError(
      `"discountAmount" (${fromMinorUnits(fixedDiscountMinor, decimals)}) cannot exceed the assigned subtotal (${fromMinorUnits(assignedSubtotalMinor, decimals)}).`,
      'discountAmount'
    );
  }

  const discountTotalMinor = fixedDiscountMinor !== null
    ? fixedDiscountMinor
    : Math.round((assignedSubtotalMinor * discountPercent) / 100);

  const effectiveDiscountPercent = assignedSubtotalMinor > 0
    ? Number(((discountTotalMinor / assignedSubtotalMinor) * 100).toFixed(2))
    : 0;

  const netSubtotalMinor = Math.max(0, assignedSubtotalMinor - discountTotalMinor);

  if (fixedTipMinor !== null && fixedTipMinor > 0 && netSubtotalMinor === 0) {
    throw new ValidationError(
      '"tipAmount" cannot be applied proportionally when the net assigned subtotal is 0.',
      'tipAmount'
    );
  }

  const tipTotalMinor = fixedTipMinor !== null
    ? fixedTipMinor
    : Math.round((netSubtotalMinor * tipPercent) / 100);

  const effectiveTipPercent = netSubtotalMinor > 0
    ? Number(((tipTotalMinor / netSubtotalMinor) * 100).toFixed(2))
    : 0;

  const grandTotalMinor = netSubtotalMinor + tipTotalMinor;

  // Allocate discount proportionally to baseMinor (exact sum, zero-consumption stays 0)
  const baseWeights = members.map((name) => memberBaseMinor[name]);
  const memberDiscountsMinor = allocateProportionally(discountTotalMinor, baseWeights);

  // Compute netBase per member, then allocate tip proportionally to netBaseMinor
  const memberNetBaseMinor = members.map((name, idx) => Math.max(0, memberBaseMinor[name] - memberDiscountsMinor[idx]));
  const memberTipsMinor = allocateProportionally(tipTotalMinor, memberNetBaseMinor);

  const perMember = members.map((name, idx) => {
    const baseMinor = memberBaseMinor[name];
    const discMinor = memberDiscountsMinor[idx];
    const netMinor = memberNetBaseMinor[idx];
    const tipMinor = memberTipsMinor[idx];
    const totalMinor = netMinor + tipMinor;
    return {
      member: name,
      subtotalMinor: baseMinor,
      subtotal: fromMinorUnits(baseMinor, decimals),
      discountMinor: discMinor,
      discount: fromMinorUnits(discMinor, decimals),
      tipMinor,
      tip: fromMinorUnits(tipMinor, decimals),
      totalMinor,
      total: fromMinorUnits(totalMinor, decimals),
      items: memberItems[name],
    };
  });

  // Optional settlement when paidBy is supplied
  let settlement = null;
  if (body.paidBy !== undefined && body.paidBy !== null) {
    const paidMinorMap = parsePayers(body.paidBy, grandTotalMinor, lookup, decimals, 'paidBy');
    const balances = perMember.map((entry) => {
      const paidMinor = paidMinorMap[entry.member] || 0;
      const owedMinor = entry.totalMinor;
      const netMinor = paidMinor - owedMinor;
      return {
        member: entry.member,
        paidMinor,
        paid: fromMinorUnits(paidMinor, decimals),
        owedMinor,
        owed: fromMinorUnits(owedMinor, decimals),
        netMinor,
        net: fromMinorUnits(netMinor, decimals),
      };
    });
    const transfers = simplifyDebtsMinor(balances, decimals);
    settlement = {
      balances,
      transfers,
      transferCount: transfers.length,
      netSumMinor: balances.reduce((acc, b) => acc + b.netMinor, 0),
    };
  }

  const assignedPercentage = subtotalMinor > 0
    ? Math.min(100, Math.round((assignedSubtotalMinor / subtotalMinor) * 100))
    : 100;

  return {
    title: title || undefined,
    currency: currency.code,
    decimals,
    summary: {
      subtotalMinor,
      subtotal: fromMinorUnits(subtotalMinor, decimals),
      assignedSubtotalMinor,
      assignedSubtotal: fromMinorUnits(assignedSubtotalMinor, decimals),
      unassignedSubtotalMinor,
      unassignedSubtotal: fromMinorUnits(unassignedSubtotalMinor, decimals),
      assignedPercentage,
      discountPercent: hasDiscountPercent ? discountPercent : effectiveDiscountPercent,
      discountTotalMinor,
      discountTotal: fromMinorUnits(discountTotalMinor, decimals),
      netSubtotalMinor,
      netSubtotal: fromMinorUnits(netSubtotalMinor, decimals),
      tipPercent: hasTipPercent ? tipPercent : effectiveTipPercent,
      tipTotalMinor,
      tipTotal: fromMinorUnits(tipTotalMinor, decimals),
      grandTotalMinor,
      grandTotal: fromMinorUnits(grandTotalMinor, decimals),
      reconciledSumMinor: perMember.reduce((acc, m) => acc + m.totalMinor, 0),
    },
    perMember,
    items: normalizedItems,
    settlement,
  };
}

/**
 * Computes net balances and minimum-transfer settlement for a group.
 *
 * Supports two mutually exclusive input modes:
 * 1) `expenses` (+ `members`, optional manual `rates` for multi-currency conversion)
 *    - Supports equal split (`splitAmong`), percentage split (`shares: [{ member, percentage }]`),
 *      and custom amount split (`shares: [{ member, amount }]`), plus single or multiple payers (`paidBy`).
 * 2) `balances` (`[{ member, netAmount }]` or `[{ member, paid, owed }]`)
 *    - Enforces exact zero-sum balances.
 */
export function calculateSettlement(input) {
  const body = assertPlainObject(input, 'input');
  const currency = assertCurrency(body.currency ?? body.baseCurrency, 'currency');
  const decimals = currency.decimals;
  const title = assertOptionalString(body.title, 'title', LIMITS.MAX_TITLE_LENGTH);

  const hasExpenses = Array.isArray(body.expenses);
  const hasBalances = Array.isArray(body.balances);

  if (hasExpenses && hasBalances) {
    throw new ValidationError('Provide either "expenses" or "balances", not both.', 'expenses');
  }
  if (!hasExpenses && !hasBalances) {
    throw new ValidationError('Provide either "expenses" (with "members") or "balances".', 'expenses');
  }

  if (hasBalances) {
    if (body.balances.length === 0) {
      throw new ValidationError('"balances" must be a non-empty array.', 'balances');
    }
    if (body.balances.length > LIMITS.MAX_MEMBERS) {
      throw new ValidationError(`"balances" supports at most ${LIMITS.MAX_MEMBERS} participants.`, 'balances');
    }

    const seen = new Set();
    const balances = [];
    let netSumMinor = 0;

    for (let i = 0; i < body.balances.length; i++) {
      const entry = assertPlainObject(body.balances[i], `balances[${i}]`);
      const member = assertNonEmptyString(entry.member ?? entry.name, `balances[${i}].member`, LIMITS.MAX_NAME_LENGTH);
      const key = member.toLowerCase();
      if (seen.has(key)) {
        throw new ValidationError(`Duplicate participant "${member}" in "balances".`, `balances[${i}].member`);
      }
      seen.add(key);

      let paidMinor = null;
      let owedMinor = null;
      let netMinor;

      const hasNet = (entry.netAmount !== undefined && entry.netAmount !== null)
        || (entry.net !== undefined && entry.net !== null)
        || (entry.balance !== undefined && entry.balance !== null);
      const hasPaidOrOwed = (entry.paid !== undefined && entry.paid !== null)
        || (entry.owed !== undefined && entry.owed !== null);

      if (hasNet && hasPaidOrOwed) {
        throw new ValidationError(
          `balances[${i}] cannot specify both "netAmount" and "paid"/"owed".`,
          `balances[${i}]`
        );
      }

      if (hasNet) {
        const netVal = assertFiniteNumber(
          entry.netAmount ?? entry.net ?? entry.balance,
          `balances[${i}].netAmount`
        );
        netMinor = toMinorUnits(netVal, decimals);
      } else if (entry.paid !== undefined && entry.paid !== null && entry.owed !== undefined && entry.owed !== null) {
        paidMinor = toMinorUnits(assertNonNegativeAmount(entry.paid, `balances[${i}].paid`), decimals);
        owedMinor = toMinorUnits(assertNonNegativeAmount(entry.owed, `balances[${i}].owed`), decimals);
        netMinor = paidMinor - owedMinor;
      } else {
        throw new ValidationError(
          `balances[${i}] must specify "netAmount" (or both "paid" and "owed").`,
          `balances[${i}]`
        );
      }

      netSumMinor += netMinor;
      balances.push({
        member,
        ...(paidMinor !== null ? { paidMinor, paid: fromMinorUnits(paidMinor, decimals) } : {}),
        ...(owedMinor !== null ? { owedMinor, owed: fromMinorUnits(owedMinor, decimals) } : {}),
        netMinor,
        net: fromMinorUnits(netMinor, decimals),
      });
    }

    if (netSumMinor !== 0) {
      throw new ValidationError(
        `Balances must sum to 0 in ${currency.code} minor units; current sum is ${fromMinorUnits(netSumMinor, decimals)}.`,
        'balances',
        'NON_ZERO_SUM'
      );
    }

    const transfers = simplifyDebtsMinor(balances, decimals);
    const totalMovedMinor = transfers.reduce((acc, t) => acc + t.amountMinor, 0);

    return {
      title: title || undefined,
      mode: 'balances',
      currency: currency.code,
      decimals,
      summary: {
        memberCount: balances.length,
        transferCount: transfers.length,
        totalTransferVolumeMinor: totalMovedMinor,
        totalTransferVolume: fromMinorUnits(totalMovedMinor, decimals),
        netSumMinor: 0,
        isSettled: transfers.length === 0,
      },
      balances,
      transfers,
    };
  }

  // Mode: expenses
  const members = assertMemberList(body.members, 'members');
  const lookup = buildMemberLookup(members);

  if (body.expenses.length === 0) {
    throw new ValidationError('"expenses" must be a non-empty array.', 'expenses');
  }
  if (body.expenses.length > LIMITS.MAX_EXPENSES) {
    throw new ValidationError(`"expenses" supports at most ${LIMITS.MAX_EXPENSES} expenses per request.`, 'expenses');
  }

  // Optional manual exchange rates: { USD: 5.5, EUR: 6.0 } meaning 1 foreign unit = rate base currency units
  const rates = Object.create(null);
  if (body.rates !== undefined && body.rates !== null) {
    const rawRates = assertPlainObject(body.rates, 'rates');
    for (const [rawCode, rawRate] of Object.entries(rawRates)) {
      const foreignCfg = assertCurrency(rawCode, `rates.${rawCode}`);
      const rateVal = assertFiniteNumber(rawRate, `rates.${rawCode}`, { min: 0, max: LIMITS.MAX_RATE });
      if (rateVal <= 0) {
        throw new ValidationError(`"rates.${rawCode}" must be greater than 0.`, `rates.${rawCode}`);
      }
      rates[foreignCfg.code] = rateVal;
    }
  }

  const paidMinorMap = Object.create(null);
  const owedMinorMap = Object.create(null);
  for (const name of members) {
    paidMinorMap[name] = 0;
    owedMinorMap[name] = 0;
  }

  let totalBaseMinor = 0;
  const normalizedExpenses = [];

  for (let i = 0; i < body.expenses.length; i++) {
    const exp = assertPlainObject(body.expenses[i], `expenses[${i}]`);
    const desc = assertOptionalString(exp.description ?? exp.name, `expenses[${i}].description`, LIMITS.MAX_DESC_LENGTH) || `Expense #${i + 1}`;
    const amount = assertPositiveAmount(exp.amount, `expenses[${i}].amount`);
    const expCurrency = assertCurrency(exp.currency ?? currency.code, `expenses[${i}].currency`);

    let rate = 1;
    if (expCurrency.code !== currency.code) {
      if (rates[expCurrency.code] === undefined) {
        throw new ValidationError(
          `Missing manual exchange rate for "${expCurrency.code}" to "${currency.code}" in "rates.${expCurrency.code}".`,
          `rates.${expCurrency.code}`
        );
      }
      rate = rates[expCurrency.code];
    }

    const convertedAmount = amount * rate;
    if (!Number.isFinite(convertedAmount) || convertedAmount > LIMITS.MAX_AMOUNT) {
      throw new ValidationError(
        `Converted amount for expenses[${i}] exceeds maximum allowed value in ${currency.code}.`,
        `expenses[${i}].amount`
      );
    }

    const baseMinor = toMinorUnits(convertedAmount, decimals);
    if (baseMinor <= 0) {
      throw new ValidationError(`Converted amount for expenses[${i}] rounds to 0 in ${currency.code}.`, `expenses[${i}].amount`);
    }

    // Parse payers in expense's converted base minor units (or original currency when same currency)
    let expPaidMap;
    if (typeof exp.paidBy === 'string') {
      expPaidMap = parsePayers(exp.paidBy, baseMinor, lookup, decimals, `expenses[${i}].paidBy`);
    } else if (Array.isArray(exp.paidBy) && exp.paidBy.length > 0) {
      if (exp.paidBy.length > LIMITS.MAX_MEMBERS) {
        throw new ValidationError(`"expenses[${i}].paidBy" supports at most ${LIMITS.MAX_MEMBERS} payers.`, `expenses[${i}].paidBy`);
      }
      if (expCurrency.code !== currency.code) {
        // Convert each payer's amount in expense currency proportionally to baseMinor
        const rawPayers = exp.paidBy.map((p, idx) => {
          const obj = assertPlainObject(p, `expenses[${i}].paidBy[${idx}]`);
          return {
            member: resolveMember(obj.member ?? obj.name, lookup, `expenses[${i}].paidBy[${idx}].member`),
            amountOrigMinor: toMinorUnits(assertNonNegativeAmount(obj.amount, `expenses[${i}].paidBy[${idx}].amount`), expCurrency.decimals),
          };
        });
        const expectedOrigMinor = toMinorUnits(amount, expCurrency.decimals);
        const origSum = rawPayers.reduce((acc, p) => acc + p.amountOrigMinor, 0);
        if (origSum !== expectedOrigMinor) {
          throw new ValidationError(
            `Sum of "expenses[${i}].paidBy" amounts must equal expense amount (${amount} ${expCurrency.code}).`,
            `expenses[${i}].paidBy`
          );
        }
        const converted = allocateProportionally(baseMinor, rawPayers.map((p) => p.amountOrigMinor));
        expPaidMap = Object.create(null);
        rawPayers.forEach((p, idx) => {
          expPaidMap[p.member] = (expPaidMap[p.member] || 0) + converted[idx];
        });
      } else {
        expPaidMap = parsePayers(exp.paidBy, baseMinor, lookup, decimals, `expenses[${i}].paidBy`);
      }
    } else {
      throw new ValidationError(
        `"expenses[${i}].paidBy" must be a participant name or non-empty array of { member, amount }.`,
        `expenses[${i}].paidBy`
      );
    }

    for (const [payer, amtMinor] of Object.entries(expPaidMap)) {
      paidMinorMap[payer] += amtMinor;
    }

    if (exp.shares !== undefined && exp.shares !== null && exp.splitAmong !== undefined && exp.splitAmong !== null) {
      throw new ValidationError(
        `expenses[${i}] cannot specify both "shares" and "splitAmong".`,
        `expenses[${i}].shares`
      );
    }

    // Parse split: shares (custom amount OR percentage) OR splitAmong (equal)
    const expOwedMap = Object.create(null);
    if (exp.shares !== undefined && exp.shares !== null) {
      if (!Array.isArray(exp.shares) || exp.shares.length === 0) {
        throw new ValidationError(`"expenses[${i}].shares" must be a non-empty array.`, `expenses[${i}].shares`);
      }
      if (exp.shares.length > LIMITS.MAX_MEMBERS) {
        throw new ValidationError(`"expenses[${i}].shares" supports at most ${LIMITS.MAX_MEMBERS} entries.`, `expenses[${i}].shares`);
      }
      const hasPercentages = exp.shares.some((s) => s && typeof s === 'object' && s.percentage !== undefined && s.percentage !== null);
      const hasAmounts = exp.shares.some((s) => s && typeof s === 'object' && s.amount !== undefined && s.amount !== null);
      if (hasPercentages && hasAmounts) {
        throw new ValidationError(
          `expenses[${i}].shares cannot mix "percentage" and "amount".`,
          `expenses[${i}].shares`
        );
      }

      if (hasPercentages) {
        let pctSum = 0;
        const parsedShares = exp.shares.map((s, idx) => {
          const obj = assertPlainObject(s, `expenses[${i}].shares[${idx}]`);
          const m = resolveMember(obj.member ?? obj.name, lookup, `expenses[${i}].shares[${idx}].member`);
          const pct = assertPercent(obj.percentage, `expenses[${i}].shares[${idx}].percentage`);
          pctSum += pct;
          return { member: m, weight: Math.round(pct * 10000) };
        });
        if (Math.abs(pctSum - 100) > 0.01) {
          throw new ValidationError(
            `Percentages in "expenses[${i}].shares" must sum to 100% (currently ${Number(pctSum.toFixed(2))}%).`,
            `expenses[${i}].shares`
          );
        }
        const allocated = allocateProportionally(baseMinor, parsedShares.map((s) => s.weight));
        parsedShares.forEach((s, idx) => {
          owedMinorMap[s.member] += allocated[idx];
          expOwedMap[s.member] = (expOwedMap[s.member] || 0) + allocated[idx];
        });
      } else if (hasAmounts) {
        const expectedOrigMinor = toMinorUnits(amount, expCurrency.decimals);
        const parsedShares = exp.shares.map((s, idx) => {
          const obj = assertPlainObject(s, `expenses[${i}].shares[${idx}]`);
          const m = resolveMember(obj.member ?? obj.name, lookup, `expenses[${i}].shares[${idx}].member`);
          const amtMinor = toMinorUnits(assertNonNegativeAmount(obj.amount, `expenses[${i}].shares[${idx}].amount`), expCurrency.decimals);
          return { member: m, amtMinor };
        });
        const sumOrig = parsedShares.reduce((acc, s) => acc + s.amtMinor, 0);
        if (sumOrig !== expectedOrigMinor) {
          throw new ValidationError(
            `Custom amounts in "expenses[${i}].shares" must sum to expense amount (${amount} ${expCurrency.code}).`,
            `expenses[${i}].shares`
          );
        }
        const converted = expCurrency.code === currency.code
          ? parsedShares.map((s) => s.amtMinor)
          : allocateProportionally(baseMinor, parsedShares.map((s) => s.amtMinor));
        parsedShares.forEach((s, idx) => {
          owedMinorMap[s.member] += converted[idx];
          expOwedMap[s.member] = (expOwedMap[s.member] || 0) + converted[idx];
        });
      } else {
        throw new ValidationError(
          `Each item in "expenses[${i}].shares" must specify "percentage" or "amount".`,
          `expenses[${i}].shares`
        );
      }
    } else {
      let splitAmong;
      if (exp.splitAmong === undefined || exp.splitAmong === null) {
        splitAmong = members.slice();
      } else if (Array.isArray(exp.splitAmong) && exp.splitAmong.length > 0) {
        const seenSplit = new Set();
        splitAmong = [];
        for (let j = 0; j < exp.splitAmong.length; j++) {
          const canonical = resolveMember(exp.splitAmong[j], lookup, `expenses[${i}].splitAmong[${j}]`);
          if (!seenSplit.has(canonical)) {
            seenSplit.add(canonical);
            splitAmong.push(canonical);
          }
        }
      } else {
        throw new ValidationError(
          `"expenses[${i}].splitAmong" must be a non-empty array of participant names.`,
          `expenses[${i}].splitAmong`
        );
      }

      const sharesMinor = splitMinorEqually(baseMinor, splitAmong.length);
      splitAmong.forEach((m, idx) => {
        owedMinorMap[m] += sharesMinor[idx];
        expOwedMap[m] = sharesMinor[idx];
      });
    }

    totalBaseMinor += baseMinor;
    normalizedExpenses.push({
      description: desc,
      amount,
      currency: expCurrency.code,
      rate,
      baseAmountMinor: baseMinor,
      baseAmount: fromMinorUnits(baseMinor, decimals),
      paidBy: Object.entries(expPaidMap).map(([member, amountMinor]) => ({
        member,
        amountMinor,
        amount: fromMinorUnits(amountMinor, decimals),
      })),
      split: Object.entries(expOwedMap).map(([member, amountMinor]) => ({
        member,
        amountMinor,
        amount: fromMinorUnits(amountMinor, decimals),
      })),
    });
  }

  const balances = members.map((member) => {
    const paidMinor = paidMinorMap[member];
    const owedMinor = owedMinorMap[member];
    const netMinor = paidMinor - owedMinor;
    return {
      member,
      paidMinor,
      paid: fromMinorUnits(paidMinor, decimals),
      owedMinor,
      owed: fromMinorUnits(owedMinor, decimals),
      netMinor,
      net: fromMinorUnits(netMinor, decimals),
    };
  });

  const netSumMinor = balances.reduce((acc, b) => acc + b.netMinor, 0);
  const transfers = simplifyDebtsMinor(balances, decimals);
  const totalMovedMinor = transfers.reduce((acc, t) => acc + t.amountMinor, 0);

  return {
    title: title || undefined,
    mode: 'expenses',
    currency: currency.code,
    decimals,
    summary: {
      memberCount: members.length,
      expenseCount: normalizedExpenses.length,
      totalSpentMinor: totalBaseMinor,
      totalSpent: fromMinorUnits(totalBaseMinor, decimals),
      transferCount: transfers.length,
      totalTransferVolumeMinor: totalMovedMinor,
      totalTransferVolume: fromMinorUnits(totalMovedMinor, decimals),
      netSumMinor,
      isSettled: transfers.length === 0,
    },
    balances,
    transfers,
    expenses: normalizedExpenses,
  };
}
