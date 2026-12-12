import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/context/auth-context';
import { ApiError, deleteRemoteExpense, deleteRemoteTrip } from '@/services/api';
import { runBackgroundSync } from '@/services/sync';
import {
  clearLegacySharedTrips,
  deleteLocalExpense,
  deleteLocalTrip,
  insertLocalExpense,
  insertLocalTrip,
  loadLocalTrips,
  persistReceiptLocally,
  setActiveLocalUserId,
  updateLocalExpense,
  updateLocalTripStatus,
} from '@/storage/local-store';
import type { Expense, ExpenseType, Trip } from '@/types/expense';
import { preferredCurrency } from '@/utils/currency';
import { createId, formatPlaceName, todayIso } from '@/utils/format';

type TripContextValue = {
  trips: Trip[];
  ready: boolean;
  error: string | null;
  syncing: boolean;
  getTrip: (id: string) => Trip | undefined;
  createTrip: (input: {
    from: string;
    to: string;
    startDate: string;
    endDate: string;
    name: string;
  }) => Promise<Trip>;
  addExpense: (
    tripId: string,
    expense: Omit<
      Expense,
      | 'id'
      | 'createdAt'
      | 'updatedAt'
      | 'syncStatus'
      | 'receiptUploadStatus'
      | 'receiptKey'
      | 'localReceiptUri'
    > & {
      localReceiptUri?: string | null;
      receiptKey?: string | null;
      receiptDetectedAmount?: number | null;
    }
  ) => Promise<Expense | null>;
  deleteExpense: (tripId: string, expenseId: string) => Promise<void>;
  /** Replace a missing/failed local receipt so cloud upload can succeed. */
  replaceExpenseReceipt: (input: {
    tripId: string;
    expenseId: string;
    localUri: string;
    mimeType?: string | null;
  }) => Promise<void>;
  /** Fast path: camera/file → local save → background sync. */
  saveReceiptExpense: (input: {
    tripId: string;
    localUri: string;
    amount: number;
    currency: string;
    detectedAmount: number | null;
    type?: ExpenseType;
    description?: string;
  }) => Promise<Expense | null>;
  deleteTrip: (tripId: string) => Promise<void>;
  /** Locks the trip (stored as status `finished` for older app compatibility). */
  lockTrip: (tripId: string) => Promise<void>;
  /** Unlocks a locked/finished trip so expenses can be edited again. */
  unlockTrip: (tripId: string) => Promise<void>;
  refresh: () => Promise<void>;
  syncNow: () => Promise<void>;
};

const TripContext = createContext<TripContextValue | null>(null);

