import { Stack, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BrandStrip } from '@/components/brand-strip';
import { FieldInput, FieldLabel, PrimaryButton, Screen, SecondaryButton } from '@/components/ui-kit';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/auth-context';
import { useTheme } from '@/hooks/use-theme';
import { countryLabel, countryOptions } from '@/utils/countries';
import {
  SUPPORTED_CURRENCIES,
  currencyForRegion,
  detectedDeviceCurrency,
  supportedCurrency,
  type CurrencyCode,
} from '@/utils/currency';

export default function ProfileScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { session, ready, signingIn, error, updateProfile, deleteAccount, signOut } = useAuth();
  const countries = useMemo(() => countryOptions(), []);

  useEffect(() => {
    if (ready && !session) router.replace('/');
  }, [ready, router, session]);

  if (!ready || !session) {
    return (
      <Screen>
        <View style={styles.centered}>
          <ActivityIndicator />
        </View>
      </Screen>
    );
  }

  return (
    <ProfileForm
      key={session.user.id}
      initialName={session.user.name ?? ''}
      initialHomeCountry={session.user.homeCountry ?? ''}
      initialCurrency={supportedCurrency(session.user.defaultCurrency)}
      suggestedCurrency={detectedDeviceCurrency()}
      email={session.user.email ?? ''}
      countries={countries}
      signingIn={signingIn}
      error={error}
      updateProfile={updateProfile}
      deleteAccount={deleteAccount}
      signOut={signOut}
      onBack={() => router.back()}
      onHome={() => router.replace('/')}
      onSignedOut={() => router.replace('/')}
      topPad={Math.max(insets.top, Spacing.three)}
    />
  );
}

