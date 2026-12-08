import { useEffect, useState } from 'react';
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

type Step = 'email' | 'otp';

export function EmailAuthForm({
  initiallyExpanded = false,
  showCollapseControl = true,
}: {
  initiallyExpanded?: boolean;
  showCollapseControl?: boolean;
}) {
  const { signingIn, requestEmailLoginOtp, verifyEmailLoginOtp } = useAuth();
  const colors = useTheme();
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [step, setStep] = useState<Step>('email');
  const [challengeId, setChallengeId] = useState('');
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  const requestCode = async () => {
    setLocalError(null);
    const challenge = await requestEmailLoginOtp(email);
    if (challenge) {
      setChallengeId(challenge.challengeId);
      setStep('otp');
      setOtp('');
      setResendIn(60);
    }
  };

  const verifyCode = async () => {
    setLocalError(null);
    await verifyEmailLoginOtp(challengeId, otp);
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
            label={signingIn ? 'VERIFYING…' : 'Verify and continue'}
            onPress={() => void verifyCode()}
            disabled={signingIn || otp.length !== 6}
          />
          <SecondaryButton
            label={
              signingIn
                ? 'SENDING…'
                : resendIn > 0
                  ? `Resend code (${resendIn}s)`
                  : 'Resend code'
            }
            onPress={() => void requestCode()}
            disabled={signingIn || resendIn > 0}
          />
          <SecondaryButton
            label="Use a different email"
            onPress={() => {
              setStep('email');
              setChallengeId('');
              setOtp('');
              setLocalError(null);
            }}
            disabled={signingIn}
          />
        </>
      ) : (
        <>
          <Text style={[styles.instructions, { color: colors.textSecondary }]}>
            Enter your email. We will send a one-time code — no password needed. New emails
            create an account automatically.
          </Text>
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
          {localError ? <ErrorText message={localError} /> : null}
          <PrimaryButton
            label={signingIn ? 'SENDING CODE…' : 'Email me a code'}
            onPress={() => void requestCode()}
            disabled={signingIn || !email.trim()}
          />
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
  instructions: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: Spacing.two,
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