export function TripProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const userId = session?.user?.id ?? null;
  const [trips, setTrips] = useState<Trip[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const loadedUserId = useRef<string | null>(null);

  const profileCurrency = preferredCurrency(session?.user?.defaultCurrency);

  const syncNow = useCallback(async () => {
    if (!userId) return;
    setSyncing(true);
    try {
      await runBackgroundSync(userId);
      // Always re-read disk so concurrent createTrip writes are not wiped from UI
      const latest = await loadLocalTrips(userId, profileCurrency);
      if (loadedUserId.current === userId) {
        setTrips(latest);
        setError(null);
      }
    } catch (e) {
      if (loadedUserId.current === userId) {
        setError(e instanceof Error ? e.message : 'Sync failed');
      }
    } finally {
      setSyncing(false);
    }
  }, [userId, profileCurrency]);

  // Load (or clear) trips whenever the signed-in user changes.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      setReady(false);
      await clearLegacySharedTrips();

      if (!userId) {
        loadedUserId.current = null;
        await setActiveLocalUserId(null);
        if (!cancelled) {
          setTrips([]);
          setError(null);
          setReady(true);
        }
        return;
      }

      await setActiveLocalUserId(userId);
      try {
        const local = await loadLocalTrips(userId, profileCurrency);
        if (!cancelled) {
          loadedUserId.current = userId;
          setTrips(local);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) {
          loadedUserId.current = userId;
          setTrips([]);
          setError(e instanceof Error ? e.message : 'Failed to load local trips');
        }
      } finally {
        if (!cancelled) {
          setReady(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [userId, profileCurrency]);

  // Background sync for the active user only
  useEffect(() => {
    if (!userId || !ready || loadedUserId.current !== userId) return;

    void syncNow();

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void syncNow();
      }
    });

    const interval = setInterval(() => {
      void syncNow();
    }, 60_000);

    return () => {
      sub.remove();
      clearInterval(interval);
    };
  }, [userId, ready, syncNow]);

  const getTrip = useCallback((id: string) => trips.find((t) => t.id === id), [trips]);

  const createTrip = useCallback(
    async (input: {
      from: string;
      to: string;
      startDate: string;
      endDate: string;
      name: string;
    }) => {
      if (!userId) {
        throw new Error('Sign in required to create a trip');
      }
      const now = new Date().toISOString();
      const trip: Trip = {
        id: createId(),
        from: formatPlaceName(input.from.trim()),
        to: formatPlaceName(input.to.trim()),
        startDate: input.startDate,
        endDate: input.endDate,
        name: input.name.trim(),
        status: 'active',
        expenses: [],
        syncStatus: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      const next = await insertLocalTrip(userId, trip, profileCurrency);
      setTrips(next);
      // Defer sync so navigation can mount with the new trip already in state/disk
      setTimeout(() => {
        void syncNow();
      }, 750);
      return trip;
    },
    [userId, syncNow, profileCurrency]
  );

  const addExpense = useCallback(
    async (
      tripId: string,
      expenseInput: Omit<
        Expense,
        | 'id'
        | 'createdAt'
        | 'updatedAt'
        | 'syncStatus'
        | 'receiptUploadStatus'
        | 'receiptKey'
        | 'localReceiptUri'
      > & {
        localReceiptUri?: string | null;
        receiptKey?: string | null;
        receiptDetectedAmount?: number | null;
      }
    ) => {
      if (!userId) {
        throw new Error('Sign in required to add an expense');
      }
      const now = new Date().toISOString();
      const expenseId = createId();
      const sourceReceipt =
        expenseInput.localReceiptUri ?? expenseInput.receiptUri ?? null;
      const localReceiptUri = sourceReceipt
        ? await persistReceiptLocally(sourceReceipt, userId, expenseId)
        : null;
      const expense: Expense = {
        id: expenseId,
        type: expenseInput.type,
        date: expenseInput.date,
        amount: expenseInput.amount,
        currency: expenseInput.currency || profileCurrency || '',
        description: expenseInput.description,
        details: expenseInput.details ?? {},
        receiptUri: localReceiptUri ?? expenseInput.receiptUri,
        localReceiptUri,
        receiptKey: expenseInput.receiptKey ?? null,
        receiptStatus: expenseInput.receiptStatus,
        receiptDetectedAmount: expenseInput.receiptDetectedAmount ?? null,
        receiptUploadStatus: expenseInput.receiptKey
          ? 'synced'
          : localReceiptUri
            ? 'pending'
            : 'synced',
        syncStatus: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      const next = await insertLocalExpense(userId, tripId, expense, profileCurrency);
      setTrips(next);
      void syncNow();
      return expense;
    },
    [userId, syncNow, profileCurrency]
  );

  const saveReceiptExpense = useCallback(
    async (input: {
      tripId: string;
      localUri: string;
      amount: number;
      currency: string;
      detectedAmount: number | null;
      type?: ExpenseType;
      description?: string;
    }) => {
      if (!userId) {
        throw new Error('Sign in required to save a receipt');
      }
      const expenseId = createId();
      const localPath = await persistReceiptLocally(input.localUri, userId, expenseId);
      const now = new Date().toISOString();
      const expense: Expense = {
        id: expenseId,
        type: input.type ?? 'other',
        date: todayIso(),
        amount: input.amount,
        currency: input.currency || profileCurrency || '',
        description: input.description ?? '',
        details: {},
        receiptUri: localPath,
        localReceiptUri: localPath,
        receiptKey: null,
        receiptStatus: 'attached',
        receiptDetectedAmount: input.detectedAmount,
        receiptUploadStatus: 'pending',
        syncStatus: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      const next = await insertLocalExpense(userId, input.tripId, expense, profileCurrency);
      setTrips(next);
      void syncNow();
      return expense;
    },
    [userId, syncNow, profileCurrency]
  );

  const deleteExpense = useCallback(
    async (tripId: string, expenseId: string) => {
      if (!userId) {
        throw new Error('Sign in required');
      }

      await syncNow();
      try {
        await deleteRemoteExpense(tripId, expenseId);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) {
          throw error;
        }
      }
      const next = await deleteLocalExpense(userId, tripId, expenseId, profileCurrency);
      setTrips(next);
    },
    [userId, syncNow, profileCurrency]
  );

  const replaceExpenseReceipt = useCallback(
    async (input: {
      tripId: string;
      expenseId: string;
      localUri: string;
      mimeType?: string | null;
    }) => {
      if (!userId) {
        throw new Error('Sign in required');
      }
      const localPath = await persistReceiptLocally(
        input.localUri,
        userId,
        input.expenseId,
        input.mimeType
      );
      const next = await updateLocalExpense(userId, input.tripId, input.expenseId, {
        localReceiptUri: localPath,
        receiptUri: localPath,
        receiptKey: null,
        receiptStatus: 'attached',
        receiptUploadStatus: 'pending',
        syncStatus: 'pending',
      }, profileCurrency);
      setTrips(next);
      void syncNow();
    },
    [userId, syncNow, profileCurrency]
  );

  const lockTrip = useCallback(
    async (tripId: string) => {
      if (!userId) {
        throw new Error('Sign in required');
      }
      // Persist as `finished` so v22/v23 clients keep recognising a closed trip.
      const next = await updateLocalTripStatus(userId, tripId, 'finished', profileCurrency);
      setTrips(next);
      void syncNow();
    },
    [userId, syncNow, profileCurrency]
  );

  const unlockTrip = useCallback(
    async (tripId: string) => {
      if (!userId) {
        throw new Error('Sign in required');
      }
      const next = await updateLocalTripStatus(userId, tripId, 'active', profileCurrency);
      setTrips(next);
      void syncNow();
    },
    [userId, syncNow, profileCurrency]
  );

  const deleteTrip = useCallback(
    async (tripId: string) => {
      if (!userId) {
        throw new Error('Sign in required');
      }

      // Finish any active sync first so stale sync results cannot restore the deleted trip.
      await syncNow();
      try {
        await deleteRemoteTrip(tripId);
      } catch (error) {
        // Failed/local-only and already-expired trips may not have a cloud row.
        if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 410)) {
          throw error;
        }
      }
      const next = await deleteLocalTrip(userId, tripId, profileCurrency);
      setTrips(next);
    },
    [userId, syncNow, profileCurrency]
  );

  const refresh = useCallback(async () => {
    if (!userId) {
      setTrips([]);
      return;
    }
    setReady(false);
    try {
      const local = await loadLocalTrips(userId, profileCurrency);
      setTrips(local);
      await syncNow();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to refresh');
    } finally {
      setReady(true);
    }
  }, [userId, syncNow, profileCurrency]);

  const value = useMemo(
    () => ({
      trips,
      ready,
      error,
      syncing,
      getTrip,
      createTrip,
      addExpense,
      deleteExpense,
      replaceExpenseReceipt,
      saveReceiptExpense,
      deleteTrip,
      lockTrip,
      unlockTrip,
      refresh,
      syncNow,
    }),
    [
      trips,
      ready,
      error,
      syncing,
      getTrip,
      createTrip,
      addExpense,
      deleteExpense,
      replaceExpenseReceipt,
      saveReceiptExpense,
      deleteTrip,
      lockTrip,
      unlockTrip,
      refresh,
      syncNow,
    ]
  );

  return <TripContext.Provider value={value}>{children}</TripContext.Provider>;
}

export function useTrips() {
  const ctx = useContext(TripContext);
  if (!ctx) {
    throw new Error('useTrips must be used within TripProvider');
  }
  return ctx;
}
