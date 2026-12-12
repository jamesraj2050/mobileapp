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

export function supportedCurrency(value?: string | null): CurrencyCode | null {
  const code = value?.trim().toUpperCase();
  if (code && SUPPORTED_CURRENCIES.includes(code as CurrencyCode)) {
    return code as CurrencyCode;
  }
  return null;
}

export function currencyForRegion(region?: string | null): CurrencyCode | null {
  if (!region) return null;
  return REGION_CURRENCY[region.trim().toUpperCase()] ?? null;
}

/**
 * Currency the device actually reported. Web has no currencyCode, so this
 * uses the language-tag region when that region maps to a supported currency.
 * Missing region stays null — never invent USD.
 */
export function detectedDeviceCurrency(): CurrencyCode | null {
  const locale = getLocales()[0];
  const fromCode = supportedCurrency(locale?.currencyCode);
  if (fromCode) return fromCode;
  return currencyForRegion(locale?.regionCode);
}

/** @deprecated Prefer detectedDeviceCurrency — null when the device currency is unknown. */
export function deviceCurrency(): CurrencyCode | null {
  return detectedDeviceCurrency();
}

export function deviceRegionCode(): string | null {
  const region = getLocales()[0]?.regionCode?.trim().toUpperCase();
  return region && /^[A-Z]{2}$/.test(region) ? region : null;
}

/** Locale hints for login. Empty strings mean "unknown", not USD. */
export function localeLoginHints(): { localeCountry: string; localeCurrency: string } {
  return {
    localeCountry: deviceRegionCode() ?? '',
    localeCurrency: detectedDeviceCurrency() ?? '',
  };
}

/** Profile default, else a detected device currency. Null when both are unknown. */
export function preferredCurrency(profileDefault?: string | null): CurrencyCode | null {
  return supportedCurrency(profileDefault) ?? detectedDeviceCurrency();
}

export function normalizeCurrency(
  value?: string | null,
  fallback?: string | null
): CurrencyCode | null {
  return supportedCurrency(value) ?? supportedCurrency(fallback) ?? detectedDeviceCurrency();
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
  const code = supportedCurrency(currency);
  return code ? CURRENCY_SYMBOLS[code] : '';
}

/** e.g. "INR ₹82,210.28". Unknown codes are shown as the amount only. */
export function formatCurrency(amount: number, currency: string): string {
  const number = amount.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const code = supportedCurrency(currency);
  if (!code) return number;
  return `${code} ${CURRENCY_SYMBOLS[code]}${number}`;
}

/** Zero total for an empty trip. Never substitutes USD. */
export function formatEmptyTotal(profileDefault?: string | null): string {
  const code = preferredCurrency(profileDefault);
  return code ? formatCurrency(0, code) : formatCurrency(0, '');
}

/** Resolve AI currency → Profile default → detected device currency. */
export function resolveExpenseCurrency(
  extracted: string | null | undefined,
  profileDefault?: string | null
): CurrencyCode | null {
  return supportedCurrency(extracted) ?? preferredCurrency(profileDefault);
}

/** One total line per currency — no FX conversion. */
export function totalsByCurrency(
  expenses: { amount: number; currency?: string | null }[],
  fallbackCurrency?: string | null
): [string, number][] {
  const grouped = new Map<string, number>();
  for (const expense of expenses) {
    const code = normalizeCurrency(expense.currency, fallbackCurrency) ?? '';
    grouped.set(code, (grouped.get(code) ?? 0) + expense.amount);
  }
  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b));
}
