import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  FieldInput,
  FieldLabel,
  PrimaryButton,
  SecondaryButton,
} from '@/components/ui-kit';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/context/auth-context';
import { useTheme } from '@/hooks/use-theme';

type Mode = 'login' | 'register';
type Step = 'details' | 'otp';

export function EmailAuthForm({
  initiallyExpanded = false,
  showCollapseControl = true,
}: {
  initiallyExpanded?: boolean;
  showCollapseControl?: boolean;
}) {
  const {
    signingIn,
    registerWithEmail,
    verifyEmailRegistration,
    signInWithEmailPassword,
    requestEmailLoginOtp,
    verifyEmailLoginOtp,
  } = useAuth();
  const colors = useTheme();
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [mode, setMode] = useState<Mode>('login');
  const [step, setStep] = useState<Step>('details');
  const [challengeId, setChallengeId] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [otp, setOtp] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const switchMode = (next: Mode) => {
    setMode(next);
    setStep('details');
    setChallengeId('');
    setOtp('');
    setLocalError(null);
  };

  const requestRegistrationCode = async () => {
    setLocalError(null);
    if (password !== confirmPassword) {
      setLocalError('Passwords do not match');
      return;
    }
    const challenge = await registerWithEmail({ name, email, password });
    if (challenge) {
      setChallengeId(challenge.challengeId);
      setStep('otp');
    }
  };

  const requestLoginCode = async () => {
    setLocalError(null);
    const challenge = await requestEmailLoginOtp(email);
    if (challenge) {
      setChallengeId(challenge.challengeId);
      setStep('otp');
    }
  };

  const verifyCode = async () => {
    setLocalError(null);
    if (mode === 'register') {
      await verifyEmailRegistration(challengeId, otp);
    } else {
      await verifyEmailLoginOtp(challengeId, otp);
    }
  };

  if (!expanded) {
    return (
      <SecondaryButton
        label="Continue with Email"
        onPress={() => setExpanded(true)}
        disabled={signingIn}
      />
    );
  }

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.backgroundElement,
          borderColor: colors.backgroundSelected,
        },
      ]}>
      <View style={styles.tabs}>
        <Tab
          label="Sign in"
          selected={mode === 'login'}
          onPress={() => switchMode('login')}
        />
        <Tab
          label="Register"
          selected={mode === 'register'}
          onPress={() => switchMode('register')}
        />
      </View>

      {step === 'otp' ? (
        <>
          <Text style={[styles.instructions, { color: colors.textSecondary }]}>
            Enter the six-digit code sent to {email.trim()}.
          </Text>
          <FieldLabel>Verification code</FieldLabel>
          <FieldInput
            value={otp}
            onChangeText={(value) => setOtp(value.replace(/\D/g, '').slice(0, 6))}
            placeholder="000000"
            keyboardType="number-pad"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            maxLength={6}
            editable={!signingIn}
          />
          {localError ? <ErrorText message={localError} /> : null}
          <PrimaryButton
            label={signingIn ? 'VERIFYING…' : 'Verify and Sign In'}
            onPress={() => void verifyCode()}
            disabled={signingIn || otp.length !== 6}
          />
          <SecondaryButton
            label={mode === 'login' ? 'Use Password Instead' : 'Start Again'}
            onPress={() => {
              setStep('details');
              setChallengeId('');
              setOtp('');
            }}
            disabled={signingIn}
          />
        </>
      ) : (
        <>
          {mode === 'register' ? (
            <>
              <FieldLabel>Name</FieldLabel>
              <FieldInput
                value={name}
                onChangeText={setName}
                placeholder="Your name"
                autoComplete="name"
                textContentType="name"
                editable={!signingIn}
              />
            </>
          ) : null}
          <FieldLabel>Email</FieldLabel>
          <FieldInput
            value={email}
            onChangeText={setEmail}
            placeholder="you@example.com"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            textContentType="emailAddress"
            editable={!signingIn}
          />
          <FieldLabel>Password</FieldLabel>
          <PasswordField
            value={password}
            onChangeText={setPassword}
            placeholder="Password"
            visible={showPassword}
            onToggleVisible={() => setShowPassword((value) => !value)}
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
            textContentType={mode === 'register' ? 'newPassword' : 'password'}
            editable={!signingIn}
          />
          {mode === 'register' ? (
            <>
              <FieldLabel>Confirm password</FieldLabel>
              <PasswordField
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                placeholder="Enter password again"
                visible={showConfirmPassword}
                onToggleVisible={() => setShowConfirmPassword((value) => !value)}
                autoComplete="new-password"
                textContentType="newPassword"
                editable={!signingIn}
              />
            </>
          ) : null}
          {localError ? <ErrorText message={localError} /> : null}
          {mode === 'register' ? (
            <PrimaryButton
              label={signingIn ? 'SENDING CODE…' : 'Register and Verify Email'}
              onPress={() => void requestRegistrationCode()}
              disabled={
                signingIn || name.trim().length < 2 || !email.trim() || !password || !confirmPassword
              }
            />
          ) : (
            <>
              <PrimaryButton
                label={signingIn ? 'SIGNING IN…' : 'Sign In with Password'}
                onPress={() => void signInWithEmailPassword(email, password)}
                disabled={signingIn || !email.trim() || !password}
              />
              <SecondaryButton
                label={signingIn ? 'SENDING CODE…' : 'Email Me a Login Code'}
                onPress={() => void requestLoginCode()}
                disabled={signingIn || !email.trim()}
              />
            </>
          )}
        </>
      )}

      {showCollapseControl ? (
        <Pressable onPress={() => setExpanded(false)} disabled={signingIn}>
          <Text style={[styles.close, { color: colors.textSecondary }]}>Close email options</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function PasswordField({
  value,
  onChangeText,
  placeholder,
  visible,
  onToggleVisible,
  autoComplete,
  textContentType,
  editable,
}: {
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  visible: boolean;
  onToggleVisible: () => void;
  autoComplete: 'new-password' | 'current-password';
  textContentType: 'newPassword' | 'password';
  editable: boolean;
}) {
  const colors = useTheme();
  return (
    <View style={styles.passwordWrap}>
      <FieldInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        secureTextEntry={!visible}
        autoCapitalize="none"
        autoComplete={autoComplete}
        textContentType={textContentType}
        editable={editable}
        style={styles.passwordInput}
      />
      <Pressable
        onPress={onToggleVisible}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={visible ? 'Hide password' : 'Show password'}
        style={styles.passwordToggle}>
        <Text style={[styles.passwordToggleText, { color: colors.text }]}>
          {visible ? 'Hide' : 'Show'}
        </Text>
      </Pressable>
    </View>
  );
}

function Tab({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const colors = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={[
        styles.tab,
        selected && { borderBottomColor: colors.text },
      ]}
      accessibilityRole="tab"
      accessibilityState={{ selected }}>
      <Text
        style={[
          styles.tabText,
          { color: selected ? colors.text : colors.textSecondary },
        ]}>
        {label}
      </Text>
    </Pressable>
  );
}

function ErrorText({ message }: { message: string }) {
  return <Text style={styles.error}>{message}</Text>;
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 14,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  tabs: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginBottom: Spacing.two,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
    paddingVertical: Spacing.two,
  },
  tabText: {
    fontSize: 15,
    fontWeight: '600',
  },
  instructions: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: Spacing.two,
  },
  passwordWrap: {
    position: 'relative',
    justifyContent: 'center',
  },
  passwordInput: {
    paddingRight: 64,
  },
  passwordToggle: {
    position: 'absolute',
    right: 12,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  passwordToggleText: {
    fontSize: 14,
    fontWeight: '700',
  },
  error: {
    color: '#B00020',
    fontSize: 14,
    marginBottom: Spacing.two,
  },
  close: {
    textAlign: 'center',
    fontSize: 13,
    paddingTop: Spacing.one,
  },
});
