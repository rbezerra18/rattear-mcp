/**
 * Plain-language split explanations and WhatsApp/chat share text builders
 * in Portuguese (pt), English (en), and Spanish (es).
 *
 * Read-only, deterministic, no auto-sending, no external calls.
 */

import { formatMinorUnits, resolveCurrency } from './currencies.js';
import { calculateSettlement, splitBill } from './math.js';
import {
  LIMITS,
  ValidationError,
  assertLanguage,
  assertOptionalString,
  assertPlainObject,
} from './validation.js';

const STRINGS = Object.freeze({
  pt: Object.freeze({
    billTitleDefault: 'Resumo da conta',
    settlementTitleDefault: 'Acerto do grupo',
    subtotal: 'Subtotal',
    assignedSubtotal: 'Subtotal atribuído',
    unassignedWarning: (amt) => `Atenção: há ${amt} em itens ainda não atribuídos a ninguém.`,
    discount: (pct) => `Desconto proporcional (${pct}%)`,
    tip: (pct) => `Gorjeta / serviço proporcional (${pct}%)`,
    grandTotal: 'Total final',
    perPersonHeading: 'Quanto cada pessoa paga:',
    noConsumption: 'não consumiu itens',
    itemDetail: (name, amt, shared) => shared > 1 ? `${name} (${amt}, dividido entre ${shared})` : `${name} (${amt})`,
    memberBreakdown: (base, disc, tip, total) => {
      const parts = [`consumo ${base}`];
      if (disc) parts.push(`desconto -${disc}`);
      if (tip) parts.push(`gorjeta +${tip}`);
      return `${total} (${parts.join(' · ')})`;
    },
    settlementHeading: 'Transferências sugeridas (menor número possível):',
    transferLine: (from, to, amt) => `${from} → ${to}: ${amt}`,
    alreadySettled: 'Tudo quitado! Nenhuma transferência é necessária.',
    balancesHeading: 'Saldos líquidos:',
    paidVsOwed: (paid, owed, net, isCreditor) =>
      `pagou ${paid}, consumiu ${owed} → ${isCreditor ? `recebe ${net}` : `paga ${net}`}`,
    balanceZero: 'quitado (0)',
    shareHeader: (title) => `*${title}* 🧾`,
    shareTransferHeader: '*Acertos sugeridos:*',
    sharePaymentNote: (label, key) => `${label}: ${key}`,
    shareFooter: 'Calculado com Rattear • rattear.app',
    explainNote: 'Cálculo determinístico em unidades mínimas da moeda (sem centavos perdidos).',
  }),
  en: Object.freeze({
    billTitleDefault: 'Bill Split Summary',
    settlementTitleDefault: 'Group Settlement',
    subtotal: 'Subtotal',
    assignedSubtotal: 'Assigned subtotal',
    unassignedWarning: (amt) => `Note: ${amt} in items have not been assigned to anyone yet.`,
    discount: (pct) => `Proportional discount (${pct}%)`,
    tip: (pct) => `Proportional tip / service (${pct}%)`,
    grandTotal: 'Grand total',
    perPersonHeading: 'Per-person breakdown:',
    noConsumption: 'no items consumed',
    itemDetail: (name, amt, shared) => shared > 1 ? `${name} (${amt}, split ${shared} ways)` : `${name} (${amt})`,
    memberBreakdown: (base, disc, tip, total) => {
      const parts = [`items ${base}`];
      if (disc) parts.push(`discount -${disc}`);
      if (tip) parts.push(`tip +${tip}`);
      return `${total} (${parts.join(' · ')})`;
    },
    settlementHeading: 'Suggested transfers (fewest possible):',
    transferLine: (from, to, amt) => `${from} → ${to}: ${amt}`,
    alreadySettled: 'All settled! No transfers are needed.',
    balancesHeading: 'Net balances:',
    paidVsOwed: (paid, owed, net, isCreditor) =>
      `paid ${paid}, share ${owed} → ${isCreditor ? `receives ${net}` : `owes ${net}`}`,
    balanceZero: 'settled (0)',
    shareHeader: (title) => `*${title}* 🧾`,
    shareTransferHeader: '*Suggested transfers:*',
    sharePaymentNote: (label, key) => `${label}: ${key}`,
    shareFooter: 'Calculated with Rattear • rattear.app',
    explainNote: 'Deterministic integer minor-unit math (zero rounding drift).',
  }),
  es: Object.freeze({
    billTitleDefault: 'Resumen de la cuenta',
    settlementTitleDefault: 'Liquidación del grupo',
    subtotal: 'Subtotal',
    assignedSubtotal: 'Subtotal asignado',
    unassignedWarning: (amt) => `Atención: hay ${amt} en ítems todavía sin asignar.`,
    discount: (pct) => `Descuento proporcional (${pct}%)`,
    tip: (pct) => `Propina / servicio proporcional (${pct}%)`,
    grandTotal: 'Total final',
    perPersonHeading: 'Cuánto paga cada persona:',
    noConsumption: 'no consumió ítems',
    itemDetail: (name, amt, shared) => shared > 1 ? `${name} (${amt}, entre ${shared})` : `${name} (${amt})`,
    memberBreakdown: (base, disc, tip, total) => {
      const parts = [`consumo ${base}`];
      if (disc) parts.push(`descuento -${disc}`);
      if (tip) parts.push(`propina +${tip}`);
      return `${total} (${parts.join(' · ')})`;
    },
    settlementHeading: 'Transferencias sugeridas (menor cantidad posible):',
    transferLine: (from, to, amt) => `${from} → ${to}: ${amt}`,
    alreadySettled: '¡Todo saldado! No hacen falta transferencias.',
    balancesHeading: 'Saldos netos:',
    paidVsOwed: (paid, owed, net, isCreditor) =>
      `pagó ${paid}, consumió ${owed} → ${isCreditor ? `recibe ${net}` : `debe ${net}`}`,
    balanceZero: 'saldado (0)',
    shareHeader: (title) => `*${title}* 🧾`,
    shareTransferHeader: '*Transferencias sugeridas:*',
    sharePaymentNote: (label, key) => `${label}: ${key}`,
    shareFooter: 'Calculado con Rattear • rattear.app',
    explainNote: 'Cálculo determinístico en unidades mínimas de la moneda (sin centavos perdidos).',
  }),
});

