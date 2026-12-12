import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';

import { CurrencyPicker } from '@/components/currency-picker';
import { ExtractionNotice } from '@/components/extraction-notice';
import { FieldInput, FieldLabel, PrimaryButton, Screen } from '@/components/ui-kit';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/context/auth-context';
import { useTrips } from '@/context/trip-context';
import { useTheme } from '@/hooks/use-theme';
import { extractReceiptFields, isPdfMimeOrUri, normalizeReceiptMime } from '@/services/api';
import {
  currencySymbol,
  formatCurrency,
  preferredCurrency,
  resolveExpenseCurrency,
  type CurrencyCode,
} from '@/utils/currency';
import { extractionNeedsRetry, toFriendlyExtractHint } from '@/utils/extraction-hint';

function paramString(value: string | string[] | undefined): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return '';
}

export default function ReceiptConfirmScreen() {
  const params = useLocalSearchParams<{
    id: string;
    uri: string;
    mimeType?: string;
    name?: string;
  }>();
  const id = paramString(params.id);
  const uri = paramString(params.uri);
  const mimeType = paramString(params.mimeType);
  const fileName = paramString(params.name) || 'receipt';
  const router = useRouter();
  const colors = useTheme();
  const { session } = useAuth();
  const { saveReceiptExpense } = useTrips();
  const profileCurrency = preferredCurrency(session?.user?.defaultCurrency);

  const isPdf = isPdfMimeOrUri(mimeType, uri);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<CurrencyCode | ''>(
    () => resolveExpenseCurrency(null, profileCurrency) ?? ''
  );
  const [detectedAmount, setDetectedAmount] = useState<number | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractHint, setExtractHint] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const extractGeneration = useRef(0);

  useEffect(() => {
    if (!uri) return;
    const generation = ++extractGeneration.current;
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled || generation !== extractGeneration.current) return;
      setExtracting(true);
      setExtractHint(null);
    });

    (async () => {
      try {
        const extraction = await extractReceiptFields({
          localUri: uri,
          mimeType: normalizeReceiptMime(mimeType, uri),
        });
        if (cancelled || generation !== extractGeneration.current) return;
        if (extraction.amount != null) {
          const nextCurrency = resolveExpenseCurrency(extraction.currency, profileCurrency);
          setDetectedAmount(extraction.amount);
          setAmount(extraction.amount.toFixed(2));
          if (nextCurrency) setCurrency(nextCurrency);
          let hint = `Suggested ${formatCurrency(extraction.amount, nextCurrency ?? '')} — edit if needed.`;
          if (isPdf) {
            hint +=
              ' Cloud backup needs a photo of the page (PDFs stay on this device only).';
          }
          setExtractHint(hint);
        } else {
          setCurrency(resolveExpenseCurrency(null, profileCurrency) ?? '');
          setExtractHint(
            "We couldn't read this receipt automatically. Please fill in the details."
          );
        }
      } catch (error) {
        if (!cancelled && generation === extractGeneration.current) {
          // Keep amount if the user already typed one — never wipe the form.
          setExtractHint(toFriendlyExtractHint(error));
        }
      } finally {
        if (!cancelled && generation === extractGeneration.current) {
          setExtracting(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [uri, mimeType, isPdf, retryToken, profileCurrency]);

  const onSave = async () => {
    if (!uri) {
      Alert.alert('Missing receipt', 'No receipt file to save.');
      return;
    }

    const parsed = Number(amount.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      Alert.alert('Amount required', 'Enter the amount (AI is only a suggestion).');
      return;
    }
    if (!currency) {
      Alert.alert('Currency required', 'Select the currency for this expense.');
      return;
    }

    setSaving(true);
    try {
      await saveReceiptExpense({
        tripId: id,
        localUri: uri,
        amount: Math.round(parsed * 100) / 100,
        currency,
        detectedAmount,
      });
      router.replace(`/trip/${id}`);
    } catch (e) {
      Alert.alert('Save failed', e instanceof Error ? e.message : 'Could not save expense locally.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Receipt captured ✓' }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <FieldLabel>Amount</FieldLabel>
        <View style={styles.amountRow}>
          <View style={styles.currencyField}>
            <CurrencyPicker value={currency} onChange={setCurrency} />
          </View>
          <View style={styles.amountField}>
            <FieldInput
              value={amount}
              onChangeText={setAmount}
              placeholder={extracting ? 'Detecting…' : `${currencySymbol(currency)}0.00`}
              keyboardType="decimal-pad"
              style={styles.amountInput}
              editable
            />
          </View>
        </View>
        {extracting ? (
          <Text style={[styles.hint, { color: colors.textSecondary }]}>
            Reading receipt with AI…
          </Text>
        ) : extractHint ? (
          <ExtractionNotice
            message={extractHint}
            showRetry={Boolean(uri) && extractionNeedsRetry(extractHint)}
            retrying={extracting}
            onRetry={() => setRetryToken((value) => value + 1)}
          />
        ) : (
          <Text style={[styles.hint, { color: colors.textSecondary }]}>
            Enter amount manually. You can save immediately.
          </Text>
        )}

        {uri ? (
          <View style={[styles.previewWrap, { backgroundColor: colors.backgroundElement }]}>
            <Text style={[styles.previewLabel, { color: colors.textSecondary }]}>
              Receipt Preview
            </Text>
            {isPdf ? (
              <View style={styles.pdfBox}>
                <Text style={[styles.pdfIcon, { color: colors.text }]}>PDF</Text>
                <Text style={[styles.pdfName, { color: colors.text }]} numberOfLines={2}>
                  {fileName}
                </Text>
              </View>
            ) : (
              <Image source={{ uri }} style={styles.preview} contentFit="contain" />
            )}
          </View>
        ) : null}

        <PrimaryButton
          label={saving ? 'SAVING…' : 'SAVE'}
          onPress={() => void onSave()}
          disabled={saving}
        />
        <Text style={[styles.footer, { color: colors.textSecondary }]}>
          Saves on this device instantly. Cloud sync runs in the background.
        </Text>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: Spacing.four,
    paddingBottom: Spacing.six,
  },
  amountRow: {
    flexDirection: 'row',
    gap: Spacing.two,
    alignItems: 'flex-start',
  },
  currencyField: {
    width: 110,
  },
  amountField: {
    flex: 1,
  },
  amountInput: {
    fontSize: 28,
    fontWeight: '700',
    paddingVertical: 16,
  },
  hint: {
    marginTop: -Spacing.two,
    marginBottom: Spacing.four,
    fontSize: 14,
  },
  previewWrap: {
    borderRadius: 12,
    padding: Spacing.three,
    marginBottom: Spacing.four,
  },
  previewLabel: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: Spacing.two,
  },
  preview: {
    width: '100%',
    height: 220,
    borderRadius: 8,
  },
  pdfBox: {
    minHeight: 120,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
  },
  pdfIcon: {
    fontSize: 28,
    fontWeight: '800',
  },
  pdfName: {
    fontSize: 13,
    textAlign: 'center',
    paddingHorizontal: Spacing.three,
  },
  footer: {
    marginTop: Spacing.three,
    fontSize: 13,
    textAlign: 'center',
  },
});
