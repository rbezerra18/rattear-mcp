/**
 * ISO 4217 currency metadata and deterministic minor-unit formatting.
 * Zero runtime dependencies; works identically in Cloudflare Workers and Node.js.
 */

export const KNOWN_CURRENCIES = Object.freeze({
  BRL: Object.freeze({ code: 'BRL', symbol: 'R$', decimals: 2, locale: 'pt-BR', decimalSep: ',', thousandsSep: '.' }),
  USD: Object.freeze({ code: 'USD', symbol: '$', decimals: 2, locale: 'en-US', decimalSep: '.', thousandsSep: ',' }),
  EUR: Object.freeze({ code: 'EUR', symbol: '€', decimals: 2, locale: 'de-DE', decimalSep: ',', thousandsSep: '.' }),
  ARS: Object.freeze({ code: 'ARS', symbol: '$', decimals: 2, locale: 'es-AR', decimalSep: ',', thousandsSep: '.' }),
  GBP: Object.freeze({ code: 'GBP', symbol: '£', decimals: 2, locale: 'en-GB', decimalSep: '.', thousandsSep: ',' }),
  MXN: Object.freeze({ code: 'MXN', symbol: '$', decimals: 2, locale: 'es-MX', decimalSep: '.', thousandsSep: ',' }),
  CAD: Object.freeze({ code: 'CAD', symbol: 'CA$', decimals: 2, locale: 'en-CA', decimalSep: '.', thousandsSep: ',' }),
  AUD: Object.freeze({ code: 'AUD', symbol: 'A$', decimals: 2, locale: 'en-AU', decimalSep: '.', thousandsSep: ',' }),
  CHF: Object.freeze({ code: 'CHF', symbol: 'CHF', decimals: 2, locale: 'de-CH', decimalSep: '.', thousandsSep: "'" }),
  UYU: Object.freeze({ code: 'UYU', symbol: '$U', decimals: 2, locale: 'es-UY', decimalSep: ',', thousandsSep: '.' }),
  COP: Object.freeze({ code: 'COP', symbol: '$', decimals: 2, locale: 'es-CO', decimalSep: ',', thousandsSep: '.' }),
  PEN: Object.freeze({ code: 'PEN', symbol: 'S/', decimals: 2, locale: 'es-PE', decimalSep: '.', thousandsSep: ',' }),
  BOB: Object.freeze({ code: 'BOB', symbol: 'Bs', decimals: 2, locale: 'es-BO', decimalSep: ',', thousandsSep: '.' }),
  CLP: Object.freeze({ code: 'CLP', symbol: '$', decimals: 0, locale: 'es-CL', decimalSep: ',', thousandsSep: '.' }),
  JPY: Object.freeze({ code: 'JPY', symbol: '¥', decimals: 0, locale: 'ja-JP', decimalSep: '.', thousandsSep: ',' }),
  PYG: Object.freeze({ code: 'PYG', symbol: '₲', decimals: 0, locale: 'es-PY', decimalSep: ',', thousandsSep: '.' }),
  KRW: Object.freeze({ code: 'KRW', symbol: '₩', decimals: 0, locale: 'ko-KR', decimalSep: '.', thousandsSep: ',' }),
});

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

export function resolveCurrency(rawCode = 'BRL') {
  if (rawCode === undefined || rawCode === null || rawCode === '') {
    return KNOWN_CURRENCIES.BRL;
  }
  if (typeof rawCode !== 'string') {
    return null;
  }
  const code = rawCode.trim().toUpperCase();
  if (!ISO_CURRENCY_RE.test(code)) {
    return null;
  }
  if (KNOWN_CURRENCIES[code]) {
    return KNOWN_CURRENCIES[code];
  }
  return Object.freeze({
    code,
    symbol: code,
    decimals: 2,
    locale: 'en-US',
    decimalSep: '.',
    thousandsSep: ',',
  });
}

export function minorFactor(decimals) {
  return 10 ** decimals;
}

export function toMinorUnits(amount, decimals) {
  const factor = minorFactor(decimals);
  const minor = Math.round(amount * factor);
  if (!Number.isSafeInteger(minor)) {
    throw new RangeError('Calculated minor units exceed safe integer bounds.');
  }
  return minor === 0 ? 0 : minor;
}

export function fromMinorUnits(minorUnits, decimals) {
  const factor = minorFactor(decimals);
  const value = minorUnits / factor;
  const normalized = decimals === 0 ? Math.round(value) : Number(value.toFixed(decimals));
  return normalized === 0 ? 0 : normalized;
}

/**
 * Deterministic currency formatting without relying on host ICU variations.
 */
export function formatMinorUnits(minorUnits, currencyConfig, lang = null) {
  const cfg = typeof currencyConfig === 'string'
    ? (resolveCurrency(currencyConfig) || KNOWN_CURRENCIES.BRL)
    : (currencyConfig || KNOWN_CURRENCIES.BRL);

  const isNeg = minorUnits < 0;
  const absMinor = Math.abs(Math.round(minorUnits));
  const decimals = cfg.decimals;

  // Choose separators consistent with requested language when currency is generic,
  // or keep currency's canonical separators when known.
  let decimalSep = cfg.decimalSep;
  let thousandsSep = cfg.thousandsSep;
  if (!KNOWN_CURRENCIES[cfg.code] && lang) {
    if (lang === 'pt' || lang === 'es') {
      decimalSep = ',';
      thousandsSep = '.';
    } else {
      decimalSep = '.';
      thousandsSep = ',';
    }
  }

  let intPart;
  let fracPart = '';
  if (decimals === 0) {
    intPart = String(absMinor);
  } else {
    const padded = String(absMinor).padStart(decimals + 1, '0');
    intPart = padded.slice(0, -decimals);
    fracPart = padded.slice(-decimals);
  }

  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep);
  const numberText = decimals > 0 ? `${groupedInt}${decimalSep}${fracPart}` : groupedInt;
  const sign = isNeg ? '-' : '';
  const suffix = cfg.symbol === '$' && cfg.code !== 'USD' ? ` ${cfg.code}` : '';

  return `${sign}${cfg.symbol} ${numberText}${suffix}`;
}

export function formatAmount(amount, currencyCode, lang = null) {
  const cfg = resolveCurrency(currencyCode) || KNOWN_CURRENCIES.BRL;
  return formatMinorUnits(toMinorUnits(amount, cfg.decimals), cfg, lang);
}