function formatPercentClean(pct, lang = 'en') {
  const s = String(Number((Number(pct) || 0).toFixed(2)));
  return lang === 'en' ? s : s.replace('.', ',');
}

function computeResultFromInput(body) {
  const hasItems = Array.isArray(body.items);
  const hasExpensesOrBalances = Array.isArray(body.expenses) || Array.isArray(body.balances);

  if (hasItems && hasExpensesOrBalances) {
    throw new ValidationError('Provide either bill-split fields ("items") or settlement fields ("expenses"/"balances"), not both.');
  }
  if (!hasItems && !hasExpensesOrBalances) {
    throw new ValidationError('Provide either "items" (for a bill split) or "expenses"/"balances" (for a group settlement).');
  }

  return hasItems
    ? { kind: 'bill', result: splitBill(body) }
    : { kind: 'settlement', result: calculateSettlement(body) };
}

/**
 * Generates a clear, step-by-step plain-language explanation of a bill split or settlement in PT/EN/ES.
 */
export function explainSplit(input) {
  const body = assertPlainObject(input, 'input');
  const lang = assertLanguage(body.language ?? body.lang, 'language');
  const t = STRINGS[lang];
  const { kind, result } = computeResultFromInput(body);
  const cfg = resolveCurrency(result.currency);
  const fmt = (minor) => formatMinorUnits(minor, cfg, lang);

  const lines = [];

  if (kind === 'bill') {
    const heading = result.title || t.billTitleDefault;
    lines.push(`${heading} (${result.currency})`);
    lines.push('');
    lines.push(`${t.subtotal}: ${fmt(result.summary.subtotalMinor)}`);
    if (result.summary.unassignedSubtotalMinor > 0) {
      lines.push(t.unassignedWarning(fmt(result.summary.unassignedSubtotalMinor)));
    }
    if (result.summary.discountTotalMinor > 0) {
      lines.push(`${t.discount(formatPercentClean(result.summary.discountPercent, lang))}: -${fmt(result.summary.discountTotalMinor)}`);
    }
    if (result.summary.tipTotalMinor > 0) {
      lines.push(`${t.tip(formatPercentClean(result.summary.tipPercent, lang))}: +${fmt(result.summary.tipTotalMinor)}`);
    }
    lines.push(`${t.grandTotal}: ${fmt(result.summary.grandTotalMinor)}`);
    lines.push('');
    lines.push(t.perPersonHeading);

    for (const m of result.perMember) {
      if (m.totalMinor === 0 && m.items.length === 0) {
        lines.push(`- ${m.member}: ${fmt(0)} (${t.noConsumption})`);
        continue;
      }
      const breakdown = t.memberBreakdown(
        fmt(m.subtotalMinor),
        m.discountMinor > 0 ? fmt(m.discountMinor) : '',
        m.tipMinor > 0 ? fmt(m.tipMinor) : '',
        fmt(m.totalMinor)
      );
      const itemList = m.items.map((it) => t.itemDetail(it.name, fmt(it.shareMinor), it.sharedWith)).join(', ');
      lines.push(`- ${m.member}: ${breakdown}${itemList ? ` — ${itemList}` : ''}`);
    }

    if (result.settlement) {
      lines.push('');
      lines.push(t.settlementHeading);
      if (result.settlement.transfers.length === 0) {
        lines.push(`- ${t.alreadySettled}`);
      } else {
        for (const tr of result.settlement.transfers) {
          lines.push(`- ${t.transferLine(tr.from, tr.to, fmt(tr.amountMinor))}`);
        }
      }
    }
  } else {
    const heading = result.title || t.settlementTitleDefault;
    lines.push(`${heading} (${result.currency})`);
    lines.push('');
    lines.push(t.balancesHeading);

    for (const b of result.balances) {
      if (b.netMinor === 0) {
        lines.push(`- ${b.member}: ${t.balanceZero}`);
      } else if (b.paidMinor !== undefined && b.owedMinor !== undefined) {
        const isCreditor = b.netMinor > 0;
        lines.push(
          `- ${b.member}: ${t.paidVsOwed(fmt(b.paidMinor), fmt(b.owedMinor), fmt(Math.abs(b.netMinor)), isCreditor)}`
        );
      } else {
        const sign = b.netMinor > 0 ? '+' : '-';
        lines.push(`- ${b.member}: ${sign}${fmt(Math.abs(b.netMinor))}`);
      }
    }

    lines.push('');
    lines.push(t.settlementHeading);
    if (result.transfers.length === 0) {
      lines.push(`- ${t.alreadySettled}`);
    } else {
      for (const tr of result.transfers) {
        lines.push(`- ${t.transferLine(tr.from, tr.to, fmt(tr.amountMinor))}`);
      }
    }
  }

  lines.push('');
  lines.push(t.explainNote);

  return {
    language: lang,
    kind,
    currency: result.currency,
    explanation: lines.join('\n'),
    calculation: result,
  };
}

