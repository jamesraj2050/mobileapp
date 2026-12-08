import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Brand, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Props = {
  message: string;
  /** Soft failure / partial — show Try again. Omit for pure success copy. */
  showRetry?: boolean;
  onRetry?: () => void;
  retrying?: boolean;
};

/**
 * Non-blocking AI extract notice. Keeps the form open; never replaces fields with a dialog.
 */
export function ExtractionNotice({ message, showRetry, onRetry, retrying }: Props) {
  const colors = useTheme();

  return (
    <View
      style={[styles.wrap, { backgroundColor: colors.backgroundElement }]}
      accessibilityRole="text">
      <Text style={[styles.message, { color: colors.text }]}>{message}</Text>
      {showRetry && onRetry ? (
        <Pressable
          onPress={onRetry}
          disabled={retrying}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Try reading the receipt again"
          style={({ pressed }) => [
            styles.retry,
            { opacity: retrying ? 0.45 : pressed ? 0.7 : 1 },
          ]}>
          <Text style={styles.retryLabel}>{retrying ? 'Trying…' : 'Try again'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderRadius: 10,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
    marginBottom: Spacing.three,
    gap: Spacing.two,
  },
  message: {
    fontSize: 13,
    lineHeight: 18,
  },
  retry: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
  },
  retryLabel: {
    color: Brand.primary,
    fontSize: 14,
    fontWeight: '700',
  },
});
