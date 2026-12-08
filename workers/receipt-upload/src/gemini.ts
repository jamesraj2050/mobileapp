/**
 * Gemini vision extraction for receipts / tickets.
 * Secret: GEMINI_API_KEY (wrangler secret put GEMINI_API_KEY)
 * Optional: GEMINI_MODEL (default gemini-3.5-flash-lite)
 *
 * Speed rules:
 * - One primary flash-lite/flash call with JSON mime type
 * - Hard per-attempt timeout (~10s)
 * - At most one fast fallback model
 * - Images always inline (no Files API round trip)
 * - PDFs try inline first; Files API only if inline fails once
 */

export type ReceiptExpenseType =
  | 'flight'
  | 'car'
  | 'taxi'
  | 'bus'
  | 'train'
  | 'meal'
  | 'accommodation'
  | 'parking'
  | 'other';

export type ReceiptExtraction = {
  type: ReceiptExpenseType | null;
  amount: number | null;
  /** ISO 4217 when clearly printed on the receipt; null if unknown/ambiguous. */
  currency: string | null;
  date: string | null;
  from: string | null;
  to: string | null;
  merchant: string | null;
  /** True when multi-leg itinerary was collapsed to first origin → final destination. */
  combinedRoute?: boolean;
};

export type ExtractDiagCode =
  | 'OK'
  | 'AI_TIMEOUT'
  | 'AI_HTTP'
  | 'AI_BLOCKED'
  | 'AI_EMPTY'
  | 'AI_PARSE'
  | 'AI_UPLOAD'
  | 'AI_NO_MODEL';

export type ExtractResult = {
  extraction: ReceiptExtraction;
  diag: ExtractDiagCode;
  model: string;
  ms: number;
  attempts: number;
};

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
/** Single fast fallback only — never a long sequential chain. */
const FAST_FALLBACK_MODEL = 'gemini-flash-lite-latest';
const ATTEMPT_TIMEOUT_MS = 10_000;