/**
 * Generates a clean, ready-to-copy WhatsApp / chat summary message in PT/EN/ES (never auto-sent).
 */
export function createShareText(input) {
  const body = assertPlainObject(input, 'input');
  const lang = assertLanguage(body.language ?? body.lang, 'language');
  const t = STRINGS[lang];
  const paymentMethod = assertOptionalString(body.paymentMethod, 'paymentMethod', LIMITS.MAX_NAME_LENGTH);
  const paymentKey = assertOptionalString(body.paymentKey, 'paymentKey', LIMITS.MAX_DESC_LENGTH);
  const { kind, result } = computeResultFromInput(body);
  const cfg = resolveCurrency(result.currency);
  const fmt = (minor) => formatMinorUnits(minor, cfg, lang);

  const lines = [];

  if (kind === 'bill') {
    lines.push(t.shareHeader(result.title || t.billTitleDefault));

    const payableMembers = result.perMember.filter((m) => m.totalMinor > 0);
    if (payableMembers.length > 0) {
      lines.push('');
      for (const m of payableMembers) {
        lines.push(`👤 *${m.member}*: ${fmt(m.totalMinor)}`);
      }
    }

    lines.push('');
    lines.push(`${t.subtotal}: ${fmt(result.summary.subtotalMinor)}`);
    if (result.summary.unassignedSubtotalMinor > 0) {
      lines.push(`${t.assignedSubtotal}: ${fmt(result.summary.assignedSubtotalMinor)}`);
      lines.push(`⚠️ ${t.unassignedWarning(fmt(result.summary.unassignedSubtotalMinor))}`);
    }
    if (result.summary.discountTotalMinor > 0) {
      lines.push(`${t.discount(formatPercentClean(result.summary.discountPercent, lang))}: -${fmt(result.summary.discountTotalMinor)}`);
    }
    if (result.summary.tipTotalMinor > 0) {
      lines.push(`${t.tip(formatPercentClean(result.summary.tipPercent, lang))}: +${fmt(result.summary.tipTotalMinor)}`);
    }
    lines.push(`*${t.grandTotal}*: ${fmt(result.summary.grandTotalMinor)}`);

    if (result.settlement && result.settlement.transfers.length > 0) {
      lines.push('');
      lines.push(t.shareTransferHeader);
      for (const tr of result.settlement.transfers) {
        lines.push(`• ${tr.from} → ${tr.to}: *${fmt(tr.amountMinor)}*`);
      }
    }
  } else {
    lines.push(t.shareHeader(result.title || t.settlementTitleDefault));
    lines.push('');

    if (result.transfers.length === 0) {
      lines.push(t.alreadySettled);
    } else {
      lines.push(t.shareTransferHeader);
      for (const tr of result.transfers) {
        lines.push(`• ${tr.from} → ${tr.to}: *${fmt(tr.amountMinor)}*`);
      }
    }
  }

  if (paymentKey) {
    const label = paymentMethod || (lang === 'pt' ? 'Pix' : lang === 'es' ? 'Alias / CBU' : 'Payment');
    lines.push('');
    lines.push(`💳 ${t.sharePaymentNote(label, paymentKey)}`);
  }

  lines.push('');
  lines.push(t.shareFooter);

  const text = lines.join('\n');
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(text)}`;

  return {
    language: lang,
    kind,
    currency: result.currency,
    text,
    whatsappUrl,
    calculation: result,
  };
}
