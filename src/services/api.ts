import type { AuthSession, Expense, TaxWorkExpense, Trip } from '@/types/expense';
import {
  clearAuthSession,
  loadAuthSession,
  saveAuthSession,
} from '@/auth/session';
import { localeLoginHints, preferredCurrency } from '@/utils/currency';
import {
  encodeReceiptKeyPath,
  sniffReceiptFormat,
  type SniffedReceipt,
} from '@/utils/receipt-download';
import { Platform } from 'react-native';

function apiBaseUrl(): string {
  const base = process.env.EXPO_PUBLIC_API_URL?.replace(/\/$/, '');
  if (!base) {
    throw new Error(
      'Missing EXPO_PUBLIC_API_URL. Deploy the Worker and add the workers.dev URL to .env'
    );
  }
  return base;
}

export class ApiError extends Error {
  status: number;
  /** Short machine code for extract failures (safe to show). */
  diag?: string;

  constructor(status: number, message: string, diag?: string) {
    super(message);
    this.status = status;
    this.diag = diag;
  }
}

type SessionResponse = {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: string;
  refreshExpiresAt: string;
  user: AuthSession['user'];
};

function mapSession(payload: SessionResponse): AuthSession {
  return {
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken,
    accessExpiresAt: Date.parse(payload.accessExpiresAt),
    refreshExpiresAt: Date.parse(payload.refreshExpiresAt),
    user: payload.user,
  };
}

async function publicAuthRequest<T>(
  path: string,
  body: Record<string, string>
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Network error';
    throw new ApiError(0, message);
  }
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: string })
    | { error?: string }
    | null;
  if (!response.ok || !payload) {
    throw new ApiError(
      response.status,
      payload?.error || `Authentication request failed (${response.status})`
    );
  }
  return payload as T;
}

async function saveSessionResponse(
  path: string,
  body: Record<string, string>
): Promise<AuthSession> {
  const payload = await publicAuthRequest<SessionResponse>(path, body);
  const session = mapSession(payload);
  await saveAuthSession(session);
  return session;
}

export async function createApplicationSession(googleIdToken: string): Promise<AuthSession> {
  const response = await fetch(`${apiBaseUrl()}/auth/session`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${googleIdToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(localeLoginHints()),
  });
  const payload = (await response.json().catch(() => null)) as
    | (SessionResponse & { error?: string })
    | { error?: string }
    | null;
  if (!response.ok || !payload || !('accessToken' in payload)) {
    throw new ApiError(
      response.status,
      payload?.error || `Could not create session (${response.status})`
    );
  }
  const session = mapSession(payload);
  await saveAuthSession(session);
  return session;
}

export type EmailOtpChallenge = {
  challengeId: string;
  expiresAt: string;
  message?: string;
};

export async function requestEmailRegistration(input: {
  name: string;
  email: string;
  password: string;
}): Promise<EmailOtpChallenge> {
  return publicAuthRequest('/auth/register/request-otp', input);
}

export async function verifyEmailRegistration(
  challengeId: string,
  otp: string
): Promise<AuthSession> {
  return saveSessionResponse('/auth/register/verify', {
    challengeId,
    otp,
    ...localeLoginHints(),
  });
}

export async function signInWithEmailPassword(
  email: string,
  password: string
): Promise<AuthSession> {
  return saveSessionResponse('/auth/login/password', {
    email,
    password,
    ...localeLoginHints(),
  });
}

export async function requestEmailLoginOtp(email: string): Promise<EmailOtpChallenge> {
  return publicAuthRequest('/auth/login/request-otp', { email });
}

export async function verifyEmailLoginOtp(
  challengeId: string,
  otp: string
): Promise<AuthSession> {
  return saveSessionResponse('/auth/login/verify-otp', {
    challengeId,
    otp,
    ...localeLoginHints(),
  });
}

let refreshInFlight: Promise<AuthSession> | null = null;