const EXTRACT_PROMPT = `Extract expense fields from this receipt, ticket, boarding pass, e-ticket, invoice, bus/train ticket, taxi receipt, or hotel folio.

Return ONLY valid JSON (one object — never an array):
{"type":"flight"|"car"|"taxi"|"bus"|"train"|"meal"|"accommodation"|"parking"|"other"|null,"amount":number|null,"currency":"ISO-4217"|null,"date":"YYYY-MM-DD"|null,"from":string|null,"to":string|null,"merchant":string|null,"legs":[{"from":string,"to":string,"amount":number|null}]|null}

Fill type, date, amount, currency whenever visible. Prefer a best-guess type over null.
flight=airline/boarding/PNR; train=IRCTC/railway; bus=coach/RedBus; taxi=Uber/Ola/cab; car=rental; meal=restaurant; accommodation=hotel; parking=garage.
Travel: set from/to (city or IATA). Multi-leg one fare → first origin, final destination, that total.
date=YYYY-MM-DD. amount=number only (no currency symbols in amount).
currency=ISO 4217 uppercase (INR, AUD, USD, EUR, …). Map ₹/Rs/INR→INR; €→EUR; £→GBP; A$/AU$→AUD; US$/USD→USD; C$→CAD; NZ$→NZD; S$→SGD. Bare "$" alone is ambiguous → currency null unless text clearly says Australian or US dollars. Airport or merchant country is only a weak hint after an explicit code/symbol; never override a clear opposite symbol. If amount is missing, set currency null.`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    type: {
      type: 'STRING',
      nullable: true,
      enum: [
        'flight',
        'car',
        'taxi',
        'bus',
        'train',
        'meal',
        'accommodation',
        'parking',
        'other',
      ],
    },
    amount: { type: 'NUMBER', nullable: true },
    currency: { type: 'STRING', nullable: true },
    date: { type: 'STRING', nullable: true },
    from: { type: 'STRING', nullable: true },
    to: { type: 'STRING', nullable: true },
    merchant: { type: 'STRING', nullable: true },
    legs: {
      type: 'ARRAY',
      nullable: true,
      items: {
        type: 'OBJECT',
        properties: {
          from: { type: 'STRING', nullable: true },
          to: { type: 'STRING', nullable: true },
          amount: { type: 'NUMBER', nullable: true },
        },
      },
    },
  },
  required: ['type', 'amount', 'currency', 'date', 'from', 'to', 'merchant'],
};

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Detect real file type from magic bytes — DocumentPicker often sends octet-stream. */
export function sniffReceiptMime(bytes: ArrayBuffer, declared?: string): string {
  const u8 = new Uint8Array(bytes);
  const declaredMime = (declared || '').split(';')[0].trim().toLowerCase();

  if (u8.length >= 4 && u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46) {
    return 'application/pdf';
  }
  if (u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    u8.length >= 8 &&
    u8[0] === 0x89 &&
    u8[1] === 0x50 &&
    u8[2] === 0x4e &&
    u8[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    u8.length >= 12 &&
    u8[0] === 0x52 &&
    u8[1] === 0x49 &&
    u8[2] === 0x46 &&
    u8[3] === 0x46 &&
    u8[8] === 0x57 &&
    u8[9] === 0x45 &&
    u8[10] === 0x42 &&
    u8[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (u8.length >= 12 && u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) {
    const brand = String.fromCharCode(u8[8]!, u8[9]!, u8[10]!, u8[11]!).toLowerCase();
    if (brand.includes('heic') || brand.includes('heif') || brand === 'mif1' || brand === 'msf1') {
      return 'image/heic';
    }
  }

  if (declaredMime === 'image/jpg') return 'image/jpeg';
  if (declaredMime === 'image/heif') return 'image/heic';
  if (declaredMime.startsWith('image/') || declaredMime === 'application/pdf') {
    return declaredMime;
  }
  return 'image/jpeg';
}

const MONTHS: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

function normalizeDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(trimmed);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const slash = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/.exec(trimmed);
  if (slash) {
    const d = slash[1]!.padStart(2, '0');
    const m = slash[2]!.padStart(2, '0');
    const y = slash[3]!;
    return `${y}-${m}-${d}`;
  }
  const dmyMon = /^(\d{1,2})[\s\-/.]+([A-Za-z]{3,9})[\s\-/.]+(\d{4})$/.exec(trimmed);
  if (dmyMon) {
    const month = MONTHS[dmyMon[2]!.toLowerCase()];
    if (month) return `${dmyMon[3]}-${month}-${dmyMon[1]!.padStart(2, '0')}`;
  }
  const monDmy = /^([A-Za-z]{3,9})[\s\-/.]+(\d{1,2}),?[\s\-/.]+(\d{4})$/.exec(trimmed);
  if (monDmy) {
    const month = MONTHS[monDmy[1]!.toLowerCase()];
    if (month) return `${monDmy[3]}-${month}-${monDmy[2]!.padStart(2, '0')}`;
  }
  return null;
}

function normalizeAmount(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw === 'string') {
    const n = Number(raw.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100) / 100;
  }
  return null;
}

function normalizePlace(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  if (/^[A-Za-z]{3}$/.test(trimmed)) return trimmed.toUpperCase();
  return trimmed
    .split(' ')
    .map((w) => {
      if (!w) return w;
      if (/^[A-Za-z]{3}$/.test(w)) return w.toUpperCase();
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    })
    .join(' ');
}

function normalizeType(raw: unknown): ReceiptExpenseType | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  const aliases: Record<string, ReceiptExpenseType> = {
    flight: 'flight',
    airline: 'flight',
    airfare: 'flight',
    airtravel: 'flight',
    plane: 'flight',
    boardingpass: 'flight',
    eticket: 'flight',
    car: 'car',
    rentalcar: 'car',
    hirecar: 'car',
    carrental: 'car',
    taxi: 'taxi',
    cab: 'taxi',
    uber: 'taxi',
    ola: 'taxi',
    lyft: 'taxi',
    didi: 'taxi',
    rideshare: 'taxi',
    auto: 'taxi',
    autorickshaw: 'taxi',
    bus: 'bus',
    coach: 'bus',
    redbus: 'bus',
    train: 'train',
    rail: 'train',
    railway: 'train',
    irctc: 'train',
    vandebharat: 'train',
    meal: 'meal',
    food: 'meal',
    restaurant: 'meal',
    lunch: 'meal',
    dinner: 'meal',
    breakfast: 'meal',
    cafe: 'meal',
    coffee: 'meal',
    accommodation: 'accommodation',
    hotel: 'accommodation',
    lodging: 'accommodation',
    motel: 'accommodation',
    airbnb: 'accommodation',
    stay: 'accommodation',
    parking: 'parking',
    garage: 'parking',
    other: 'other',
  };
  return aliases[key] ?? null;
}