function ProfileForm({
  initialName,
  initialHomeCountry,
  initialCurrency,
  suggestedCurrency,
  email,
  countries,
  signingIn,
  error,
  updateProfile,
  deleteAccount,
  signOut,
  onBack,
  onHome,
  onSignedOut,
  topPad,
}: {
  initialName: string;
  initialHomeCountry: string;
  initialCurrency: CurrencyCode | null;
  suggestedCurrency: CurrencyCode | null;
  email: string;
  countries: ReturnType<typeof countryOptions>;
  signingIn: boolean;
  error: string | null;
  updateProfile: ReturnType<typeof useAuth>['updateProfile'];
  deleteAccount: ReturnType<typeof useAuth>['deleteAccount'];
  signOut: ReturnType<typeof useAuth>['signOut'];
  onBack: () => void;
  onHome: () => void;
  onSignedOut: () => void;
  topPad: number;
}) {
  const colors = useTheme();
  const [name, setName] = useState(initialName);
  const [homeCountry, setHomeCountry] = useState(initialHomeCountry);
  const [defaultCurrency, setDefaultCurrency] = useState<CurrencyCode | ''>(
    initialCurrency ?? suggestedCurrency ?? ''
  );
  const [currencyConfirmed, setCurrencyConfirmed] = useState(Boolean(initialCurrency));
  const [saving, setSaving] = useState(false);
  const [countryOpen, setCountryOpen] = useState(false);
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const save = async () => {
    setLocalError(null);
    setSaving(true);
    const profile = await updateProfile({
      name: name.trim(),
      homeCountry: homeCountry || null,
      ...(currencyConfirmed && defaultCurrency ? { defaultCurrency } : {}),
    });
    setSaving(false);
    if (!profile) {
      setLocalError('Could not save profile');
      return;
    }
    if (Platform.OS === 'web') {
      globalThis.alert?.('Profile saved');
    } else {
      Alert.alert('Saved', 'Your profile was updated.');
    }
  };

  const confirmDelete = () => {
    const message =
      'Delete your account and all trips, tax receipts, and cloud files? This cannot be undone.';
    const run = async () => {
      const ok = await deleteAccount();
      if (ok) onSignedOut();
    };
    if (Platform.OS === 'web') {
      if (globalThis.confirm(message)) void run();
      return;
    }
    Alert.alert('Delete account?', message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void run() },
    ]);
  };

  const onPickCountry = (code: string) => {
    setHomeCountry(code);
    const mapped = currencyForRegion(code);
    if (mapped) {
      setDefaultCurrency(mapped);
      setCurrencyConfirmed(true);
    }
    setCountryOpen(false);
  };

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: topPad, paddingBottom: Spacing.six },
        ]}
        keyboardShouldPersistTaps="handled">
        <View style={styles.column}>
          <BrandStrip title="Profile" onBack={onBack} onHome={onHome} />
          <Text style={[styles.hint, { color: colors.textSecondary }]}>
            Default currency applies to new receipts. Existing amounts keep their own currency.
            {!currencyConfirmed
              ? ' A suggested currency is not saved until you choose one.'
              : ''}
          </Text>

          <FieldLabel>Name</FieldLabel>
          <FieldInput
            value={name}
            onChangeText={setName}
            placeholder="Your name"
            autoComplete="name"
            textContentType="name"
            editable={!signingIn && !saving}
          />

          <FieldLabel>Email</FieldLabel>
          <FieldInput value={email} editable={false} selectTextOnFocus={false} />

          <FieldLabel>Home country</FieldLabel>
          <Pressable
            onPress={() => setCountryOpen(true)}
            style={[
              styles.selector,
              { borderColor: colors.backgroundSelected, backgroundColor: colors.backgroundElement },
            ]}>
            <Text style={{ color: colors.text }}>{countryLabel(homeCountry || null)}</Text>
          </Pressable>

          <FieldLabel>Default currency</FieldLabel>
          <Pressable
            onPress={() => setCurrencyOpen(true)}
            style={[
              styles.selector,
              { borderColor: colors.backgroundSelected, backgroundColor: colors.backgroundElement },
            ]}>
            <Text style={{ color: colors.text }}>
              {defaultCurrency || 'Select currency'}
              {!currencyConfirmed && defaultCurrency ? ' (suggested)' : ''}
            </Text>
          </Pressable>

          {localError || error ? (
            <Text style={styles.error}>{localError || error}</Text>
          ) : null}

          <PrimaryButton
            label={saving || signingIn ? 'SAVING…' : 'Save profile'}
            onPress={() => void save()}
            disabled={saving || signingIn || name.trim().length < 1}
          />
          <SecondaryButton
            label="Log out"
            onPress={() => {
              void signOut().then(onSignedOut);
            }}
            disabled={signingIn || saving}
          />
          <Pressable onPress={confirmDelete} disabled={signingIn || saving} style={styles.delete}>
            <Text style={styles.deleteText}>Delete account</Text>
          </Pressable>
        </View>
      </ScrollView>

      <PickerModal
        visible={countryOpen}
        title="Home country"
        onClose={() => setCountryOpen(false)}
        data={countries}
        keyExtractor={(item) => item.code}
        labelExtractor={(item) => `${item.name} (${item.code})`}
        onSelect={(item) => onPickCountry(item.code)}
      />
      <PickerModal
        visible={currencyOpen}
        title="Default currency"
        onClose={() => setCurrencyOpen(false)}
        data={[...SUPPORTED_CURRENCIES]}
        keyExtractor={(item) => item}
        labelExtractor={(item) => item}
        onSelect={(item) => {
          setDefaultCurrency(item as CurrencyCode);
          setCurrencyConfirmed(true);
          setCurrencyOpen(false);
        }}
      />
    </Screen>
  );
}

function PickerModal<T>({
  visible,
  title,
  onClose,
  data,
  keyExtractor,
  labelExtractor,
  onSelect,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  data: T[];
  keyExtractor: (item: T) => string;
  labelExtractor: (item: T) => string;
  onSelect: (item: T) => void;
}) {
  const colors = useTheme();
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, { backgroundColor: colors.background }]}>
        <Text style={[styles.sheetTitle, { color: colors.text }]}>{title}</Text>
        <FlatList
          data={data}
          keyExtractor={keyExtractor}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => onSelect(item)}
              style={[styles.sheetRow, { borderBottomColor: colors.backgroundSelected }]}>
              <Text style={{ color: colors.text }}>{labelExtractor(item)}</Text>
            </Pressable>
          )}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: Spacing.four,
  },
  column: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    gap: Spacing.two,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: Spacing.two,
  },
  selector: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
    marginBottom: Spacing.three,
  },
  error: {
    color: '#B00020',
    marginBottom: Spacing.two,
  },
  delete: {
    alignItems: 'center',
    paddingVertical: Spacing.three,
  },
  deleteText: {
    color: '#B00020',
    fontWeight: '700',
    fontSize: 15,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  sheet: {
    maxHeight: '70%',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: Spacing.five,
  },
  sheetTitle: {
    fontSize: 18,
    fontWeight: '700',
    padding: Spacing.three,
  },
  sheetRow: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