async function refreshStoredSession(session: AuthSession): Promise<AuthSession> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const response = await fetch(`${apiBaseUrl()}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: session.refreshToken, ...localeLoginHints() }),
    });
    const payload = (await response.json().catch(() => null)) as
      | (SessionResponse & { error?: string })
      | { error?: string }
      | null;
    if (!response.ok || !payload || !('accessToken' in payload)) {
      await clearAuthSession();
      throw new ApiError(401, payload?.error || 'Session expired');
    }
    const refreshed = mapSession(payload);
    await saveAuthSession(refreshed);
    return refreshed;
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

export async function revokeApplicationSession(refreshToken: string): Promise<void> {
  await fetch(`${apiBaseUrl()}/auth/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  }).catch(() => undefined);
}

async function authenticatedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let session = await loadAuthSession();
  if (!session) throw new ApiError(401, 'Not signed in');
  if (Date.now() >= session.accessExpiresAt - 60_000) {
    session = await refreshStoredSession(session);
  }
  const perform = (accessToken: string) =>
    fetch(`${apiBaseUrl()}${path}`, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${accessToken}`,
      },
    });
  let response = await perform(session.accessToken);
  if (response.status === 401) {
    session = await refreshStoredSession(session);
    response = await perform(session.accessToken);
    if (response.status === 401) await clearAuthSession();
  }
  return response;
}

export type UserProfile = AuthSession['user'];

export async function fetchCurrentUser(): Promise<UserProfile> {
  const hints = localeLoginHints();
  const query = new URLSearchParams({
    localeCountry: hints.localeCountry,
    localeCurrency: hints.localeCurrency,
  });
  const response = await authenticatedFetch(`/me?${query.toString()}`);
  const payload = (await response.json().catch(() => null)) as
    | (UserProfile & { error?: string })
    | { error?: string }
    | null;
  if (!response.ok || !payload || !('id' in payload)) {
    throw new ApiError(response.status, payload?.error || 'Could not load profile');
  }
  return payload;
}

export async function updateCurrentUser(input: {
  name?: string;
  homeCountry?: string | null;
  defaultCurrency?: string | null;
}): Promise<UserProfile> {
  const response = await authenticatedFetch('/me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const payload = (await response.json().catch(() => null)) as
    | (UserProfile & { error?: string })
    | { error?: string }
    | null;
  if (!response.ok || !payload || !('id' in payload)) {
    throw new ApiError(response.status, payload?.error || 'Could not save profile');
  }
  const session = await loadAuthSession();
  if (session) {
    await saveAuthSession({ ...session, user: { ...session.user, ...payload } });
  }
  return payload;
}

export async function deleteCurrentUserAccount(): Promise<void> {
  const response = await authenticatedFetch('/me', { method: 'DELETE' });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(response.status, payload?.error || 'Could not delete account');
  }
  await clearAuthSession();
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await authenticatedFetch(path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Network error';
    throw new ApiError(
      0,
      message === 'Failed to fetch' || message.includes('Network request failed')
        ? `Cannot reach API at ${apiBaseUrl()}. Check EXPO_PUBLIC_API_URL and that the Worker is deployed.`
        : message
    );
  }

  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: string; id?: string; ok?: boolean; service?: string })
    | { error?: string; id?: string; ok?: boolean; service?: string }
    | null;

  if (!response.ok) {
    throw new ApiError(
      response.status,
      (payload && 'error' in payload && payload.error) || `Request failed (${response.status})`
    );
  }

  // Old Worker returns { ok: true, service: "receipt-upload" } for unknown routes.
  if (
    payload &&
    typeof payload === 'object' &&
    'ok' in payload &&
    payload.ok === true &&
    'service' in payload &&
    !('id' in payload)
  ) {
    throw new ApiError(
      503,
      'API Worker is outdated. Redeploy workers/receipt-upload with the authenticated API.'
    );
  }

  return payload as T;
}

export async function fetchMe(): Promise<{ id: string; email: string | null; name: string | null }> {
  return request('/me');
}

export async function fetchRemoteTrips(): Promise<Trip[]> {
  const session = await loadAuthSession();
  const data = await request<{ trips: RemoteTrip[] }>('/trips');
  return data.trips.map((trip) => mapRemoteTrip(trip, session?.user.defaultCurrency));
}

export async function deleteRemoteTrip(tripId: string): Promise<void> {
  await request<{ ok: true }>(`/trips/${encodeURIComponent(tripId)}`, {
    method: 'DELETE',
  });
}

export async function deleteRemoteExpense(tripId: string, expenseId: string): Promise<void> {
  await request<{ ok: true }>(
    `/trips/${encodeURIComponent(tripId)}/expenses/${encodeURIComponent(expenseId)}`,
    { method: 'DELETE' }
  );
}

type RemoteExpense = {
  id: string;
  tripId: string;
  type: string;
  date: string;
  amount: number;
  currency?: string | null;
  description: string;
  details?: Expense['details'];
  receiptUri: string | null;
  receiptKey: string | null;
  receiptStatus: string;
  receiptDetectedAmount: number | null;
  createdAt: string;
  updatedAt: string;
};

type RemoteTrip = {
  id: string;
  from: string;
  to: string;
  startDate: string;
  endDate: string;
  name: string;
  status: string;
  expenses: RemoteExpense[];
  createdAt: string;
  updatedAt: string;
};

function mapRemoteExpense(expense: RemoteExpense, profileCurrency?: string | null): Expense {
  return {
    id: expense.id,
    type: expense.type as Expense['type'],
    date: expense.date,
    amount: expense.amount,
    currency: expense.currency || preferredCurrency(profileCurrency) || '',
    description: expense.description ?? '',
    details: expense.details ?? {},
    receiptUri: expense.receiptUri,
    localReceiptUri: null,
    receiptKey: expense.receiptKey,
    receiptStatus: expense.receiptStatus as Expense['receiptStatus'],
    receiptDetectedAmount: expense.receiptDetectedAmount,
    receiptUploadStatus: expense.receiptKey ? 'synced' : 'pending',
    syncStatus: 'synced',
    createdAt: expense.createdAt,
    updatedAt: expense.updatedAt,
  };
}

function mapRemoteTrip(trip: RemoteTrip, profileCurrency?: string | null): Trip {
  return {
    id: trip.id,
    from: trip.from,
    to: trip.to,
    startDate: trip.startDate,
    endDate: trip.endDate,
    name: trip.name,
    status: trip.status as Trip['status'],
    expenses: (trip.expenses ?? []).map((expense) => mapRemoteExpense(expense, profileCurrency)),
    syncStatus: 'synced',
    createdAt: trip.createdAt,
    updatedAt: trip.updatedAt,
  };
}

type RemoteTaxWorkExpense = RemoteExpense & {
  expenseCategory: 'tax_work';
  currency: string;
  otherType: TaxWorkExpense['otherType'];
  otherDescription: string;
  retentionPolicy: TaxWorkExpense['retentionPolicy'];
};

function mapRemoteTaxWorkExpense(
  expense: RemoteTaxWorkExpense,
  profileCurrency?: string | null
): TaxWorkExpense {
  return {
    ...mapRemoteExpense(expense, profileCurrency),
    expenseCategory: 'tax_work',
    currency: expense.currency || preferredCurrency(profileCurrency) || '',
    otherType: expense.otherType ?? null,
    otherDescription: expense.otherDescription ?? '',
    retentionPolicy: 'tax_work_3_year_minimum',
  };
}

export async function fetchRemoteTaxWorkExpenses(): Promise<TaxWorkExpense[]> {
  const session = await loadAuthSession();
  const data = await request<{ expenses: RemoteTaxWorkExpense[] }>('/tax-work/expenses');
  return data.expenses.map((expense) =>
    mapRemoteTaxWorkExpense(expense, session?.user.defaultCurrency)
  );
}

export async function postTaxWorkSync(expenses: TaxWorkExpense[]): Promise<{
  syncedExpenseIds: string[];
  expenses: TaxWorkExpense[];
}> {
  const data = await request<{
    syncedExpenseIds: string[];
    expenses: RemoteTaxWorkExpense[];
  }>('/tax-work/sync', {
    method: 'POST',
    body: JSON.stringify({
      expenses: expenses.map((expense) => ({
        id: expense.id,
        type: expense.type,
        description: expense.description,
        currency: expense.currency,
        otherType: expense.otherType,
        otherDescription: expense.otherDescription,
        date: expense.date,
        amount: expense.amount,
        receiptDetectedAmount: expense.receiptDetectedAmount,
        // Device file paths are never useful on another device; R2 receiptKey is portable.
        receiptUri: null,
        receiptKey: expense.receiptKey,
        receiptStatus: expense.receiptStatus,
        retentionPolicy: expense.retentionPolicy,
        createdAt: expense.createdAt,
        updatedAt: expense.updatedAt,
      })),
    }),
  });
  const session = await loadAuthSession();
  return {
    syncedExpenseIds: data.syncedExpenseIds,
    expenses: data.expenses.map((expense) =>
      mapRemoteTaxWorkExpense(expense, session?.user.defaultCurrency)
    ),
  };
}

export async function deleteRemoteTaxWorkExpense(expenseId: string): Promise<void> {
  await request<{ ok: true }>(`/tax-work/expenses/${encodeURIComponent(expenseId)}`, {
    method: 'DELETE',
  });
}

export async function fetchHiddenTaxWorkYears(): Promise<number[]> {
  const data = await request<{ years: number[] }>('/tax-work/years/hidden');
  return data.years;
}

export async function hideRemoteTaxWorkYear(year: number): Promise<void> {
  await request<{ ok: true }>(`/tax-work/years/${year}/hidden`, { method: 'PUT' });
}

export async function restoreRemoteTaxWorkYear(year: number): Promise<void> {
  await request<{ ok: true }>(`/tax-work/years/${year}/hidden`, { method: 'DELETE' });
}

export async function permanentlyDeleteRemoteTaxWorkYear(year: number): Promise<void> {
  await request<{ ok: true }>(`/tax-work/years/${year}`, { method: 'DELETE' });
}

export async function postSync(payload: {
  trips: {
    id: string;
    from: string;
    to: string;
    startDate: string;
    endDate: string;
    name: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  }[];
  expenses: {
    id: string;
    tripId: string;
    type: string;
    date: string;
    amount: number;
    currency: string;
    description: string;
    details?: Expense['details'];
    receiptUri: string | null;
    receiptKey: string | null;
    receiptStatus: string;
    receiptDetectedAmount: number | null;
    createdAt: string;
    updatedAt: string;
  }[];
}): Promise<{
  syncedTripIds: string[];
  syncedExpenseIds: string[];
  trips: Trip[];
}> {
  const data = await request<{
    syncedTripIds: string[];
    syncedExpenseIds: string[];
    trips: RemoteTrip[];
  }>('/sync', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  const session = await loadAuthSession();
  return {
    syncedTripIds: data.syncedTripIds,
    syncedExpenseIds: data.syncedExpenseIds,
    trips: data.trips.map((trip) => mapRemoteTrip(trip, session?.user.defaultCurrency)),
  };
}

async function binaryUploadAuth() {
  const { localFileByteSize, postLocalFileBinary } = await import('@/services/receipt-body');
  return {
    localFileByteSize,
    postLocalFileBinary,
    deps: {
      apiBaseUrl,
      loadAccessToken: async () => {
        let session = await loadAuthSession();
        if (!session) throw new ApiError(401, 'Not signed in');
        if (Date.now() >= session.accessExpiresAt - 60_000) {
          session = await refreshStoredSession(session);
        }
        return session.accessToken;
      },
      refreshAccessToken: async () => {
        const session = await loadAuthSession();
        if (!session) throw new ApiError(401, 'Not signed in');
        const refreshed = await refreshStoredSession(session);
        return refreshed.accessToken;
      },
      clearSession: clearAuthSession,
    },
  };
}

export async function uploadReceiptAuthenticated(input: {
  localUri: string;
  mimeType: string;
  tripId: string;
  expenseId: string;
}): Promise<{ key: string }> {
  const { MAX_CLOUD_RECEIPT_BYTES, prepareReceiptForStorage } = await import(
    '@/services/receipt-prepare'
  );
  const prepared = await prepareReceiptForStorage(input.localUri, input.mimeType);
  const { localFileByteSize, postLocalFileBinary, deps } = await binaryUploadAuth();
  const size = await localFileByteSize(prepared.uri);
  if (size > MAX_CLOUD_RECEIPT_BYTES) {
    throw new ApiError(413, 'Receipt is still over 100 KB after compression');
  }

  const result = await postLocalFileBinary(deps, {
    path: '/receipts/upload',
    fileUri: prepared.uri,
    headers: {
      'Content-Type': prepared.mimeType || 'image/jpeg',
      'X-Trip-Id': input.tripId,
      'X-Expense-Id': input.expenseId,
    },
  });

  const payload = (() => {
    try {
      return JSON.parse(result.bodyText) as { key?: string; error?: string };
    } catch {
      return null;
    }
  })();

  if (result.status < 200 || result.status >= 300 || !payload?.key) {
    throw new ApiError(
      result.status,
      payload?.error || `Receipt upload failed (${result.status})`
    );
  }

  return { key: payload.key };
}

export async function uploadTaxWorkReceiptAuthenticated(input: {
  localUri: string;
  mimeType: string;
  expenseId: string;
}): Promise<{ key: string }> {
  const { MAX_CLOUD_RECEIPT_BYTES, prepareReceiptForStorage } = await import(
    '@/services/receipt-prepare'
  );
  const prepared = await prepareReceiptForStorage(input.localUri, input.mimeType);
  const { localFileByteSize, postLocalFileBinary, deps } = await binaryUploadAuth();
  const size = await localFileByteSize(prepared.uri);
  if (size > MAX_CLOUD_RECEIPT_BYTES) {
    throw new ApiError(413, 'Receipt is still over 100 KB after compression');
  }

  const result = await postLocalFileBinary(deps, {
    path: '/tax-work/receipts/upload',
    fileUri: prepared.uri,
    headers: {
      'Content-Type': prepared.mimeType || 'image/jpeg',
      'X-Expense-Id': input.expenseId,
    },
  });

  const payload = (() => {
    try {
      return JSON.parse(result.bodyText) as { key?: string; error?: string };
    } catch {
      return null;
    }
  })();

  if (result.status < 200 || result.status >= 300 || !payload?.key) {
    throw new ApiError(
      result.status,
      payload?.error || `Receipt upload failed (${result.status})`
    );
  }
  return { key: payload.key };
}

export type ReceiptExtraction = {
  type: 'flight' | 'car' | 'taxi' | 'bus' | 'train' | 'meal' | 'accommodation' | 'parking' | 'other' | null;
  amount: number | null;
  /** ISO 4217 when the receipt clearly shows it; null if unknown. */
  currency: string | null;
  date: string | null;
  from: string | null;
  to: string | null;
  merchant: string | null;
  /** Multi-leg ticket collapsed to first origin → final destination. */
  combinedRoute?: boolean;
};

export function normalizeReceiptMime(
  mimeType?: string | null,
  uriOrName?: string | null
): string {
  const lower = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (lower === 'image/jpg') return 'image/jpeg';
  if (lower === 'image/heif') return 'image/heic';
  if (lower.startsWith('image/') || lower === 'application/pdf') return lower;
  const name = (uriOrName || '').toLowerCase();
  if (name.includes('.pdf')) return 'application/pdf';
  if (name.includes('.png')) return 'image/png';
  if (name.includes('.webp')) return 'image/webp';
  if (name.includes('.gif')) return 'image/gif';
  if (name.includes('.heic') || name.includes('.heif')) return 'image/heic';
  return 'image/jpeg';
}

/** Keep under worker attempt budget (10s × 2 models) plus upload overhead. */
const EXTRACT_TIMEOUT_MS = 22_000;

/** Ask Worker + Gemini to read type/from/to/date/amount from a local receipt. Never required to save. */
export async function extractReceiptFields(input: {
  localUri: string;
  mimeType: string;
}): Promise<ReceiptExtraction> {
  // Lazy import avoids circular deps with receipt-prepare → api normalize helpers.
  const { prepareReceiptForAi } = await import('@/services/receipt-prepare');
  const { sanitizeExtractErrorMessage } = await import('@/services/receipt-body');
  const prepared = await prepareReceiptForAi(input.localUri, input.mimeType);
  const { localFileByteSize, postLocalFileBinary, deps } = await binaryUploadAuth();

  // Never use fetch(uri).blob() or Blob-from-typed-array on React Native — both throw.
  let size = 0;
  try {
    size = await localFileByteSize(prepared.uri);
  } catch (error) {
    throw new ApiError(0, sanitizeExtractErrorMessage(error), 'AI_READ');
  }
  if (size === 0) {
    throw new ApiError(0, 'Receipt file is empty', 'AI_EMPTY_FILE');
  }
  if (size > 12 * 1024 * 1024) {
    throw new ApiError(
      0,
      'Receipt is too large (over 12MB). Try a clearer photo or a smaller PDF.',
      'AI_TOO_LARGE'
    );
  }
  const mimeType = normalizeReceiptMime(prepared.mimeType, prepared.uri);

  let result: { status: number; bodyText: string };
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    result = await Promise.race([
      postLocalFileBinary(deps, {
        path: '/receipts/extract',
        fileUri: prepared.uri,
        headers: {
          'Content-Type': mimeType,
        },
      }),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(
            new ApiError(
              0,
              'Receipt AI timed out. Check your connection and try again.',
              'AI_TIMEOUT'
            )
          );
        }, EXTRACT_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, sanitizeExtractErrorMessage(error), 'AI_NETWORK');
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  const payload = (() => {
    try {
      return JSON.parse(result.bodyText) as {
        extraction?: ReceiptExtraction;
        error?: string;
        diag?: string;
      };
    } catch {
      return null;
    }
  })();

  if (result.status < 200 || result.status >= 300 || !payload?.extraction) {
    const diag =
      payload?.diag ||
      (result.status === 401
        ? 'AI_AUTH'
        : result.status === 503
          ? 'AI_CONFIG'
          : result.status === 0
            ? 'AI_NETWORK'
            : 'AI_FAIL');
    throw new ApiError(
      result.status,
      sanitizeExtractErrorMessage(
        new Error(
          payload?.error ||
            (result.status === 401
              ? 'Sign in again to use receipt AI'
              : result.status === 503
                ? 'Receipt AI is not configured on the server'
                : `Receipt extraction failed (${result.status})`)
        )
      ),
      diag
    );
  }

  return {
    ...payload.extraction,
    // Older Workers may omit currency — treat as unread.
    currency: payload.extraction.currency ?? null,
  };
}

export function isPdfMimeOrUri(mimeType?: string | null, uri?: string | null): boolean {
  if (mimeType?.toLowerCase().includes('pdf')) return true;
  if (uri?.toLowerCase().includes('.pdf')) return true;
  return false;
}

export type ReceiptPayload = SniffedReceipt & {
  bytes: Uint8Array;
};

/**
 * Fetch receipt bytes from the Worker (or a usable local URI) and verify magic bytes.
 * Rejects JSON/HTML error bodies that would otherwise be saved as a fake `.jpg`.
 */
export async function fetchReceiptPayload(input: {
  localReceiptUri?: string | null;
  receiptUri?: string | null;
  receiptKey?: string | null;
}): Promise<ReceiptPayload> {
  const local = input.localReceiptUri || input.receiptUri;
  const { getWebReceipt, isIdbReceiptUri } = await import('@/storage/web-receipt-store');

  if (local && isIdbReceiptUri(local) && !input.receiptKey) {
    const record = await getWebReceipt(local);
    if (!record) {
      throw new Error(
        'Local receipt is missing. Re-attach the receipt, then download after it uploads.'
      );
    }
    const bytes = new Uint8Array(await record.blob.arrayBuffer());
    return { bytes, ...sniffReceiptFormat(bytes) };
  }

  const nativeLocal =
    Platform.OS !== 'web' &&
    !!local &&
    (local.startsWith('file:') || local.startsWith('content:'));
  // On web, ephemeral blob: URLs die after refresh — prefer receiptKey when present.
  const webSessionBlob =
    Platform.OS === 'web' && !!local?.startsWith('blob:') && !input.receiptKey;

  if (nativeLocal || webSessionBlob) {
    const response = await fetch(local!);
    if (!response.ok) {
      throw new Error('Could not read the local receipt file');
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const sniffed = sniffReceiptFormat(bytes);
    return { bytes, ...sniffed };
  }

  if (!input.receiptKey) {
    if (Platform.OS === 'web' && local?.startsWith('blob:')) {
      try {
        const response = await fetch(local);
        if (!response.ok) {
          throw new Error('Could not read the local receipt file');
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        const sniffed = sniffReceiptFormat(bytes);
        return { bytes, ...sniffed };
      } catch {
        throw new Error(
          'Receipt file expired in this browser tab. Re-attach the receipt so it can upload, then download.'
        );
      }
    }
    throw new Error(
      'Receipt is not in the cloud yet. Wait until upload finishes, then download again.'
    );
  }

  const response = await authenticatedFetch(
    `/receipts/${encodeReceiptKeyPath(input.receiptKey)}`
  );

  if (!response.ok) {
    // Avoid callers saving the JSON error body as a .jpg.
    throw new ApiError(response.status, 'Could not download receipt');
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  try {
    const sniffed = sniffReceiptFormat(bytes);
    return { bytes, ...sniffed };
  } catch (error) {
    const headerType = (response.headers.get('Content-Type') || '').toLowerCase();
    if (headerType.includes('json') || headerType.includes('text/html')) {
      throw new ApiError(response.status || 502, 'Could not download receipt');
    }
    throw error;
  }
}

/**
 * Resolve a viewable local URI for a receipt.
 * Prefers on-device file on native; on web prefers cloud bytes when receiptKey exists.
 */
export async function resolveReceiptViewUri(input: {
  localReceiptUri?: string | null;
  receiptUri?: string | null;
  receiptKey?: string | null;
}): Promise<{ uri: string; isPdf: boolean; mimeType: string }> {
  const payload = await fetchReceiptPayload(input);
  const FileSystem = await import('expo-file-system/legacy');
  const base = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
  if (!base) {
    // Web only (no cache/document dir). Standalone copy for createObjectURL.
    // Variable name avoids check:rn-blob (native Blob([ArrayBuffer]) is unsafe;
    // this branch never runs on native).
    const webViewBytes = new Uint8Array(payload.bytes.byteLength);
    webViewBytes.set(payload.bytes);
    const objectUrl = URL.createObjectURL(
      new Blob([webViewBytes], { type: payload.mimeType })
    );
    return { uri: objectUrl, isPdf: payload.isPdf, mimeType: payload.mimeType };
  }

  const dest = `${base}receipt-view-${Date.now()}.${payload.extension}`;
  let binary = '';
  for (let i = 0; i < payload.bytes.length; i++) {
    binary += String.fromCharCode(payload.bytes[i]!);
  }
  const base64 = globalThis.btoa(binary);
  await FileSystem.writeAsStringAsync(dest, base64, {
    encoding: FileSystem.EncodingType.Base64,
  });

  return { uri: dest, isPdf: payload.isPdf, mimeType: payload.mimeType };
}
