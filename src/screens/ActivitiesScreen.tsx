import React, { useState, useMemo, useCallback } from 'react';
import {
  View,
  StyleSheet,
  Alert,
  ScrollView,
  StatusBar,
  BackHandler,
  RefreshControl,
} from 'react-native';
import { Text } from 'react-native-paper';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn, FadeInDown, FadeOut } from 'react-native-reanimated';
import { FontAwesome5 } from '@expo/vector-icons';
import dayjs from 'dayjs';
import { RootStackParamList } from '../navigation/AppNavigator';
import { useAttendanceStore, SequenceTask, ActivityInput } from '../store/attendanceStore';
import { HabitReminder } from '../features/attendance/attendanceService';
import { HabitMetric } from '../features/metrics/metrics';
import { Typography, Spacing, BorderRadius, ScreenPadding, stagger } from '../constants';
import { ActivityCard } from '../components/ActivityCard';
import { ActivityFormModal } from '../components/ActivityFormModal';
import { TodayOverview, TodayFilter } from '../components/TodayOverview';
import { useTheme } from '../hooks/useTheme';
import { todayStr, formatDisplayDate } from '../utils/dateUtils';
import { haptics } from '../utils/haptics';
import { getTimeWindowState, pendingUrgency } from '../utils/timeWindow';
import { useWindowClock } from '../hooks/useWindowClock';
import {
  EmptyState,
  IconButton,
  PressableScale,
  ScreenHeader,
  SelectionAction,
  SelectionActionBar,
} from '../components/ui';

type NavigationProp = NativeStackNavigationProp<RootStackParamList, 'Activities'>;

const TRAIL_DAYS = 7;

