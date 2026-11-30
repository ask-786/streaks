import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { FontAwesome5 } from '@expo/vector-icons';
import { Typography, Spacing, BorderRadius } from '../constants';
import { useTheme } from '../hooks/useTheme';
import { Card, PressableScale, ProgressBar } from './ui';

export type TodayFilter = 'all' | 'pending' | 'done';

export interface TodayOverviewProps {
  done: number;
  total: number;
  filter: TodayFilter;
  onFilterChange: (filter: TodayFilter) => void;
}

/**
 * One-glance summary of today across every active habit. The counts double as
 * filters, so with a long list the user can jump straight to what is left
 * instead of scrolling past habits that are already logged.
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
    <Card elevation="low" padding={Spacing.md}>
      <View style={styles.headerRow}>
        <Text style={[styles.eyebrow, { color: colors.textTertiary }]}>Today</Text>
        <Text style={[styles.summary, { color: colors.textPrimary }]}>
          {allDone ? 'All done' : `${pending} left`}
          <Text style={{ color: colors.textTertiary }}>
            {'  '}
            {done}/{total}
          </Text>
        </Text>
      </View>

      <ProgressBar
        value={total > 0 ? done / total : 0}
        color={allDone ? colors.success : colors.primary}
        height={6}
        style={styles.bar}
      />

      <View style={styles.filters} accessibilityRole="tablist">
        {options.map((opt) => {
          const active = filter === opt.value;
          return (
            <PressableScale
              key={opt.value}
              onPress={() => onFilterChange(opt.value)}
              scaleTo={0.95}
              style={[
                styles.filter,
                {
                  backgroundColor: active ? opt.muted : 'transparent',
                  borderColor: active ? opt.tint : colors.border,
                },
              ]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`Show ${opt.label.toLowerCase()} habits, ${opt.count}`}
            >
              <FontAwesome5
                name={opt.icon}
                size={10}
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
    </Card>
  );
};

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  eyebrow: {
    ...Typography.overline,
  },
  summary: {
    ...Typography.titleMedium,
    fontWeight: '700',
  },
  bar: {
    marginTop: Spacing.sm,
  },
  filters: {
    flexDirection: 'row',
    gap: Spacing.sm - 2,
    marginTop: Spacing.sm + 4,
  },
  filter: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: BorderRadius.full,
    paddingVertical: 6,
  },
  filterLabel: {
    ...Typography.labelMedium,
    fontWeight: '600',
  },
  filterCount: {
    ...Typography.labelMedium,
    fontWeight: '700',
  },
});
