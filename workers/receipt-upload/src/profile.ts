import type { AuthUser } from './auth';
import { AuthError } from './auth';
import { execute } from './turso';

export const SUPPORTED_CURRENCIES = [
  'AUD',
  'USD',
  'EUR',
  'GBP',
  'INR',
  'NZD',
  'CAD',
  'SGD',
  'JPY',
  'CNY',
  'HKD',
  'AED',
  'CHF',
  'ZAR',
  'MYR',
  'THB',
  'IDR',
  'PHP',
  'KRW',
  'SAR',
] as const;

export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

const REGION_CURRENCY: Record<string, CurrencyCode> = {
  AU: 'AUD',
  US: 'USD',
  GB: 'GBP',
  IN: 'INR',
  NZ: 'NZD',
  CA: 'CAD',
  SG: 'SGD',
  JP: 'JPY',
  CN: 'CNY',
  HK: 'HKD',
  AE: 'AED',
  CH: 'CHF',
  ZA: 'ZAR',
  MY: 'MYR',
  TH: 'THB',
  ID: 'IDR',
  PH: 'PHP',
  KR: 'KRW',
  SA: 'SAR',
  AT: 'EUR',
  BE: 'EUR',
  CY: 'EUR',
  DE: 'EUR',
  EE: 'EUR',
  ES: 'EUR',
  FI: 'EUR',
  FR: 'EUR',
  GR: 'EUR',
  IE: 'EUR',
  IT: 'EUR',
  LT: 'EUR',
  LU: 'EUR',
  LV: 'EUR',
  MT: 'EUR',
  NL: 'EUR',
  PT: 'EUR',
  SI: 'EUR',
  SK: 'EUR',
};

export function normalizeCountryCode(value?: string | null): string | null {
  if (!value) return null;
  const code = value.trim().toUpperCase();
  if (code.length !== 2 || code === 'XX' || code === 'T1') return null;
  if (!/^[A-Z]{2}$/.test(code)) return null;
  return code;
}

export function currencyForCountry(country?: string | null): CurrencyCode | null {
  const code = normalizeCountryCode(country);
  if (!code) return null;
  return REGION_CURRENCY[code] ?? null;
}

export function normalizeCurrencyCode(
  value?: string | null,
  fallback?: string | null
): CurrencyCode | null {
  const code = value?.trim().toUpperCase();
  if (code && SUPPORTED_CURRENCIES.includes(code as CurrencyCode)) {
    return code as CurrencyCode;
  }
  const fallbackCode = fallback?.trim().toUpperCase();
  if (fallbackCode && SUPPORTED_CURRENCIES.includes(fallbackCode as CurrencyCode)) {
    return fallbackCode as CurrencyCode;
  }
  return null;
}

export function displayNameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? 'Traveller';
  const cleaned = local
    .replace(/\+.*/, '')
    .replace(/[._-]+/g, ' ')
    .trim();
  if (!cleaned) return 'Traveller';
  return cleaned
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ')
    .slice(0, 100);
}

export function serializeUser(user: AuthUser) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    homeCountry: user.homeCountry,
    defaultCurrency: user.defaultCurrency,
  };
}

export async function loadUserById(
  databaseUrl: string,
  authToken: string,
  userId: string
): Promise<AuthUser | null> {
  const result = await execute(
    databaseUrl,
    authToken,
    `SELECT id, google_sub, email, name, home_country, default_currency
     FROM users WHERE id = ? LIMIT 1`,
    [userId]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    googleSub: String(row.google_sub),
    email: row.email == null ? null : String(row.email),
    name: row.name == null ? null : String(row.name),
    homeCountry: row.home_country == null ? null : String(row.home_country),
    defaultCurrency: row.default_currency == null ? null : String(row.default_currency),
  };
}

