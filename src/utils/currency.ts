import { getLocales } from 'expo-localization';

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

export const REGION_CURRENCY: Record<string, CurrencyCode> = {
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

/** Last-resort when nothing else is known — not AUD. */
const NEUTRAL_FALLBACK: CurrencyCode = 'USD';

export function currencyForRegion(region?: string | null): CurrencyCode | null {
  if (!region) return null;
  return REGION_CURRENCY[region.trim().toUpperCase()] ?? null;
}

export function normalizeCurrency(
  value?: string | null,
  fallback?: string | null
): CurrencyCode {
  const code = value?.toUpperCase();
  if (code && SUPPORTED_CURRENCIES.includes(code as CurrencyCode)) {
    return code as CurrencyCode;
  }
  const fallbackCode = fallback?.toUpperCase();
  if (fallbackCode && SUPPORTED_CURRENCIES.includes(fallbackCode as CurrencyCode)) {
    return fallbackCode as CurrencyCode;
  }
  return deviceCurrency();
}

export function deviceCurrency(): CurrencyCode {
  const locale = getLocales()[0];
  if (locale?.currencyCode) {
    const code = locale.currencyCode.toUpperCase();
    if (SUPPORTED_CURRENCIES.includes(code as CurrencyCode)) {
      return code as CurrencyCode;
    }
  }
  const fromRegion = currencyForRegion(locale?.regionCode);
  if (fromRegion) return fromRegion;
  return NEUTRAL_FALLBACK;
}

export function deviceRegionCode(): string | null {
  const region = getLocales()[0]?.regionCode?.trim().toUpperCase();
  return region && /^[A-Z]{2}$/.test(region) ? region : null;
}

const CURRENCY_SYMBOLS: Record<CurrencyCode, string> = {
  AUD: 'A$',
  USD: '$',
  EUR: '€',
  GBP: '£',
  INR: '₹',
  NZD: 'NZ$',
  CAD: 'C$',
  SGD: 'S$',
  JPY: '¥',
  CNY: '¥',
  HKD: 'HK$',
  AED: 'د.إ',
  CHF: 'CHF',
  ZAR: 'R',
  MYR: 'RM',
  THB: '฿',
  IDR: 'Rp',
  PHP: '₱',
  KRW: '₩',
  SAR: '﷼',
};

export function currencySymbol(currency: string): string {
  return CURRENCY_SYMBOLS[normalizeCurrency(currency)];
}

/** e.g. "INR ₹82,210.28" — code + symbol for rows and totals. */
export function formatCurrency(amount: number, currency: string): string {
  const code = normalizeCurrency(currency);
  const symbol = CURRENCY_SYMBOLS[code];
  const number = amount.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${code} ${symbol}${number}`;
}

/** Resolve AI currency → Profile default → device. */
export function resolveExpenseCurrency(
  extracted: string | null | undefined,
  profileDefault?: string | null
): CurrencyCode {
  const fromAi = extracted?.toUpperCase();
  if (fromAi && SUPPORTED_CURRENCIES.includes(fromAi as CurrencyCode)) {
    return fromAi as CurrencyCode;
  }
  return normalizeCurrency(profileDefault, deviceCurrency());
}

/** One total line per currency — no FX conversion. */
export function totalsByCurrency(
  expenses: { amount: number; currency?: string | null }[],
  fallbackCurrency?: string | null
): [CurrencyCode, number][] {
  const grouped = new Map<CurrencyCode, number>();
  for (const expense of expenses) {
    const code = normalizeCurrency(expense.currency, fallbackCurrency);
    grouped.set(code, (grouped.get(code) ?? 0) + expense.amount);
  }
  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b));
}