export const ActivitiesScreen: React.FC = () => {
  const navigation = useNavigation<NavigationProp>();
  const { colors, isDark, elevation } = useTheme();
  const insets = useSafeAreaInsets();

  const [isModalVisible, setIsModalVisible] = useState(false);
  const [todayFilter, setTodayFilter] = useState<TodayFilter>('all');
  /** Ids picked in multi-select mode. Non-empty ⇒ the list is in that mode. */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editingItemName, setEditingItemName] = useState<string>('');
  const [editingDescription, setEditingDescription] = useState<string>('');

  const {
    activities,
    logs,
    createActivity,
    editActivity,
    deleteActivities,
    completeActivities,
    selectActivity,
    getActivityStats,
    hydrate,
  } = useAttendanceStore();

  /**
   * Pull-to-refresh. Android can keep the app in memory overnight and bring it
   * back without a fresh start, so the list may still be showing yesterday.
   * A pull reloads everything from storage (picking up anything logged from a
   * reminder meanwhile) and re-renders against today's date.
   */
  const [refreshing, setRefreshing] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    haptics.light();
    try {
      await hydrate();
    } finally {
      setRefreshTick((t) => t + 1);
      setRefreshing(false);
    }
  }, [hydrate]);

  const [editingRequiresNote, setEditingRequiresNote] = useState<boolean>(false);
  const [editingWeeklyGoal, setEditingWeeklyGoal] = useState<number | undefined>(undefined);
  const [editingTaskSequence, setEditingTaskSequence] = useState<SequenceTask[]>([]);
  const [editingSequenceMode, setEditingSequenceMode] = useState<'calendar' | 'log' | undefined>(
    undefined,
  );
  const [editingTimeBoundType, setEditingTimeBoundType] = useState<
    'before' | 'after' | 'between' | undefined
  >(undefined);
  const [editingTimeBoundStartTime, setEditingTimeBoundStartTime] = useState<string | undefined>(
    undefined,
  );
  const [editingTimeBoundEndTime, setEditingTimeBoundEndTime] = useState<string | undefined>(
    undefined,
  );
  const [editingActivityType, setEditingActivityType] = useState<'goal' | 'endless' | undefined>(
    undefined,
  );
  const [editingStreakGoal, setEditingStreakGoal] = useState<number | undefined>(undefined);
  const [editingReminder, setEditingReminder] = useState<HabitReminder | undefined>(undefined);
  const [editingMetric, setEditingMetric] = useState<HabitMetric | undefined>(undefined);
  const [editingPreviousMetric, setEditingPreviousMetric] = useState<HabitMetric | undefined>(
    undefined,
  );

  // Split active vs completed
  const activeActivities = activities.filter((a) => !a.completedAt);
  // Re-ranks the list when a time window opens or closes — no polling.
  const now = useWindowClock(activeActivities, refreshTick);
  const completedCount = activities.filter((a) => !!a.completedAt).length;

  // Done for today means the same thing here as on each card: logged today, or
  // a weekly habit whose goal for the week is already met.
  const activeStats = new Map(activeActivities.map((a) => [a.id, getActivityStats(a.id)]));
  const isDoneToday = (id: string) => {
    const s = activeStats.get(id);
    return !!s && (s.isTodayLogged || (s.unit === 'week' && s.isThisWeekGoalMet));
  };
  const doneToday = activeActivities.filter((a) => isDoneToday(a.id)).length;

  // With many habits, what is still to do is what the user is looking for, so
  // pending habits come first, most urgent at the top: a window about to close,
  // then anything loggable now, then windows that open later, then ones that
  // closed today. Logged habits sink. Ties keep the user's own order.
  const pendingActivities = activeActivities
    .filter((a) => !isDoneToday(a.id))
    .map((a, i) => ({ a, i, key: pendingUrgency(getTimeWindowState(a, now)) }))
    .sort((x, y) => x.key[0] - y.key[0] || x.key[1].localeCompare(y.key[1]) || x.i - y.i)
    .map(({ a }) => a);
  const doneActivities = activeActivities.filter((a) => isDoneToday(a.id));
  const shownActiveActivities =
    todayFilter === 'all'
      ? [...pendingActivities, ...doneActivities]
      : todayFilter === 'pending'
        ? pendingActivities
        : doneActivities;

  const isSelecting = selectedIds.length > 0;
  const allSelected =
    shownActiveActivities.length > 0 && selectedIds.length === shownActiveActivities.length;

  /**
   * Last N days per activity, oldest → newest. Drives the trail on each card so
   * recent consistency is legible without opening the habit. Keyed on today's
   * date too: the screen re-renders past midnight (and on returning to the
   * foreground), and the trail must slide with it, or every dot reads a day late.
   */
  const trailEnd = todayStr();
  const trails = useMemo(() => {
    const today = dayjs(trailEnd);
    const window = Array.from({ length: TRAIL_DAYS }, (_, i) =>
      today.subtract(TRAIL_DAYS - 1 - i, 'day').format('YYYY-MM-DD'),
    );
    const map: Record<string, boolean[]> = {};
    for (const activity of activities) {
      const dates = new Set((logs[activity.id] ?? []).map((e) => e.date));
      map[activity.id] = window.map((d) => dates.has(d));
    }
    return map;
  }, [activities, logs, trailEnd]);

  const handleSaveActivity = (input: ActivityInput) => {
    if (editingItemId) {
      // Type and streak goal are fixed once a habit exists; editActivity ignores them.
      editActivity(editingItemId, input);
    } else {
      createActivity(input);
    }
    closeModal();
  };

  const openAddModal = () => {
    haptics.medium();
    setEditingItemId(null);
    setEditingItemName('');
    setEditingDescription('');
    setSelectedIds([]);
    setIsModalVisible(true);
  };

  const openEditModal = (id: string) => {
    const activity = activities.find((a) => a.id === id);
    if (!activity || activity.completedAt) return; // Completed habits are read-only
    setEditingItemId(id);
    setEditingItemName(activity.name);
    setEditingDescription(activity.description ?? '');
    setEditingRequiresNote(activity?.requiresNote ?? false);
    setEditingWeeklyGoal(activity?.weeklyGoal);
    setEditingTaskSequence(activity?.taskSequence ?? []);
    setEditingSequenceMode(activity?.sequenceMode);
    setEditingTimeBoundType(activity?.timeBoundType);
    setEditingTimeBoundStartTime(activity?.timeBoundStartTime);
    setEditingTimeBoundEndTime(activity?.timeBoundEndTime);
    setEditingActivityType(activity?.activityType);
    setEditingStreakGoal(activity?.streakGoal);
    setEditingReminder(activity.reminders?.[0]);
    setEditingMetric(activity.metric);
    setEditingPreviousMetric(activity.previousMetric);
    setSelectedIds([]);
    setIsModalVisible(true);
  };

  const closeModal = () => {
    setIsModalVisible(false);
    setEditingItemId(null);
    setEditingItemName('');
    setEditingDescription('');
    setEditingRequiresNote(false);
    setEditingWeeklyGoal(undefined);
    setEditingTaskSequence([]);
    setEditingSequenceMode(undefined);
    setEditingTimeBoundType(undefined);
    setEditingTimeBoundStartTime(undefined);
    setEditingTimeBoundEndTime(undefined);
    setEditingActivityType(undefined);
    setEditingStreakGoal(undefined);
    setEditingReminder(undefined);
    setEditingMetric(undefined);
    setEditingPreviousMetric(undefined);
  };

  const clearSelection = () => setSelectedIds([]);

  const toggleSelection = (id: string) => {
    haptics.selection();
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((existing) => existing !== id) : [...prev, id],
    );
  };

  /**
   * One tap does one thing, and which thing depends on the mode the list is
   * already in: open the habit normally, pick it while selecting. Nothing is
   * ever swallowed to dismiss a hidden control.
   */
  const handleSelectActivity = (id: string) => {
    if (isSelecting) {
      toggleSelection(id);
      return;
    }
    selectActivity(id);
    navigation.navigate('ActivityDetail');
  };

  /** Long press is the way in to selection mode. */
  const handleLongPress = (id: string) => {
    if (selectedIds.includes(id)) return; // already picked — leave it picked
    setSelectedIds((prev) => [...prev, id]);
  };

  const selectAll = () => setSelectedIds(shownActiveActivities.map((a) => a.id));

  /**
   * Android back clears the selection first, and only then leaves the app.
   *
   * Scoped to focus so it stops applying once a habit is opened, and registered
   * before any sheet's handler so an open sheet still wins.
   */
  useFocusEffect(
    useCallback(() => {
      const onBack = () => {
        if (isSelecting) {
          clearSelection();
          return true;
        }
        return false; // fall through to the default (leave the app)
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

  const confirmComplete = () => {
    const ids = [...selectedIds];
    const many = ids.length > 1;
    Alert.alert(
      many ? `Complete ${ids.length} habits` : 'Mark as completed',
      `${describeSelection()} will move to your completed list. You won't be able to log new check-ins, but every day you logged is preserved.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Complete',
          style: 'default',
          onPress: () => {
            haptics.success();
            completeActivities(ids);
            clearSelection();
          },
        },
      ],
    );
  };

  /**
   * Edit stays a single-habit action — the form is one habit's settings — so it
   * is offered but disabled while more than one is picked, rather than
   * disappearing and leaving the user wondering where it went.
   */
  const selectionActions: SelectionAction[] = [
    {
      icon: 'pen',
      label: 'Edit',
      tone: 'brand',
      disabled: selectedIds.length !== 1,
      onPress: () => openEditModal(selectedIds[0]),
    },
    { icon: 'trophy', label: 'Complete', onPress: confirmComplete },
    { icon: 'trash-alt', label: 'Delete', tone: 'danger', onPress: confirmDelete },
  ];

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: colors.background, paddingTop: insets.top + Spacing.md },
      ]}
    >
      <StatusBar
        barStyle={isDark ? 'light-content' : 'dark-content'}
        backgroundColor={colors.background}
      />

      <View style={[styles.gutter, styles.header]}>
        {isSelecting ? (
          /* Selection takes over the masthead, so the count and the way out are
             the first things in the user's eye line. */
          <Animated.View
            entering={FadeIn.duration(160)}
            exiting={FadeOut.duration(120)}
            style={styles.selectionHeader}
          >
            <IconButton
              icon="times"
              onPress={clearSelection}
              accessibilityLabel="Cancel selection"
            />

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
        ) : (
          <ScreenHeader
            eyebrow="Streaks"
            title="Your habits"
            subtitle={
              activeActivities.length === 0
                ? 'Add your first habit to get started'
                : `${formatDisplayDate(todayStr())} · ${
                    doneToday === activeActivities.length
                      ? 'all done'
                      : `${activeActivities.length - doneToday} left`
                  }`
            }
            action={
              <IconButton
                icon="cog"
                onPress={() => navigation.navigate('Settings')}
                accessibilityLabel="Open settings"
              />
            }
          />
        )}
      </View>

      {/* Today at a glance — the counts are also the list's filter. */}
      {activeActivities.length > 0 ? (
        <Animated.View
          entering={FadeInDown.delay(80).springify()}
          style={[styles.gutter, styles.overview]}
        >
          <TodayOverview
            done={doneToday}
            total={activeActivities.length}
            filter={todayFilter}
            onFilterChange={(f) => {
              haptics.selection();
              clearSelection();
              setTodayFilter(f);
            }}
          />
        </Animated.View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          {
            // Leave room for whichever floating control is on screen.
            paddingBottom: Spacing.xxxl + insets.bottom + (isSelecting ? 80 : 40),
          },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            // Picking habits is its own mode; a stray pull shouldn't reload under it.
            enabled={!isSelecting}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={colors.surface}
          />
        }
      >
        {activeActivities.length > 0 ? (
          <>
            {/*
              A plain map, not a FlatList. A FlatList is a ScrollView
              internally and clips its children to its own bounds — which sit
              inside the screen gutter, exactly flush with the card edges — so
              every card's shadow was sliced off down both sides. (Nesting a
              VirtualizedList inside a ScrollView also disables virtualization
              and warns, so it was buying nothing here.)
            */}
            {shownActiveActivities.length === 0 ? (
              <EmptyState
                icon={todayFilter === 'pending' ? 'check-circle' : 'hourglass-start'}
                title={todayFilter === 'pending' ? 'All done for today' : 'Nothing logged yet'}
                description={
                  todayFilter === 'pending'
                    ? 'Every habit is checked in. Come back tomorrow.'
                    : 'Habits you log today will show up here.'
                }
              />
            ) : null}
            {shownActiveActivities.map((item, index) => (
              <ActivityCard
                key={item.id}
                id={item.id}
                name={item.name}
                description={item.description}
                stats={activeStats.get(item.id) ?? getActivityStats(item.id)}
                index={index}
                recentDays={trails[item.id]}
                selectionMode={isSelecting}
                isSelected={selectedIds.includes(item.id)}
                onSelect={handleSelectActivity}
                onLongPress={handleLongPress}
              />
            ))}
            {!isSelecting ? (
              <Text style={[styles.hint, { color: colors.textDisabled }]}>
                Press and hold to select · tap to open
              </Text>
            ) : null}
          </>
        ) : (
          <EmptyState
            icon="seedling"
            title="No habits yet"
            description="Start with one small thing you can do every day. Consistency beats intensity."
            actionLabel="Add your first habit"
            onAction={openAddModal}
          />
        )}

        {/* Finished habits live on their own screen; this is the quiet way in. */}
        {completedCount > 0 && !isSelecting ? (
          <Animated.View
            entering={FadeInDown.delay(stagger(shownActiveActivities.length)).springify()}
          >
            <PressableScale
              onPress={() => navigation.navigate('CompletedActivities')}
              scaleTo={0.96}
              style={styles.completedLink}
              accessibilityRole="button"
              accessibilityLabel={`Completed habits, ${completedCount}`}
              accessibilityHint="Opens your finished habits."
            >
              <FontAwesome5 name="trophy" size={12} color={colors.warning} />
              <Text style={[styles.completedLinkLabel, { color: colors.textTertiary }]}>
                Completed · {completedCount}
              </Text>
              <FontAwesome5 name="chevron-right" size={10} color={colors.textDisabled} />
            </PressableScale>
          </Animated.View>
        ) : null}
      </ScrollView>

      {isSelecting ? (
        <SelectionActionBar actions={selectionActions} bottomInset={insets.bottom} />
      ) : (
        /* Extended FAB — a labelled action is far clearer than a bare plus */
        <Animated.View
          entering={FadeIn.duration(160)}
          exiting={FadeOut.duration(120)}
          style={[styles.fabWrapper, { bottom: Spacing.lg + insets.bottom }]}
        >
          <PressableScale
            onPress={openAddModal}
            haptic={false}
            scaleTo={0.94}
            style={[
              styles.fab,
              elevation.brandGlow(colors.primary),
              { backgroundColor: colors.primary },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Add a new habit"
          >
            <FontAwesome5 name="plus" size={14} color={colors.onPrimary} />
            <Text style={[styles.fabLabel, { color: colors.onPrimary }]}>New habit</Text>
          </PressableScale>
        </Animated.View>
      )}

      {/* Add/Edit Modal */}
      <ActivityFormModal
        visible={isModalVisible}
        editingItemId={editingItemId}
        initialName={editingItemName}
        initialDescription={editingDescription}
        initialRequiresNote={editingRequiresNote}
        initialWeeklyGoal={editingWeeklyGoal}
        initialTaskSequence={editingTaskSequence}
        initialSequenceMode={editingSequenceMode}
        initialTimeBoundType={editingTimeBoundType}
        initialTimeBoundStartTime={editingTimeBoundStartTime}
        initialTimeBoundEndTime={editingTimeBoundEndTime}
        initialActivityType={editingActivityType}
        initialStreakGoal={editingStreakGoal}
        initialReminder={editingReminder}
        initialMetric={editingMetric}
        previousMetric={editingPreviousMetric}
        metricKindLocked={
          !!editingItemId &&
          !!(editingMetric ?? editingPreviousMetric) &&
          (logs[editingItemId] ?? []).some((e) => e.value !== undefined)
        }
        onClose={closeModal}
        onSave={handleSaveActivity}
      />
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
  header: {
    // Both mastheads reserve the same block, so entering selection mode swaps
    // the content without shunting the list up and down.
    minHeight: 72,
    justifyContent: 'center',
  },
  selectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm + 2,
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
  overview: {
    marginTop: Spacing.sm + 2,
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
  completedLink: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    gap: Spacing.sm - 1,
    marginTop: Spacing.sm,
    paddingVertical: Spacing.sm + 2,
    paddingHorizontal: Spacing.md,
  },
  completedLinkLabel: {
    ...Typography.labelLarge,
    fontSize: 13,
  },
  fabWrapper: {
    position: 'absolute',
    right: ScreenPadding,
  },
  fab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md + 2,
    paddingVertical: Spacing.md - 2,
    borderRadius: BorderRadius.full,
  },
  fabLabel: {
    ...Typography.labelLarge,
    fontWeight: '700',
  },
});
