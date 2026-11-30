import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { Typography, Spacing, BorderRadius, alpha } from '../constants';
import { useTheme } from '../hooks/useTheme';
import { PressableScale, ProgressBar } from './ui';

export type TodayFilter = 'all' | 'pending' | 'done';

export interface TodayOverviewProps {
  done: number;
  total: number;
  filter: TodayFilter;
  onFilterChange: (filter: TodayFilter) => void;
}

/**
 * Today across every active habit, in one row: filter chips on the left —
 * each with its count, and a status dot matching the cards' Pending / Done
 * chips — and the day's progress on the right. Chips rather than a segmented
 * bar, so it does not read as a second set of tabs under Active / Completed.
 */
export const TodayOverview: React.FC<TodayOverviewProps> = ({
  done,
  total,
  filter,
  onFilterChange,
}) => {
  const { colors } = useTheme();
  const pending = total - done;
  const allDone = total > 0 && pending === 0;

  const options: { value: TodayFilter; label: string; count: number; dot?: string }[] = [
    { value: 'all', label: 'All', count: total },
    { value: 'pending', label: 'To do', count: pending, dot: colors.warning },
    { value: 'done', label: 'Done', count: done, dot: colors.success },
  ];

  return (
    <View style={styles.row}>
      <View style={styles.chips} accessibilityRole="tablist">
        {options.map((opt) => {
          const active = filter === opt.value;
          const fg = active ? colors.onPrimary : colors.textSecondary;
          return (
            <PressableScale
              key={opt.value}
              onPress={() => onFilterChange(opt.value)}
              scaleTo={0.95}
              style={[
                styles.chip,
                active
                  ? { backgroundColor: colors.primary, borderColor: colors.primary }
                  : { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`Show ${opt.label.toLowerCase()} habits, ${opt.count}`}
            >
              {opt.dot ? (
                <View
                  style={[
                    styles.dot,
                    {
                      backgroundColor: opt.dot,
                      borderColor: active ? colors.onPrimary : 'transparent',
                    },
                  ]}
                />
              ) : null}
              <Text style={[styles.label, { color: fg }]}>{opt.label}</Text>
              <View
                style={[
                  styles.badge,
                  {
                    backgroundColor: active ? alpha(colors.onPrimary, 0.22) : colors.surfaceVariant,
                  },
                ]}
              >
                <Text style={[styles.badgeText, { color: fg }]}>{opt.count}</Text>
              </View>
            </PressableScale>
          );
        })}
      </View>

      <View style={styles.progress} accessibilityLabel={`${done} of ${total} habits done today`}>
        <View style={styles.miniBar}>
          <ProgressBar
            value={total > 0 ? done / total : 0}
            color={allDone ? colors.success : colors.primary}
            height={4}
          />
        </View>
        <Text style={[styles.fraction, { color: allDone ? colors.success : colors.textSecondary }]}>
          {done}/{total}
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  chips: {
    flexDirection: 'row',
    gap: Spacing.xs + 2,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 32,
    paddingLeft: Spacing.sm + 4,
    paddingRight: 5,
    borderWidth: 1,
    borderRadius: BorderRadius.full,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1,
  },
  label: {
    ...Typography.labelMedium,
    fontWeight: '600',
  },
  badge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    ...Typography.labelMedium,
    fontWeight: '700',
  },
  progress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: Spacing.xs + 2,
  },
  miniBar: {
    flex: 1,
    maxWidth: 48,
  },
  fraction: {
    ...Typography.labelMedium,
    fontWeight: '700',
  },
});