function inferTypeFromClues(input: {
  type: ReceiptExpenseType | null;
  from: string | null;
  to: string | null;
  merchant: string | null;
}): ReceiptExpenseType | null {
  if (input.type) return input.type;
  const hay = `${input.merchant ?? ''} ${input.from ?? ''} ${input.to ?? ''}`.toLowerCase();
  if (/uber|ola|lyft|taxi|cab|auto[\s-]?rickshaw|rapido/.test(hay)) return 'taxi';
  if (/irctc|railway|rail\b|train|vande\s*bharat/.test(hay)) return 'train';
  if (/redbus|bus\b|coach/.test(hay)) return 'bus';
  if (/hotel|marriott|hilton|hyatt|airbnb|resort|inn\b/.test(hay)) return 'accommodation';
  if (/parking|garage/.test(hay)) return 'parking';
  if (/restaurant|cafe|coffee|starbucks|mcdonald|pizza|dining|meal/.test(hay)) return 'meal';
  if (/hertz|avis|enterprise|zoomcar|rental/.test(hay)) return 'car';
  if (/airline|airways|boarding|flight|singapore\s*air|indigo|qatar|emirates/.test(hay)) {
    return 'flight';
  }
  if (input.from && input.to) return 'flight';
  return null;
}

type ParsedLeg = {
  from: string | null;
  to: string | null;
  amount: number | null;
};

function parseLegs(raw: unknown): ParsedLeg[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((leg) => {
      if (!leg || typeof leg !== 'object') return null;
      const row = leg as Record<string, unknown>;
      const from = normalizePlace(row.from);
      const to = normalizePlace(row.to);
      if (!from && !to) return null;
      return { from, to, amount: normalizeAmount(row.amount) };
    })
    .filter((leg): leg is ParsedLeg => leg != null);
}

function resolveRoute(parsed: Record<string, unknown>): {
  from: string | null;
  to: string | null;
  amount: number | null;
  combinedRoute: boolean;
} {
  const topFrom = normalizePlace(parsed.from);
  const topTo = normalizePlace(parsed.to);
  const topAmount = normalizeAmount(parsed.amount);
  const legs = parseLegs(parsed.legs);

  if (legs.length >= 2) {
    const firstFrom = legs[0]!.from;
    const finalTo = legs[legs.length - 1]!.to;
    const pricedLegs = legs.filter((leg) => leg.amount != null);
    const separateFarePerLeg = pricedLegs.length === legs.length;

    if (!separateFarePerLeg) {
      return {
        from: firstFrom ?? topFrom,
        to: finalTo ?? topTo,
        amount: topAmount ?? pricedLegs[0]?.amount ?? null,
        combinedRoute: true,
      };
    }

    return {
      from: topFrom ?? firstFrom,
      to: topTo ?? legs[0]!.to,
      amount: topAmount ?? legs[0]!.amount,
      combinedRoute: false,
    };
  }

  return {
    from: topFrom,
    to: topTo,
    amount: topAmount,
    combinedRoute: false,
  };
}

/** Map model currency / symbol text to ISO 4217, or null when ambiguous. */
function normalizeCurrencyCode(raw: unknown, amount: number | null): string | null {
  if (amount == null) return null;
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;

  const upper = value.toUpperCase().replace(/\s+/g, '');
  const symbolMap: Record<string, string> = {
    '₹': 'INR',
    RS: 'INR',
    'RS.': 'INR',
    INR: 'INR',
    '€': 'EUR',
    EUR: 'EUR',
    '£': 'GBP',
    GBP: 'GBP',
    'A$': 'AUD',
    'AU$': 'AUD',
    AUD: 'AUD',
    'US$': 'USD',
    USD: 'USD',
    'C$': 'CAD',
    CAD: 'CAD',
    'NZ$': 'NZD',
    NZD: 'NZD',
    'S$': 'SGD',
    SGD: 'SGD',
    '¥': 'JPY',
    JPY: 'JPY',
    CNY: 'CNY',
    RMB: 'CNY',
    HKD: 'HKD',
    'HK$': 'HKD',
    AED: 'AED',
    CHF: 'CHF',
    ZAR: 'ZAR',
    MYR: 'MYR',
    RM: 'MYR',
    THB: 'THB',
    '฿': 'THB',
    IDR: 'IDR',
    RP: 'IDR',
    PHP: 'PHP',
    '₱': 'PHP',
    KRW: 'KRW',
    '₩': 'KRW',
    SAR: 'SAR',
  };
  if (symbolMap[upper] || symbolMap[value]) {
    return symbolMap[upper] ?? symbolMap[value]!;
  }
  // Bare "$" or unknown token → do not guess.
  if (upper === '$' || upper === 'DOLLAR' || upper === 'DOLLARS') return null;
  if (/^[A-Z]{3}$/.test(upper)) return upper;
  return null;
}

