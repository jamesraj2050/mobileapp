import * as DocumentPicker from 'expo-document-picker';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';

import { BrandStrip } from '@/components/brand-strip';
import { PrimaryButton, Screen } from '@/components/ui-kit';
import { buildExpenseDescription, expenseTypeMeta } from '@/constants/expense-types';
import { Brand, MaxContentWidth, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/auth-context';
import { useTrips } from '@/context/trip-context';
import { useTheme } from '@/hooks/use-theme';
import { fetchReceiptPayload, normalizeReceiptMime, resolveReceiptViewUri } from '@/services/api';
import {
  loadLocalTrips,
  receiptCounts,
  tripTotalsByCurrency,
  updateLocalExpense,
} from '@/storage/local-store';
import { getWebReceipt, isIdbReceiptUri } from '@/storage/web-receipt-store';
import type { Expense, Trip } from '@/types/expense';
import { formatCurrency, formatEmptyTotal } from '@/utils/currency';
import { formatDateShort, syncGlyph } from '@/utils/format';
import { downloadBytesInBrowser } from '@/utils/receipt-download';
import { isTripLocked } from '@/utils/trip-lock';
import { showUserAlert } from '@/utils/user-alert';

async function localReceiptReadable(uri: string | null | undefined): Promise<boolean> {
  if (!uri) return false;
  if (isIdbReceiptUri(uri)) {
    return Boolean(await getWebReceipt(uri));
  }
  if (uri.startsWith('blob:')) {
    try {
      const response = await fetch(uri);
      return response.ok;
    } catch {
      return false;
    }
  }
  return true;
}

export default function TripExpensesScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useAuth();
  const { deleteExpense, getTrip, refresh, replaceExpenseReceipt, syncNow } = useTrips();
  const fromContext = getTrip(id);
  const [fallbackTrip, setFallbackTrip] = useState<Trip | null>(null);
  const [loadingFallback, setLoadingFallback] = useState(true);
  const [receiptViewer, setReceiptViewer] = useState<{
    uri: string;
    isPdf: boolean;
    title: string;
  } | null>(null);
  const [openingReceipt, setOpeningReceipt] = useState(false);
  const [downloadingReceiptId, setDownloadingReceiptId] = useState<string | null>(null);
  const [reattachingReceiptId, setReattachingReceiptId] = useState<string | null>(null);
  const [deletingExpenseId, setDeletingExpenseId] = useState<string | null>(null);
  const router = useRouter();
  const colors = useTheme();
  const { width } = useWindowDimensions();
  const columnWidth = Math.min(Math.min(560, MaxContentWidth), width - Spacing.four * 2);

  const trip = fromContext ?? fallbackTrip;

  useEffect(() => {
    if (fromContext || !id || !session?.user?.id) {
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const local = await loadLocalTrips(session.user.id, session.user.defaultCurrency);
        const found = local.find((t) => t.id === id) ?? null;
        if (!cancelled) {
          setFallbackTrip(found);
          if (found) {
            void refresh();
          }
        }
      } finally {
        if (!cancelled) setLoadingFallback(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [fromContext, id, session?.user?.id, session?.user?.defaultCurrency, refresh]);

  // Clear dead web blob: URIs that can never upload/download after refresh.
  useEffect(() => {
    if (!session?.user?.id || !trip) return;
    let cancelled = false;
    void (async () => {
      let changed = false;
      for (const expense of trip.expenses) {
        const local = expense.localReceiptUri || expense.receiptUri;
        if (!local?.startsWith('blob:') || expense.receiptKey) continue;
        const ok = await localReceiptReadable(local);
        if (ok || cancelled) continue;
        await updateLocalExpense(session.user.id, trip.id, expense.id, {
          localReceiptUri: null,
          receiptUri: null,
          receiptStatus: 'missing',
          receiptUploadStatus: 'failed',
        });
        changed = true;
      }
      if (changed && !cancelled) {
        await refresh();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [session?.user?.id, trip, refresh]);

  if (!trip && loadingFallback) {
    return (
      <Screen>
        <View style={styles.centered}>
          <ActivityIndicator />
        </View>
      </Screen>
    );
  }

  if (!trip) {
    return (
      <Screen>
        <View style={styles.centered}>
          <Text style={{ color: colors.text }}>Trip not found.</Text>
          <Pressable onPress={() => router.replace('/')} style={{ marginTop: 16 }}>
            <Text style={{ color: Brand.primary, fontWeight: '600' }}>Back to My Trips</Text>
          </Pressable>
        </View>
      </Screen>
    );
  }

  const totals = tripTotalsByCurrency(trip, session?.user.defaultCurrency);
  const counts = receiptCounts(trip);
  const locked = isTripLocked(trip);
  const title = trip.name || `${trip.from} → ${trip.to}`;

  const needsReceiptReattach = (expense: Expense) =>
    !expense.receiptKey &&
    (expense.receiptUploadStatus === 'failed' ||
      expense.receiptStatus === 'missing' ||
      !expense.localReceiptUri);

  const canDownloadReceipt = (expense: Expense) =>
    Boolean(expense.receiptKey) ||
    Boolean(expense.localReceiptUri && !expense.localReceiptUri.startsWith('blob:'));

  const openReceipt = async (expense: Expense) => {
    if (!canDownloadReceipt(expense)) {
      showUserAlert(
        'Receipt not available',
        'This receipt never finished uploading. Tap Re-attach and choose the file again.'
      );
      return;
    }
    setOpeningReceipt(true);
    try {
      const resolved = await resolveReceiptViewUri({
        localReceiptUri: expense.localReceiptUri,
        receiptUri: expense.receiptUri,
        receiptKey: expense.receiptKey,
      });

      if (resolved.isPdf) {
        const canOpen = await Linking.canOpenURL(resolved.uri);
        if (canOpen || Platform.OS === 'web') {
          await Linking.openURL(resolved.uri);
        } else {
          showUserAlert('Receipt ready', 'PDF saved. Open it from your files app if needed.');
        }
        return;
      }

      setReceiptViewer({
        uri: resolved.uri,
        isPdf: false,
        title:
          buildExpenseDescription(expense.type, expense.details ?? {}, expense.description) ||
          expenseTypeMeta(expense.type).label,
      });
    } catch (e) {
      showUserAlert(
        'Could not open receipt',
        e instanceof Error ? e.message : 'Receipt is not available yet.'
      );
    } finally {
      setOpeningReceipt(false);
    }
  };

  const downloadReceipt = async (expense: Expense) => {
    if (!canDownloadReceipt(expense)) {
      showUserAlert(
        'Cannot download yet',
        'This receipt is not in the cloud. Tap Re-attach, choose the file, wait for upload to finish, then download.'
      );
      return;
    }
    setDownloadingReceiptId(expense.id);
    try {
      const receiptInput = {
        localReceiptUri: expense.localReceiptUri,
        receiptUri: expense.receiptUri,
        receiptKey: expense.receiptKey,
      };

      if (Platform.OS === 'web') {
        const payload = await fetchReceiptPayload(receiptInput);
        const expenseType = expenseTypeMeta(expense.type)
          .label.replace(/[^a-zA-Z0-9]+/g, '-')
          .replace(/^-|-$/g, '');
        const saved = await downloadBytesInBrowser(
          payload.bytes,
          `${expenseType}-${expense.date}-${expense.id.slice(0, 8)}`,
          payload
        );
        showUserAlert(
          'Receipt downloaded',
          saved.sniffed.isPdf
            ? `Saved as ${saved.fileName}. Open it with Preview or a PDF reader (not as a photo).`
            : `Saved as ${saved.fileName}.`
        );
        return;
      }

      const resolved = await resolveReceiptViewUri(receiptInput);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(resolved.uri, {
          dialogTitle: 'Save receipt',
          mimeType: resolved.mimeType,
        });
        return;
      }

      await Linking.openURL(resolved.uri);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Receipt is not available yet.';
      if (message === 'Download cancelled') return;
      showUserAlert('Could not download receipt', message);
    } finally {
      setDownloadingReceiptId(null);
    }
  };

  const reattachReceipt = async (expense: Expense) => {
    if (locked) return;
    setReattachingReceiptId(expense.id);
    try {
      let uri: string | null = null;
      let mimeType: string | null = null;
      if (Platform.OS === 'web') {
        const picked = await DocumentPicker.getDocumentAsync({
          type: ['image/*', 'application/pdf'],
          copyToCacheDirectory: true,
          multiple: false,
        });
        if (picked.canceled || !picked.assets?.[0]) return;
        uri = picked.assets[0].uri;
        mimeType = normalizeReceiptMime(picked.assets[0].mimeType, picked.assets[0].name ?? uri);
      } else {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          showUserAlert('Photos needed', 'Allow photo library access to re-attach receipts.');
          return;
        }
        const picked = await ImagePicker.launchImageLibraryAsync({
          quality: 0.8,
          allowsEditing: false,
          mediaTypes: ['images'],
        });
        if (picked.canceled || !picked.assets?.[0]) return;
        uri = picked.assets[0].uri;
        mimeType = picked.assets[0].mimeType ?? 'image/jpeg';
      }
      if (!uri) return;
      await replaceExpenseReceipt({
        tripId: trip.id,
        expenseId: expense.id,
        localUri: uri,
        mimeType,
      });
      await syncNow();
      showUserAlert('Receipt attached', 'Upload will finish in the background. Then you can download.');
    } catch (e) {
      showUserAlert(
        'Could not re-attach receipt',
        e instanceof Error ? e.message : 'Please try again.'
      );
    } finally {
      setReattachingReceiptId(null);
    }
  };

  const removeExpense = async (expense: Expense) => {
    setDeletingExpenseId(expense.id);
    try {
      await deleteExpense(trip.id, expense.id);
    } catch (error) {
      showUserAlert(
        'Could not delete expense',
        error instanceof Error ? error.message : 'Please try again.'
      );
    } finally {
      setDeletingExpenseId(null);
    }
  };

  const confirmDeleteExpense = (expense: Expense) => {
    const message =
      'Do you want to delete this entry? Its stored receipt will also be deleted. This cannot be undone.';
    if (Platform.OS === 'web') {
      if (globalThis.confirm(message)) void removeExpense(expense);
      return;
    }
    Alert.alert('Delete expense?', message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => void removeExpense(expense),
      },
    ]);
  };

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />

      <ScrollView contentContainerStyle={styles.content}>
        <View style={[styles.column, { width: columnWidth }]}>
          <BrandStrip
            title={title}
            onBack={() => router.replace('/')}
            actionLabel="Review"
            onAction={() => router.push(`/trip/${trip.id}/review`)}
          />
        <Text style={[styles.totalLabel, { color: colors.textSecondary }]}>TOTAL</Text>
        {totals.length === 0 ? (
          <Text style={[styles.total, { color: colors.text }]}>
            {formatEmptyTotal(session?.user.defaultCurrency)}
          </Text>
        ) : (
          totals.map(([currency, amount]) => (
            <Text key={currency} style={[styles.total, { color: colors.text }]}>
              {formatCurrency(amount, currency)}
            </Text>
          ))
        )}

        <Text style={[styles.summary, { color: colors.textSecondary }]}>
          {counts.expenses} {counts.expenses === 1 ? 'expense' : 'expenses'}
          {'  ·  '}
          {counts.receipts} {counts.receipts === 1 ? 'receipt' : 'receipts'}
          {locked ? '  ·  LOCKED' : ''}
        </Text>

        {!locked && (
          <View style={styles.addWrap}>
            <PrimaryButton
              label="+ ADD EXPENSE"
              onPress={() => router.push(`/trip/${trip.id}/add`)}
            />
          </View>
        )}

        <View style={[styles.divider, { backgroundColor: colors.backgroundSelected }]} />

        {trip.expenses.length === 0 ? (
          <Text style={[styles.empty, { color: colors.textSecondary }]}>
            Tap ADD EXPENSE to start entry
          </Text>
        ) : (
          trip.expenses.map((expense) => {
            const meta = expenseTypeMeta(expense.type);
            const downloadable = canDownloadReceipt(expense);
            const reattach = needsReceiptReattach(expense) || !downloadable;
            return (
              <View key={expense.id} style={styles.expenseRow}>
                <Pressable
                  onPress={() => confirmDeleteExpense(expense)}
                  disabled={locked || deletingExpenseId === expense.id}
                  accessibilityRole={!locked ? 'button' : undefined}
                  accessibilityLabel={
                    !locked
                      ? `Delete ${meta.label} expense ${formatCurrency(expense.amount, expense.currency)}`
                      : undefined
                  }
                  style={({ pressed }) => [
                    styles.expenseMain,
                    pressed && !locked && styles.expenseMainPressed,
                  ]}>
                  <View style={styles.dateCol}>
                    <Text style={[styles.dateText, { color: colors.textSecondary }]}>
                      {formatDateShort(expense.date)}
                    </Text>
                  </View>
                  <Text style={styles.icon}>{meta.icon}</Text>
                  <View style={styles.expenseMid}>
                    <Text style={[styles.expenseLabel, { color: colors.text }]} numberOfLines={2}>
                      {buildExpenseDescription(
                        expense.type,
                        expense.details ?? {},
                        expense.description
                      ) || meta.label}
                    </Text>
                    {reattach && !expense.receiptKey ? (
                      <Text style={{ color: '#C47F00', fontSize: 12, marginTop: 2 }}>
                        Receipt not uploaded — tap ↻ to re-attach
                      </Text>
                    ) : expense.receiptUploadStatus === 'pending' ||
                      expense.receiptUploadStatus === 'failed' ||
                      expense.receiptUploadStatus === 'syncing' ? (
                      <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 2 }}>
                        {expense.receiptUploadStatus === 'syncing'
                          ? 'Uploading receipt…'
                          : expense.receiptUploadStatus === 'failed'
                            ? 'Receipt upload will retry'
                            : 'Receipt upload pending'}
                      </Text>
                    ) : null}
                  </View>
                  <Text style={[styles.amount, { color: colors.text }]}>
                    {deletingExpenseId === expense.id
                      ? '…'
                      : formatCurrency(expense.amount, expense.currency)}
                  </Text>
                </Pressable>
                {downloadable ? (
                  <Pressable
                    onPress={() => void openReceipt(expense)}
                    disabled={openingReceipt}
                    hitSlop={8}
                    accessibilityLabel="View receipt"
                    style={styles.receiptBtn}>
                    <Text style={styles.receiptIcon}>🧾</Text>
                  </Pressable>
                ) : (
                  <View style={styles.receiptBtnPlaceholder} />
                )}
                <Text
                  style={{
                    marginLeft: 4,
                    width: 16,
                    textAlign: 'center',
                    color:
                      expense.syncStatus === 'synced'
                        ? '#1B8A4A'
                        : expense.syncStatus === 'syncing'
                          ? Brand.primary
                          : '#C47F00',
                  }}>
                  {syncGlyph(expense.syncStatus)}
                </Text>
                {downloadable ? (
                  <Pressable
                    onPress={() => void downloadReceipt(expense)}
                    disabled={downloadingReceiptId === expense.id}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Download receipt"
                    style={({ pressed }) => [
                      styles.receiptDownloadBtn,
                      pressed && styles.receiptDownloadBtnPressed,
                    ]}>
                    <Text style={styles.receiptDownloadIcon}>
                      {downloadingReceiptId === expense.id ? '…' : '↓'}
                    </Text>
                  </Pressable>
                ) : !locked ? (
                  <Pressable
                    onPress={() => void reattachReceipt(expense)}
                    disabled={reattachingReceiptId === expense.id}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Re-attach receipt"
                    style={({ pressed }) => [
                      styles.receiptDownloadBtn,
                      pressed && styles.receiptDownloadBtnPressed,
                    ]}>
                    <Text style={styles.receiptDownloadIcon}>
                      {reattachingReceiptId === expense.id ? '…' : '↻'}
                    </Text>
                  </Pressable>
                ) : (
                  <View style={styles.receiptDownloadPlaceholder} />
                )}
              </View>
            );
          })
        )}
        </View>
      </ScrollView>

      <Modal
        visible={!!receiptViewer}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setReceiptViewer(null)}>
        <View style={[styles.modal, { backgroundColor: colors.background }]}>
          <View style={styles.modalHeader}>
            <Text style={[styles.modalTitle, { color: colors.text }]} numberOfLines={1}>
              {receiptViewer?.title ?? 'Receipt'}
            </Text>
            <Pressable onPress={() => setReceiptViewer(null)} hitSlop={12}>
              <Text style={{ color: Brand.primary, fontWeight: '700' }}>Close</Text>
            </Pressable>
          </View>
          {receiptViewer ? (
            <Image
              source={{ uri: receiptViewer.uri }}
              style={styles.modalImage}
              contentFit="contain"
            />
          ) : null}
          {receiptViewer ? (
            <Pressable
              onPress={() => void Linking.openURL(receiptViewer.uri)}
              style={styles.downloadBtn}>
              <Text style={styles.downloadText}>Open / Download</Text>
            </Pressable>
          ) : null}
        </View>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: Spacing.four,
    paddingBottom: Spacing.six,
    alignItems: 'center',
  },
  column: {
    maxWidth: Math.min(560, MaxContentWidth),
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  totalLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  total: {
    fontSize: 16,
    fontWeight: '500',
    marginTop: 4,
  },
  summary: {
    marginTop: Spacing.two,
    fontSize: 14,
  },
  addWrap: {
    marginTop: Spacing.four,
    marginBottom: Spacing.two,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: Spacing.four,
  },
  empty: {
    textAlign: 'center',
    fontSize: 15,
    paddingVertical: Spacing.five,
  },
  expenseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    gap: 6,
  },
  expenseMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 8,
  },
  expenseMainPressed: {
    opacity: 0.6,
  },
  dateCol: {
    width: 52,
  },
  dateText: {
    fontSize: 12,
    fontWeight: '600',
  },
  icon: {
    fontSize: 20,
    width: 28,
  },
  expenseMid: {
    flex: 1,
    paddingRight: 4,
  },
  expenseLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  amount: {
    fontSize: 13,
    fontWeight: '500',
    minWidth: 72,
    textAlign: 'right',
  },
  receiptBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  receiptBtnPlaceholder: {
    width: 32,
  },
  receiptIcon: {
    fontSize: 20,
  },
  receiptDownloadBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Brand.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  receiptDownloadBtnPressed: {
    backgroundColor: '#E8F0FA',
  },
  receiptDownloadIcon: {
    color: Brand.primary,
    fontSize: 19,
    fontWeight: '800',
    lineHeight: 21,
  },
  receiptDownloadPlaceholder: {
    width: 28,
  },
  modal: {
    flex: 1,
    paddingTop: Spacing.five,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
    marginBottom: Spacing.three,
  },
  modalTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    marginRight: Spacing.three,
  },
  modalImage: {
    flex: 1,
    width: '100%',
    backgroundColor: '#111',
  },
  downloadBtn: {
    margin: Spacing.four,
    backgroundColor: Brand.primary,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  downloadText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 16,
  },
});