/** Seed home country / currency only when still unset. Never overwrite user edits. */
export async function seedProfileIfEmpty(
  databaseUrl: string,
  authToken: string,
  user: AuthUser,
  hints: { cfCountry?: string | null; localeCountry?: string | null; localeCurrency?: string | null }
): Promise<AuthUser> {
  const homeCountry =
    user.homeCountry ??
    normalizeCountryCode(hints.cfCountry) ??
    normalizeCountryCode(hints.localeCountry);
  const defaultCurrency =
    normalizeCurrencyCode(user.defaultCurrency) ??
    currencyForCountry(homeCountry) ??
    normalizeCurrencyCode(hints.localeCurrency);

  if (
    homeCountry === user.homeCountry &&
    defaultCurrency === user.defaultCurrency
  ) {
    return user;
  }

  const now = new Date().toISOString();
  await execute(
    databaseUrl,
    authToken,
    `UPDATE users
     SET home_country = COALESCE(home_country, ?),
         default_currency = COALESCE(default_currency, ?),
         updated_at = ?
     WHERE id = ?`,
    [homeCountry, defaultCurrency, now, user.id]
  );

  return {
    ...user,
    homeCountry: user.homeCountry ?? homeCountry,
    defaultCurrency: user.defaultCurrency ?? defaultCurrency,
  };
}

export async function updateUserProfile(
  databaseUrl: string,
  authToken: string,
  userId: string,
  input: {
    name?: string;
    homeCountry?: string | null;
    defaultCurrency?: string | null;
  }
): Promise<AuthUser> {
  const existing = await loadUserById(databaseUrl, authToken, userId);
  if (!existing) throw new AuthError(404, 'User not found');

  let name = existing.name;
  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    if (trimmed.length < 1 || trimmed.length > 100) {
      throw new AuthError(400, 'Enter a name between 1 and 100 characters');
    }
    name = trimmed;
  }

  let homeCountry = existing.homeCountry;
  if (input.homeCountry !== undefined) {
    if (input.homeCountry === null || input.homeCountry === '') {
      homeCountry = null;
    } else {
      homeCountry = normalizeCountryCode(input.homeCountry);
      if (!homeCountry) throw new AuthError(400, 'Enter a valid country code');
    }
  }

  let defaultCurrency = existing.defaultCurrency;
  if (input.defaultCurrency !== undefined) {
    if (input.defaultCurrency === null || input.defaultCurrency === '') {
      defaultCurrency = null;
    } else {
      defaultCurrency = normalizeCurrencyCode(input.defaultCurrency);
      if (!defaultCurrency) throw new AuthError(400, 'Unsupported currency');
    }
  }

  if (homeCountry && !defaultCurrency) {
    defaultCurrency = currencyForCountry(homeCountry);
  }

  const now = new Date().toISOString();
  await execute(
    databaseUrl,
    authToken,
    `UPDATE users
     SET name = ?, home_country = ?, default_currency = ?, updated_at = ?
     WHERE id = ?`,
    [name, homeCountry, defaultCurrency, now, userId]
  );

  return {
    ...existing,
    name,
    homeCountry,
    defaultCurrency,
  };
}

export async function deleteUserAccount(
  databaseUrl: string,
  authToken: string,
  envBucket: R2Bucket | null,
  userId: string
): Promise<void> {
  const tripReceipts = await execute(
    databaseUrl,
    authToken,
    `SELECT receipt_key FROM expenses WHERE user_id = ? AND receipt_key IS NOT NULL`,
    [userId]
  );
  const taxReceipts = await execute(
    databaseUrl,
    authToken,
    `SELECT receipt_key FROM tax_work_expenses WHERE user_id = ? AND receipt_key IS NOT NULL`,
    [userId]
  );
  const keys = [
    ...tripReceipts.rows.map((row) => String(row.receipt_key)),
    ...taxReceipts.rows.map((row) => String(row.receipt_key)),
  ];

  if (envBucket) {
    for (const key of keys) {
      await envBucket.delete(key).catch(() => undefined);
    }
  }

  await execute(databaseUrl, authToken, `DELETE FROM expenses WHERE user_id = ?`, [userId]);
  await execute(databaseUrl, authToken, `DELETE FROM trips WHERE user_id = ?`, [userId]);
  await execute(
    databaseUrl,
    authToken,
    `DELETE FROM tax_work_expenses WHERE user_id = ?`,
    [userId]
  );
  await execute(
    databaseUrl,
    authToken,
    `DELETE FROM tax_work_year_preferences WHERE user_id = ?`,
    [userId]
  );
  await execute(databaseUrl, authToken, `DELETE FROM app_sessions WHERE user_id = ?`, [userId]);
  await execute(
    databaseUrl,
    authToken,
    `DELETE FROM email_credentials WHERE user_id = ?`,
    [userId]
  );
  await execute(databaseUrl, authToken, `DELETE FROM users WHERE id = ?`, [userId]);
}