function parseExtraction(text: string): ReceiptExtraction {
  const cleaned = text
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(cleaned) as Record<string, unknown>;
  let type = normalizeType(parsed.type);
  const route = resolveRoute(parsed);
  const merchant =
    typeof parsed.merchant === 'string' ? parsed.merchant.trim() || null : null;
  type = inferTypeFromClues({
    type,
    from: route.from,
    to: route.to,
    merchant,
  });

  const result: ReceiptExtraction = {
    type,
    amount: route.amount,
    currency: normalizeCurrencyCode(parsed.currency, route.amount),
    date: normalizeDate(parsed.date),
    from: route.from,
    to: route.to,
    merchant,
  };
  if (route.combinedRoute) result.combinedRoute = true;
  return result;
}

/** Test helper — parse model JSON the same way production does. */
export function parseExtractionForTests(text: string): ReceiptExtraction {
  return parseExtraction(text);
}

type GeminiPart =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } }
  | { file_data: { mime_type: string; file_uri: string } };

type GeminiResponse = {
  error?: { message?: string; code?: number };
  promptFeedback?: { blockReason?: string };
  candidates?: {
    finishReason?: string;
    content?: { parts?: { text?: string }[] };
  }[];
};

async function uploadFileToGemini(input: {
  apiKey: string;
  mimeType: string;
  bytes: ArrayBuffer;
}): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(input.apiKey)}`,
      {
        method: 'POST',
        headers: {
          'X-Goog-Upload-Protocol': 'raw',
          'X-Goog-Upload-Command': 'upload, finalize',
          'X-Goog-Upload-Header-Content-Length': String(input.bytes.byteLength),
          'X-Goog-Upload-Header-Content-Type': input.mimeType,
          'Content-Type': input.mimeType,
        },
        body: input.bytes,
        signal: controller.signal,
      }
    );

    const payload = (await response.json().catch(() => null)) as {
      file?: { uri?: string; name?: string };
      error?: { message?: string };
    } | null;

    if (!response.ok || !payload?.file?.uri) {
      throw new Error(payload?.error?.message || `Gemini file upload failed (${response.status})`);
    }
    return payload.file.uri;
  } finally {
    clearTimeout(timer);
  }
}

async function generateExtraction(input: {
  apiKey: string;
  model: string;
  parts: GeminiPart[];
}): Promise<
  | { ok: true; text: string; ms: number }
  | { ok: false; error: string; diag: ExtractDiagCode; retryModel: boolean; ms: number }
> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(input.model)}:generateContent?key=${encodeURIComponent(input.apiKey)}`;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: input.parts }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 384,
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
        },
      }),
    });

    const payload = (await response.json().catch(() => null)) as GeminiResponse | null;
    const ms = Date.now() - started;

    if (!response.ok) {
      const message = payload?.error?.message || `Gemini request failed (${response.status})`;
      const retryModel =
        response.status === 404 ||
        response.status === 429 ||
        /no longer available|not found|overloaded|quota/i.test(message);
      return { ok: false, error: message, diag: 'AI_HTTP', retryModel, ms };
    }

    if (payload?.promptFeedback?.blockReason) {
      return {
        ok: false,
        error: `Gemini blocked the receipt (${payload.promptFeedback.blockReason})`,
        diag: 'AI_BLOCKED',
        retryModel: false,
        ms,
      };
    }

    const candidate = payload?.candidates?.[0];
    const text = candidate?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (!text.trim()) {
      const reason = candidate?.finishReason || 'empty';
      return {
        ok: false,
        error: `Gemini returned no text (${reason})`,
        diag: 'AI_EMPTY',
        retryModel: reason !== 'SAFETY',
        ms,
      };
    }

    return { ok: true, text, ms };
  } catch (error) {
    const ms = Date.now() - started;
    const message = error instanceof Error ? error.message : String(error);
    if (/abort/i.test(message)) {
      return {
        ok: false,
        error: `Gemini timed out after ${ATTEMPT_TIMEOUT_MS}ms`,
        diag: 'AI_TIMEOUT',
        retryModel: true,
        ms,
      };
    }
    return { ok: false, error: message, diag: 'AI_HTTP', retryModel: true, ms };
  } finally {
    clearTimeout(timer);
  }
}

