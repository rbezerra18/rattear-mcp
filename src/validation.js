/**
 * Strict input validation and anti-abuse bounds for Rattear API & MCP tools.
 * Rejects negative values, NaN/Infinity, oversized arrays/strings, and invalid currencies.
 */

import { resolveCurrency } from './currencies.js';

export const LIMITS = Object.freeze({
  MAX_BODY_BYTES: 64 * 1024, // 64 KB
  MAX_MEMBERS: 50,
  MAX_ITEMS: 200,
  MAX_EXPENSES: 200,
  MAX_NAME_LENGTH: 80,
  MAX_DESC_LENGTH: 120,
  MAX_TITLE_LENGTH: 120,
  MAX_AMOUNT: 100_000_000, // 100M (safe even with 100x minor units and multi-currency rates)
  MAX_RATE: 100_000,
  MAX_PERCENT: 100,
  MAX_QUANTITY: 1000,
});

export class ValidationError extends Error {
  constructor(message, field = null, code = 'INVALID_INPUT') {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
    this.code = code;
    this.status = 400;
  }
}

export function assertPlainObject(value, field = 'body') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError(`"${field}" must be a JSON object.`, field);
  }
  return value;
}

export function assertNonEmptyString(value, field, maxLen = LIMITS.MAX_NAME_LENGTH) {
  if (typeof value !== 'string') {
    throw new ValidationError(`"${field}" must be a non-empty string.`, field);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ValidationError(`"${field}" cannot be empty.`, field);
  }
  if (trimmed.length > maxLen) {
    throw new ValidationError(`"${field}" exceeds maximum length of ${maxLen} characters.`, field);
  }
  return trimmed;
}

export function assertOptionalString(value, field, maxLen = LIMITS.MAX_DESC_LENGTH) {
  if (value === undefined || value === null || value === '') {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ValidationError(`"${field}" must be a string.`, field);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLen) {
    throw new ValidationError(`"${field}" exceeds maximum length of ${maxLen} characters.`, field);
  }
  return trimmed;
}

export function assertFiniteNumber(value, field, { min = -LIMITS.MAX_AMOUNT, max = LIMITS.MAX_AMOUNT } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationError(`"${field}" must be a finite number.`, field);
  }
  if (value < min || value > max) {
    throw new ValidationError(`"${field}" must be between ${min} and ${max}.`, field);
  }
  return value;
}

export function assertNonNegativeAmount(value, field) {
  return assertFiniteNumber(value, field, { min: 0, max: LIMITS.MAX_AMOUNT });
}

export function assertPositiveAmount(value, field) {
  const num = assertFiniteNumber(value, field, { min: 0, max: LIMITS.MAX_AMOUNT });
  if (num <= 0) {
    throw new ValidationError(`"${field}" must be greater than 0.`, field);
  }
  return num;
}

export function assertPercent(value, field) {
  if (value === undefined || value === null) return 0;
  return assertFiniteNumber(value, field, { min: 0, max: LIMITS.MAX_PERCENT });
}

export function assertCurrency(rawCode, field = 'currency') {
  const cfg = resolveCurrency(rawCode);
  if (!cfg) {
    throw new ValidationError(
      `"${field}" must be a valid 3-letter ISO 4217 currency code (e.g. BRL, USD, EUR, ARS, JPY).`,
      field
    );
  }
  return cfg;
}

export function assertLanguage(rawLang, field = 'language') {
  if (rawLang === undefined || rawLang === null || rawLang === '') {
    return 'en';
  }
  if (typeof rawLang !== 'string') {
    throw new ValidationError(`"${field}" must be one of "pt", "en", or "es".`, field);
  }
  const norm = rawLang.trim().toLowerCase();
  if (norm === 'pt' || norm === 'pt-br' || norm === 'pt_br') return 'pt';
  if (norm === 'en' || norm === 'en-us' || norm === 'en-gb') return 'en';
  if (norm === 'es' || norm === 'es-419' || norm === 'es-ar' || norm === 'es-es' || norm === 'es-mx') return 'es';
  throw new ValidationError(`"${field}" must be one of "pt", "en", or "es".`, field);
}

export function assertMemberList(rawMembers, field = 'members') {
  if (!Array.isArray(rawMembers) || rawMembers.length === 0) {
    throw new ValidationError(`"${field}" must be a non-empty array of participant names.`, field);
  }
  if (rawMembers.length > LIMITS.MAX_MEMBERS) {
    throw new ValidationError(`"${field}" supports at most ${LIMITS.MAX_MEMBERS} participants.`, field);
  }

  const members = [];
  const seen = new Set();

  for (let i = 0; i < rawMembers.length; i++) {
    const entry = rawMembers[i];
    const rawName = typeof entry === 'string'
      ? entry
      : (entry && typeof entry === 'object' ? entry.name : null);
    const name = assertNonEmptyString(rawName, `${field}[${i}]`, LIMITS.MAX_NAME_LENGTH);
    const key = name.toLowerCase();
    if (seen.has(key)) {
      throw new ValidationError(`Duplicate participant name "${name}" in "${field}".`, `${field}[${i}]`);
    }
    seen.add(key);
    members.push(name);
  }

  return members;
}
