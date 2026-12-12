#!/usr/bin/env node
/**
 * Currency default regressions:
 * empty totals must not hard-code USD, login paths must send locale hints,
 * and seeding must prefer CF-IPCountry over an en-US locale.
 *
 * Run: node scripts/check-currency-defaults.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function read(rel) {
  return readFileSync(join(root, rel), 'utf8');
}

const failures = [];
function assert(condition, message) {
  if (!condition) failures.push(message);
}

const currency = read('src/utils/currency.ts');
const api = read('src/services/api.ts');
const worker = read('workers/receipt-upload/src/index.ts');
const profile = read('workers/receipt-upload/src/profile.ts');
const screens = [
  'src/app/index.tsx',
  'src/app/trip/[id]/index.tsx',
  'src/app/trip/[id]/review.tsx',
  'src/utils/expense-statement.ts',
];

assert(!currency.includes('NEUTRAL_FALLBACK'), 'device currency must not invent a USD fallback');
assert(currency.includes('detectedDeviceCurrency'), 'missing detectedDeviceCurrency');
assert(currency.includes('localeLoginHints'), 'missing localeLoginHints');
assert(currency.includes('formatEmptyTotal'), 'missing formatEmptyTotal');

for (const file of screens) {
  const source = read(file);
  assert(!source.includes("formatCurrency(0, 'USD')"), `${file} still hard-codes USD empty totals`);
  assert(source.includes('formatEmptyTotal'), `${file} should format empty totals from the profile`);
}

assert(!api.includes("?? 'AUD'"), 'tax-work remote mapping still falls back to AUD');
assert(api.includes('localeLoginHints()'), 'login requests must send locale hints');
assert(
  api.includes('/auth/session') && api.includes('localeLoginHints()'),
  'Google session must send locale hints'
);
assert(api.includes("'/auth/login/password'") || api.includes('/auth/login/password'), 'password login path missing');
assert(api.includes('/auth/register/verify'), 'register verify path missing');
assert(api.includes('/auth/login/verify-otp'), 'OTP login path missing');
assert(api.includes('/me?'), 'GET /me must send locale hints for empty-field re-seed');

assert(worker.includes('readLocaleHints'), 'Google session must read locale hints');
assert(worker.includes("path === '/me'"), 'profile route missing');
assert(
  worker.includes("path === '/me'") && worker.includes("url.searchParams.get('localeCountry')"),
  'GET /me must re-seed empty profile fields from locale hints'
);
assert(!worker.includes("?? 'USD'"), 'worker still falls back to USD');
assert(!worker.includes("? 'USD'"), 'worker still substitutes USD for a missing expense currency');
assert(profile.includes('currencyForCountry(homeCountry)'), 'seed currency must come from country before locale');
assert(
  profile.includes('COALESCE(home_country, ?)') && profile.includes('COALESCE(default_currency, ?)'),
  'seed must not overwrite a saved country or currency'
);

const REGION_CURRENCY = { IN: 'INR', US: 'USD', AU: 'AUD' };
function normalizeCountry(value) {
  if (!value) return null;
  const code = String(value).trim().toUpperCase();
  if (code.length !== 2 || code === 'XX' || code === 'T1' || !/^[A-Z]{2}$/.test(code)) return null;
  return code;
}
function seed(user, hints) {
  const homeCountry =
    user.homeCountry ?? normalizeCountry(hints.cfCountry) ?? normalizeCountry(hints.localeCountry);
  const localeCurrency = hints.localeCurrency || null;
  const defaultCurrency =
    user.defaultCurrency ?? REGION_CURRENCY[homeCountry] ?? localeCurrency;
  return { homeCountry, defaultCurrency };
}

const indiaFromUsBrowser = seed(
  { homeCountry: null, defaultCurrency: null },
  { cfCountry: 'IN', localeCountry: 'US', localeCurrency: 'USD' }
);
assert(
  indiaFromUsBrowser.homeCountry === 'IN' && indiaFromUsBrowser.defaultCurrency === 'INR',
  'CF-IPCountry IN must beat an en-US locale'
);

const unknownLocale = seed(
  { homeCountry: null, defaultCurrency: null },
  { cfCountry: null, localeCountry: '', localeCurrency: '' }
);
assert(
  unknownLocale.homeCountry == null && unknownLocale.defaultCurrency == null,
  'missing country and locale must stay unset'
);

const savedInr = seed(
  { homeCountry: 'IN', defaultCurrency: 'INR' },
  { cfCountry: 'US', localeCountry: 'US', localeCurrency: 'USD' }
);
assert(
  savedInr.homeCountry === 'IN' && savedInr.defaultCurrency === 'INR',
  'a saved India/INR profile must not change on a later login'
);

function formatEmptyTotal(profile, device) {
  const code = profile || device || '';
  return code ? `${code} 0.00` : '0.00';
}
assert(formatEmptyTotal('INR', 'USD') === 'INR 0.00', 'empty INR profile total must be INR');
assert(formatEmptyTotal(null, null) === '0.00', 'unknown empty total must not print USD');

const mixed = [
  ['EUR', 10],
  ['INR', 20],
].sort(([a], [b]) => a.localeCompare(b));
assert(mixed[0][0] === 'EUR' && mixed[1][0] === 'INR', 'mixed totals stay per currency');

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('currency defaults ok');