export class ExtractError extends Error {
  diag: ExtractDiagCode;
  model: string;
  ms: number;
  attempts: number;

  constructor(input: {
    message: string;
    diag: ExtractDiagCode;
    model: string;
    ms: number;
    attempts: number;
  }) {
    super(input.message);
    this.name = 'ExtractError';
    this.diag = input.diag;
    this.model = input.model;
    this.ms = input.ms;
    this.attempts = input.attempts;
  }
}

export async function extractReceiptWithGemini(input: {
  apiKey: string;
  model?: string;
  mimeType: string;
  bytes: ArrayBuffer;
}): Promise<ExtractResult> {
  const preferred = (input.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const models = [preferred];
  if (FAST_FALLBACK_MODEL !== preferred) models.push(FAST_FALLBACK_MODEL);

  const mimeType = sniffReceiptMime(input.bytes, input.mimeType);
  const isPdf = mimeType === 'application/pdf';
  const started = Date.now();
  let attempts = 0;
  let lastError = 'Gemini request failed';
  let lastDiag: ExtractDiagCode = 'AI_NO_MODEL';
  let lastModel = preferred;

  const inlineParts = (): GeminiPart[] => [
    { inline_data: { mime_type: mimeType, data: arrayBufferToBase64(input.bytes) } },
    { text: EXTRACT_PROMPT },
  ];

  for (const model of models) {
    attempts += 1;
    lastModel = model;
    const result = await generateExtraction({
      apiKey: input.apiKey,
      model,
      parts: inlineParts(),
    });

    console.log('extract_attempt', {
      model,
      ok: result.ok,
      ms: result.ms,
      bytes: input.bytes.byteLength,
      mimeType,
      diag: result.ok ? 'OK' : result.diag,
    });

    if (!result.ok) {
      lastError = result.error;
      lastDiag = result.diag;
      if (!result.retryModel) break;
      continue;
    }

    try {
      const extraction = parseExtraction(result.text);
      return {
        extraction,
        diag: 'OK',
        model,
        ms: Date.now() - started,
        attempts,
      };
    } catch {
      lastError = 'Gemini returned unparseable extraction';
      lastDiag = 'AI_PARSE';
    }
  }

  // PDFs only: one Files API attempt if inline failed (images never use Files API).
  if (isPdf) {
    attempts += 1;
    try {
      const fileUri = await uploadFileToGemini({
        apiKey: input.apiKey,
        mimeType,
        bytes: input.bytes,
      });
      const result = await generateExtraction({
        apiKey: input.apiKey,
        model: preferred,
        parts: [
          { file_data: { mime_type: mimeType, file_uri: fileUri } },
          { text: EXTRACT_PROMPT },
        ],
      });
      console.log('extract_pdf_file_api', {
        ok: result.ok,
        ms: result.ms,
        diag: result.ok ? 'OK' : result.diag,
      });
      if (result.ok) {
        return {
          extraction: parseExtraction(result.text),
          diag: 'OK',
          model: preferred,
          ms: Date.now() - started,
          attempts,
        };
      }
      lastError = result.error;
      lastDiag = result.diag;
    } catch (error) {
      lastError = error instanceof Error ? error.message : lastError;
      lastDiag = 'AI_UPLOAD';
    }
  }

  throw new ExtractError({
    message: lastError,
    diag: lastDiag,
    model: lastModel,
    ms: Date.now() - started,
    attempts,
  });
}
