import React, { useState, useCallback, useEffect } from 'react';
import { View, StyleSheet, Alert, ScrollView, BackHandler } from 'react-native';
import { Text } from 'react-native-paper';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn, FadeInDown, FadeOut } from 'react-native-reanimated';
import { FontAwesome5 } from '@expo/vector-icons';
import dayjs from 'dayjs';
import { RootStackParamList } from '../navigation/AppNavigator';
import { useAttendanceStore } from '../store/attendanceStore';
import {
  Typography,
  Spacing,
  BorderRadius,
  LongPressDelay,
  ScreenPadding,
  stagger,
} from '../constants';
import { useTheme } from '../hooks/useTheme';
import { haptics } from '../utils/haptics';
import {
  Card,
  IconButton,
  PressableScale,
  SelectionAction,
  SelectionActionBar,
  SelectionCheck,
} from '../components/ui';

type NavigationProp = NativeStackNavigationProp<RootStackParamList, 'CompletedActivities'>;

/**
 * The archive of finished habits. Read-only apart from two bulk actions:
 * restore a habit to the active list, or delete it for good.
 */
export const CompletedActivitiesScreen: React.FC = () => {
  const navigation = useNavigation<NavigationProp>();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  /** Ids picked in multi-select mode. Non-empty ⇒ the list is in that mode. */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const { activities, deleteActivities, restoreActivities, selectActivity, getActivityStats } =
    useAttendanceStore();

  const completedActivities = activities.filter((a) => !!a.completedAt);
  const isSelecting = selectedIds.length > 0;
  const allSelected =
    completedActivities.length > 0 && selectedIds.length === completedActivities.length;

  // Once the last finished habit is restored or deleted there is nothing left
  // to show here, and the way back in has gone from the main list too.
  const isEmpty = completedActivities.length === 0;
  useEffect(() => {
    if (isEmpty && navigation.canGoBack()) navigation.goBack();
  }, [isEmpty, navigation]);

  const clearSelection = () => setSelectedIds([]);

  const toggleSelection = (id: string) => {
    haptics.selection();
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((existing) => existing !== id) : [...prev, id],
    );
  };

  const handleLongPress = (id: string) => {
    if (selectedIds.includes(id)) return; // already picked — leave it picked
    setSelectedIds((prev) => [...prev, id]);
  };

  const selectAll = () => setSelectedIds(completedActivities.map((a) => a.id));

  /**
   * Android back clears the selection first, and only then leaves the screen.
   * Scoped to focus so it stops applying once a habit is opened.
   */
  useFocusEffect(
    useCallback(() => {
      const onBack = () => {
        if (isSelecting) {
          setSelectedIds([]);
          return true;
        }
        return false; // fall through to the default (pop the screen)
      };
      const sub = BackHandler.addEventListener('hardwareBackPress', onBack);
      return () => sub.remove();
    }, [isSelecting]),
  );

  /** Names the current selection the way a sentence would. */
  const describeSelection = () => {
    if (selectedIds.length === 1) {
      const only = activities.find((a) => a.id === selectedIds[0]);
      return `"${only?.name ?? 'This habit'}"`;
    }
    return `${selectedIds.length} habits`;
  };

  const confirmDelete = () => {
    const ids = [...selectedIds];
    const many = ids.length > 1;
    Alert.alert(
      many ? `Delete ${ids.length} habits` : 'Delete habit',
      `${describeSelection()} and all of ${many ? 'their' : 'its'} logged days will be permanently removed. This can't be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            haptics.error(); // permanent removal — distinct from an ordinary tap
            deleteActivities(ids);
            clearSelection();
          },
        },
      ],
    );
  };

  const confirmRestore = () => {
    const ids = [...selectedIds];
    const many = ids.length > 1;
    Alert.alert(
      many ? `Restore ${ids.length} habits` : 'Restore habit',
      `${describeSelection()} will move back to your active habits. Every day you logged is kept, so you can pick up where you left off.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Restore',
          style: 'default',
          onPress: () => {
            haptics.success();
            restoreActivities(ids);
            clearSelection();
          },
        },
      ],
    );
  };

  const selectionActions: SelectionAction[] = [
    { icon: 'undo', label: 'Restore', tone: 'brand', onPress: confirmRestore },
    { icon: 'trash-alt', label: 'Delete', tone: 'danger', onPress: confirmDelete },
  ];

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {isSelecting ? (
        <Animated.View
          entering={FadeIn.duration(160)}
          exiting={FadeOut.duration(120)}
          style={[styles.gutter, styles.selectionHeader]}
        >
          <IconButton icon="times" onPress={clearSelection} accessibilityLabel="Cancel selection" />

          <View style={styles.selectionText}>
            <Text style={[styles.selectionCount, { color: colors.textPrimary }]}>
              {selectedIds.length} selected
            </Text>
            <Text style={[styles.selectionHint, { color: colors.textTertiary }]}>
              Tap habits to add or remove
            </Text>
          </View>

          <PressableScale
            onPress={allSelected ? clearSelection : selectAll}
            scaleTo={0.94}
            style={[styles.selectAll, { backgroundColor: colors.primaryMuted }]}
            accessibilityRole="button"
            accessibilityLabel={allSelected ? 'Deselect all habits' : 'Select all habits'}
          >
            <Text style={[styles.selectAllLabel, { color: colors.primary }]}>
              {allSelected ? 'Clear' : 'Select all'}
            </Text>
          </PressableScale>
        </Animated.View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Spacing.xxxl + insets.bottom + (isSelecting ? 80 : 0) },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {completedActivities.map((item, index) => {
          const stats = getActivityStats(item.id);
          const isSelected = selectedIds.includes(item.id);
          return (
            <Animated.View
              key={item.id}
              entering={FadeInDown.delay(stagger(index)).springify()}
              style={styles.completedWrapper}
            >
              <PressableScale
                onPress={() => {
                  if (isSelecting) {
                    toggleSelection(item.id);
                    return;
                  }
                  selectActivity(item.id);
                  navigation.navigate('ActivityDetail');
                }}
                onLongPress={() => handleLongPress(item.id)}
                delayLongPress={LongPressDelay}
                scaleTo={0.985}
                haptic={!isSelecting}
                accessibilityRole={isSelecting ? 'checkbox' : 'button'}
                accessibilityState={isSelecting ? { checked: isSelected } : undefined}
                accessibilityLabel={`${item.name}, completed`}
                accessibilityHint={
                  isSelecting
                    ? 'Double tap to select or deselect this habit.'
                    : 'Opens this habit. Long press to select habits to restore or delete.'
                }
              >
                <Card
                  elevation="low"
                  padding={Spacing.md}
                  style={
                    isSelected
                      ? {
                          borderColor: colors.primary,
                          borderWidth: 1.5,
                          backgroundColor: colors.primarySubtle,
                        }
                      : undefined
                  }
                >
                  <View style={styles.completedRow}>
                    {isSelecting ? (
                      <SelectionCheck selected={isSelected} />
                    ) : (
                      <View style={[styles.trophy, { backgroundColor: colors.warningMuted }]}>
                        <FontAwesome5 name="trophy" size={16} color={colors.warning} />
                      </View>
                    )}

                    <View style={styles.completedInfo}>
                      <Text
                        style={[styles.completedName, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {item.name}
                      </Text>
                      <Text
                        style={[styles.completedMeta, { color: colors.textTertiary }]}
                        numberOfLines={1}
                      >
                        Best {stats.longestStreak} {stats.unit === 'week' ? 'wks' : 'days'} ·
                        Finished {dayjs(item.completedAt).format('MMM D, YYYY')}
                      </Text>
                    </View>

                    {!isSelecting ? (
                      <FontAwesome5 name="chevron-right" size={12} color={colors.textDisabled} />
                    ) : null}
                  </View>
                </Card>
              </PressableScale>
            </Animated.View>
          );
        })}
        {!isSelecting && completedActivities.length > 0 ? (
          <Text style={[styles.hint, { color: colors.textDisabled }]}>
            Press and hold to select · tap to open
          </Text>
        ) : null}
      </ScrollView>

      {isSelecting ? (
        <SelectionActionBar actions={selectionActions} bottomInset={insets.bottom} />
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  gutter: {
    paddingHorizontal: ScreenPadding,
  },
  selectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm + 2,
    paddingTop: Spacing.sm,
  },
  selectionText: {
    flex: 1,
  },
  selectionCount: {
    ...Typography.titleLarge,
    fontWeight: '700',
  },
  selectionHint: {
    ...Typography.caption,
    marginTop: 2,
  },
  selectAll: {
    paddingHorizontal: Spacing.md - 2,
    paddingVertical: Spacing.sm + 2,
    borderRadius: BorderRadius.full,
  },
  selectAllLabel: {
    ...Typography.labelMedium,
    fontWeight: '700',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: ScreenPadding,
    paddingTop: Spacing.md,
  },
  hint: {
    ...Typography.caption,
    textAlign: 'center',
    marginTop: Spacing.md,
  },
  completedWrapper: {
    marginBottom: Spacing.sm + 2,
  },
  completedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md - 2,
  },
  trophy: {
    width: 42,
    height: 42,
    borderRadius: BorderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  completedInfo: {
    flex: 1,
    gap: 3,
  },
  completedName: {
    ...Typography.titleLarge,
    fontWeight: '700',
  },
  completedMeta: {
    ...Typography.caption,
  },
});
