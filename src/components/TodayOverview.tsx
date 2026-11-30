import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { FontAwesome5 } from '@expo/vector-icons';
import { Typography, Spacing, BorderRadius } from '../constants';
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
 * Compact summary of today across every active habit: one row of filters with
 * their counts, and a hairline of progress beneath. It sits above the list, so
 * it is kept to a single row to leave the scroll area for the habits.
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

  const options: {
    value: TodayFilter;
    label: string;
    count: number;
    icon: string;
    tint: string;
    muted: string;
  }[] = [
    {
      value: 'all',
      label: 'All',
      count: total,
      icon: 'list',
      tint: colors.primary,
      muted: colors.primaryMuted,
    },
    {
      value: 'pending',
      label: 'To do',
      count: pending,
      icon: 'circle-notch',
      tint: colors.warning,
      muted: colors.warningMuted,
    },
    {
      value: 'done',
      label: 'Done',
      count: done,
      icon: 'check',
      tint: colors.success,
      muted: colors.successMuted,
    },
  ];

  return (
    <View>
      <View
        style={[styles.filters, { backgroundColor: colors.surfaceVariant }]}
        accessibilityRole="tablist"
      >
        {options.map((opt) => {
          const active = filter === opt.value;
          return (
            <PressableScale
              key={opt.value}
              onPress={() => onFilterChange(opt.value)}
              scaleTo={0.95}
              style={[styles.filter, active ? { backgroundColor: opt.muted } : null]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`Show ${opt.label.toLowerCase()} habits, ${opt.count}`}
            >
              <FontAwesome5
                name={opt.icon}
                size={9}
                color={active ? opt.tint : colors.textTertiary}
              />
              <Text
                style={[styles.filterLabel, { color: active ? opt.tint : colors.textSecondary }]}
              >
                {opt.label}
              </Text>
              <Text
                style={[styles.filterCount, { color: active ? opt.tint : colors.textTertiary }]}
              >
                {opt.count}
              </Text>
            </PressableScale>
          );
        })}
      </View>

      <View style={styles.bar}>
        <ProgressBar
          value={total > 0 ? done / total : 0}
          color={allDone ? colors.success : colors.primary}
          height={3}
        />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  filters: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: BorderRadius.full,
  },
  filter: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderRadius: BorderRadius.full,
    paddingVertical: 5,
  },
  filterLabel: {
    ...Typography.labelMedium,
    fontWeight: '600',
  },
  filterCount: {
    ...Typography.labelMedium,
    fontWeight: '700',
  },
  bar: {
    marginTop: Spacing.xs + 2,
    paddingHorizontal: Spacing.sm,
  },
});
