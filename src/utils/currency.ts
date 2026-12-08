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

export function formatCurrency(amount: number, currency: string): string {
  const code = normalizeCurrency(currency);
  return `${code} ${amount.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
