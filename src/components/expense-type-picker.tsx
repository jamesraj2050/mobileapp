import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Brand, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { ExpenseType } from '@/types/expense';

export type ExpenseTypeOption = {
  value: ExpenseType;
  label: string;
  icon: string;
};

type Props = {
  options: readonly ExpenseTypeOption[];
  value: ExpenseType | null;
  onChange: (value: ExpenseType) => void;
  /** Soften unselected chips while AI is reading. */
  dimUnselected?: boolean;
  /** Optional line under the header (e.g. Detecting type…). */
  statusHint?: string | null;
};

/**
 * Shared expense-type chip grid with an unmistakable selected state
 * and a "Selected: …" summary next to the section label.
 */
export function ExpenseTypePicker({
  options,
  value,
  onChange,
  dimUnselected,
  statusHint,
}: Props) {
  const colors = useTheme();
  const selectedOption = value ? options.find((option) => option.value === value) : undefined;

  return (
    <View style={styles.wrap}>
      <View style={styles.headerRow}>
        <Text style={[styles.sectionLabel, { color: colors.text }]}>SELECT TYPE</Text>
        {selectedOption ? (
          <Text
            style={[styles.selectedSummary, { color: Brand.primary }]}
            numberOfLines={1}
            accessibilityLabel={`Selected type ${selectedOption.label}`}>
            Selected: {selectedOption.icon} {selectedOption.label}
          </Text>
        ) : (
          <Text
            style={[styles.noneSelected, { color: colors.textSecondary }]}
            accessibilityLabel="No type selected">
            None selected
          </Text>
        )}
      </View>

      {statusHint ? (
        <Text style={[styles.statusHint, { color: colors.textSecondary }]}>{statusHint}</Text>
      ) : null}

      <View style={styles.typeGrid}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              onPress={() => onChange(option.value)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`${option.label}${selected ? ', selected' : ''}`}
              style={({ pressed }) => [
                styles.typeChip,
                selected
                  ? styles.typeChipSelected
                  : {
                      backgroundColor: colors.backgroundElement,
                      borderColor: colors.backgroundSelected,
                    },
                dimUnselected && !selected ? styles.typeChipDimmed : null,
                pressed && !selected ? styles.typeChipPressed : null,
              ]}>
              <Text style={[styles.typeIcon, selected && styles.typeIconSelected]}>
                {selected ? '✓ ' : ''}
                {option.icon}
              </Text>
              <Text
                style={[
                  styles.typeLabel,
                  selected ? styles.typeLabelSelected : { color: colors.text },
                ]}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginBottom: Spacing.two,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    marginBottom: Spacing.two,
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  selectedSummary: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'right',
  },
  noneSelected: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '500',
    textAlign: 'right',
  },
  statusHint: {
    fontSize: 13,
    marginBottom: Spacing.two,
  },
  typeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  typeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1.5,
  },
  typeChipSelected: {
    backgroundColor: Brand.primary,
    borderColor: Brand.primary,
  },
  typeChipDimmed: {
    opacity: 0.7,
  },
  typeChipPressed: {
    opacity: 0.85,
  },
  typeIcon: {
    fontSize: 14,
  },
  typeIconSelected: {
    color: '#ffffff',
  },
  typeLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  typeLabelSelected: {
    color: '#ffffff',
    fontWeight: '700',
  },
});
