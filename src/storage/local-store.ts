import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';

import type { Expense, SyncStatus, Trip } from '@/types/expense';
import { normalizeCurrency } from '@/utils/currency';

const LEGACY_TRIPS_KEY = 'local_trips_v1';
const ACTIVE_USER_KEY = 'local_active_user_v1';

function tripsKey(userId: string): string {
  return `local_trips_v2:${userId}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeExpense(
  raw: Partial<Expense> & { id: string },
  fallbackCurrency?: string | null
): Expense {
  return {
    id: raw.id,
    type: (raw.type as Expense['type']) ?? 'other',
    date: raw.date ?? nowIso().slice(0, 10),
    amount: Number(raw.amount ?? 0),
    currency: normalizeCurrency(raw.currency, fallbackCurrency) ?? raw.currency ?? '',
    description: raw.description ?? '',
    details: raw.details ?? {},
    receiptUri: raw.receiptUri ?? null,
    localReceiptUri: raw.localReceiptUri ?? raw.receiptUri ?? null,
    receiptKey: raw.receiptKey ?? null,
    receiptStatus: raw.receiptStatus ?? (raw.receiptUri || raw.localReceiptUri ? 'attached' : 'missing'),
    receiptDetectedAmount: raw.receiptDetectedAmount ?? null,
    receiptUploadStatus: (raw.receiptUploadStatus as SyncStatus) ?? 'pending',
    syncStatus: (raw.syncStatus as SyncStatus) ?? 'pending',
    createdAt: raw.createdAt ?? nowIso(),
    updatedAt: raw.updatedAt ?? raw.createdAt ?? nowIso(),
  };
}

function normalizeTrip(
  raw: Partial<Trip> & { id: string },
  fallbackCurrency?: string | null
): Trip {
  return {
    id: raw.id,
    from: raw.from ?? '',
    to: raw.to ?? '',
    startDate: raw.startDate ?? '',
    endDate: raw.endDate ?? '',
    name: raw.name ?? '',
    status: (raw.status as Trip['status']) ?? 'active',
    expenses: (raw.expenses ?? []).map((e) => normalizeExpense(e, fallbackCurrency)),
    syncStatus: (raw.syncStatus as SyncStatus) ?? 'pending',
    createdAt: raw.createdAt ?? nowIso(),
    updatedAt: raw.updatedAt ?? raw.createdAt ?? nowIso(),
  };
}

/** One-time: remove unscoped legacy cache so it cannot leak across accounts. */
export async function clearLegacySharedTrips(): Promise<void> {
  await AsyncStorage.removeItem(LEGACY_TRIPS_KEY);
}

export async function getActiveLocalUserId(): Promise<string | null> {
  return AsyncStorage.getItem(ACTIVE_USER_KEY);
}

export async function setActiveLocalUserId(userId: string | null): Promise<void> {
  if (!userId) {
    await AsyncStorage.removeItem(ACTIVE_USER_KEY);
    return;
  }
  await AsyncStorage.setItem(ACTIVE_USER_KEY, userId);
}

export async function loadLocalTrips(
  userId: string,
  fallbackCurrency?: string | null
): Promise<Trip[]> {
  if (!userId) return [];
  const raw = await AsyncStorage.getItem(tripsKey(userId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Trip[];
    const trips = parsed.map((trip) => normalizeTrip(trip, fallbackCurrency));
    // Persist backfill so existing expenses keep a stable currency after first load.
    const needsSave = parsed.some((trip) =>
      (trip.expenses ?? []).some((expense) => !expense.currency)
    );
    if (needsSave) {
      await AsyncStorage.setItem(tripsKey(userId), JSON.stringify(trips));
    }
    return trips;
  } catch {
    return [];
  }
}

export async function saveLocalTrips(userId: string, trips: Trip[]): Promise<void> {
  if (!userId) return;
  await AsyncStorage.setItem(tripsKey(userId), JSON.stringify(trips));
}

export async function insertLocalTrip(
  userId: string,
  trip: Trip,
  fallbackCurrency?: string | null
): Promise<Trip[]> {
  const trips = await loadLocalTrips(userId, fallbackCurrency);
  const next = [normalizeTrip(trip, fallbackCurrency), ...trips.filter((t) => t.id !== trip.id)];
  await saveLocalTrips(userId, next);
  return next;
}

export async function replaceLocalTrips(
  userId: string,
  trips: Trip[],
  fallbackCurrency?: string | null
): Promise<void> {
  await saveLocalTrips(
    userId,
    trips.map((t) => normalizeTrip(t, fallbackCurrency))
  );
}

async function deleteManagedReceiptCopies(userId: string, trips: Trip[]): Promise<void> {
  const managedFolder = FileSystem.documentDirectory
    ? `${FileSystem.documentDirectory}receipts/${userId}/`
    : null;
  if (!managedFolder) return;

  const managedUris = new Set(
    trips
      .flatMap((trip) =>
        trip.expenses.flatMap((expense) => [expense.localReceiptUri, expense.receiptUri])
      )
      .filter((uri): uri is string => Boolean(uri?.startsWith(managedFolder)))
  );
  await Promise.all(
    [...managedUris].map((uri) =>
      FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined)
    )
  );
}

export async function deleteLocalTrip(
  userId: string,
  tripId: string,
  fallbackCurrency?: string | null
): Promise<Trip[]> {
  const trips = await loadLocalTrips(userId, fallbackCurrency);
  const removed = trips.filter((trip) => trip.id === tripId);
  if (removed.length === 0) return trips;

  await deleteManagedReceiptCopies(userId, removed);
  const retained = trips.filter((trip) => trip.id !== tripId);
  await saveLocalTrips(userId, retained);
  return retained;
}

export async function insertLocalExpense(
  userId: string,
  tripId: string,
  expense: Expense,
  fallbackCurrency?: string | null
): Promise<Trip[]> {
  const trips = await loadLocalTrips(userId, fallbackCurrency);
  const next = trips.map((trip) => {
    if (trip.id !== tripId) return trip;
    const without = trip.expenses.filter((e) => e.id !== expense.id);
    return {
      ...trip,
      expenses: [normalizeExpense(expense, fallbackCurrency), ...without],
      updatedAt: nowIso(),
      syncStatus: trip.syncStatus === 'synced' ? 'pending' : trip.syncStatus,
    };
  });
  await saveLocalTrips(userId, next);
  return next;
}

export async function deleteLocalExpense(
  userId: string,
  tripId: string,
  expenseId: string,
  fallbackCurrency?: string | null
): Promise<Trip[]> {
  const trips = await loadLocalTrips(userId, fallbackCurrency);
  const trip = trips.find((candidate) => candidate.id === tripId);
  const expense = trip?.expenses.find((candidate) => candidate.id === expenseId);
  if (!trip || !expense) return trips;

  await deleteManagedReceiptCopies(userId, [{ ...trip, expenses: [expense] }]);
  const next = trips.map((candidate) =>
    candidate.id === tripId
      ? {
          ...candidate,
          expenses: candidate.expenses.filter((item) => item.id !== expenseId),
          updatedAt: nowIso(),
        }
      : candidate
  );
  await saveLocalTrips(userId, next);
  return next;
}

export async function updateLocalExpense(
  userId: string,
  tripId: string,
  expenseId: string,
  patch: Partial<Expense>,
  fallbackCurrency?: string | null
): Promise<Trip[]> {
  const trips = await loadLocalTrips(userId, fallbackCurrency);
  const next = trips.map((trip) => {
    if (trip.id !== tripId) return trip;
    return {
      ...trip,
      expenses: trip.expenses.map((expense) =>
        expense.id === expenseId
          ? normalizeExpense({ ...expense, ...patch, updatedAt: nowIso() }, fallbackCurrency)
          : expense
      ),
      updatedAt: nowIso(),
    };
  });
  await saveLocalTrips(userId, next);
  return next;
}

export async function updateLocalTripStatus(
  userId: string,
  tripId: string,
  status: Trip['status'],
  fallbackCurrency?: string | null
): Promise<Trip[]> {
  const trips = await loadLocalTrips(userId, fallbackCurrency);
  const next = trips.map((trip) =>
    trip.id === tripId
      ? {
          ...trip,
          status,
          updatedAt: nowIso(),
          syncStatus: 'pending' as SyncStatus,
        }
      : trip
  );
  await saveLocalTrips(userId, next);
  return next;
}

/** Persist a captured receipt into app document storage so it survives restarts. */
export async function persistReceiptLocally(
  sourceUri: string,
  userId: string,
  expenseId: string,
  mimeType?: string | null
): Promise<string> {
  const baseDir = FileSystem.documentDirectory;
  // Web (and any host without a document dir): store durable bytes in IndexedDB.
  if (!baseDir || Platform.OS === 'web') {
    const {
      makeIdbReceiptUri,
      putWebReceipt,
      isIdbReceiptUri,
    } = await import('@/storage/web-receipt-store');
    if (isIdbReceiptUri(sourceUri)) return sourceUri;

    const response = await fetch(sourceUri);
    if (!response.ok) {
      throw new Error('Could not read the receipt to save it locally');
    }
    const blob = await response.blob();
    const path = makeIdbReceiptUri(userId, expenseId);
    await putWebReceipt(
      path,
      blob,
      mimeType || blob.type || 'image/jpeg'
    );
    return path;
  }

  const folder = `${baseDir}receipts/${userId}/`;
  await FileSystem.makeDirectoryAsync(folder, { intermediates: true }).catch(() => undefined);

  const lower = sourceUri.toLowerCase();
  const ext = lower.includes('.pdf')
    ? 'pdf'
    : lower.includes('.png')
      ? 'png'
      : lower.includes('.webp')
        ? 'webp'
        : 'jpg';

  const dest = `${folder}${expenseId}.${ext}`;
  await FileSystem.copyAsync({ from: sourceUri, to: dest });
  return dest;
}

/** @deprecated Prefer tripTotalsByCurrency — mixed currencies must not sum. */
export function tripTotal(trip: Trip): number {
  return trip.expenses.reduce((sum, e) => sum + e.amount, 0);
}

export function tripTotalsByCurrency(
  trip: Trip,
  fallbackCurrency?: string | null
): [string, number][] {
  const grouped = new Map<string, number>();
  for (const expense of trip.expenses) {
    const code = normalizeCurrency(expense.currency, fallbackCurrency) ?? '';
    grouped.set(code, (grouped.get(code) ?? 0) + expense.amount);
  }
  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function receiptCounts(trip: Trip): {
  expenses: number;
  receipts: number;
  missing: number;
} {
  const expenses = trip.expenses.length;
  const receipts = trip.expenses.filter((e) => e.receiptStatus === 'attached').length;
  return { expenses, receipts, missing: expenses - receipts };
}

export function sortExpensesNewestFirst(expenses: Expense[]): Expense[] {
  return [...expenses].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
