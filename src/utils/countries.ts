/** Common home countries first, then the rest of ISO 3166-1 alpha-2 with English names. */
const PRIORITY = ['IN', 'AU', 'US', 'GB', 'NZ', 'SG', 'AE', 'CA', 'DE', 'FR', 'JP'] as const;

const COUNTRY_NAMES: Record<string, string> = {
  AE: 'United Arab Emirates',
  AR: 'Argentina',
  AT: 'Austria',
  AU: 'Australia',
  BE: 'Belgium',
  BG: 'Bulgaria',
  BR: 'Brazil',
  CA: 'Canada',
  CH: 'Switzerland',
  CL: 'Chile',
  CN: 'China',
  CY: 'Cyprus',
  CZ: 'Czechia',
  DE: 'Germany',
  DK: 'Denmark',
  EE: 'Estonia',
  EG: 'Egypt',
  ES: 'Spain',
  FI: 'Finland',
  FR: 'France',
  GB: 'United Kingdom',
  GR: 'Greece',
  HK: 'Hong Kong',
  HR: 'Croatia',
  HU: 'Hungary',
  ID: 'Indonesia',
  IE: 'Ireland',
  IL: 'Israel',
  IN: 'India',
  IT: 'Italy',
  JP: 'Japan',
  KE: 'Kenya',
  KR: 'South Korea',
  LK: 'Sri Lanka',
  LT: 'Lithuania',
  LU: 'Luxembourg',
  LV: 'Latvia',
  MT: 'Malta',
  MX: 'Mexico',
  MY: 'Malaysia',
  NG: 'Nigeria',
  NL: 'Netherlands',
  NO: 'Norway',
  NZ: 'New Zealand',
  PH: 'Philippines',
  PK: 'Pakistan',
  PL: 'Poland',
  PT: 'Portugal',
  QA: 'Qatar',
  RO: 'Romania',
  SA: 'Saudi Arabia',
  SE: 'Sweden',
  SG: 'Singapore',
  SI: 'Slovenia',
  SK: 'Slovakia',
  TH: 'Thailand',
  TR: 'Turkey',
  US: 'United States',
  VN: 'Vietnam',
  ZA: 'South Africa',
};

export type CountryOption = { code: string; name: string };

export function countryOptions(): CountryOption[] {
  const priority = PRIORITY.filter((code) => COUNTRY_NAMES[code]).map((code) => ({
    code,
    name: COUNTRY_NAMES[code],
  }));
  const rest = Object.entries(COUNTRY_NAMES)
    .filter(([code]) => !PRIORITY.includes(code as (typeof PRIORITY)[number]))
    .map(([code, name]) => ({ code, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...priority, ...rest];
}

export function countryLabel(code?: string | null): string {
  if (!code) return 'Not set';
  return COUNTRY_NAMES[code.toUpperCase()] ?? code.toUpperCase();
}
