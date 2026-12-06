import { create } from 'zustand';
import dayjs from 'dayjs';
import {
  attendanceService,
  Activity,
  HabitReminder,
  NotesMap,
  NoteEntry,
  LogEntry,
  getTaskForDate,
  TaskHistoryMap,
  SequenceSkipsMap,
  SequenceDrop,
  SequenceDropsMap,
  SequenceTask,
  insertByDate,
  withLogValue,
} from '../features/attendance/attendanceService';
import {
  getBackfillEligibility,
  BackfillEligibility,
  isDayCorrectable,
} from '../features/attendance/backfill';
import {
  calculateCurrentStreak,
  calculateLongestStreak,
  calculateCurrentWeeklyStreak,
  calculateLongestWeeklyStreak,
  isWeeklyGoalMetThisWeek,
  getThisWeekLogCount,
} from '../utils/streakUtils';
import { todayStr, getCurrentTz } from '../utils/dateUtils';
import { setHapticsEnabled as applyHapticsPreference } from '../utils/haptics';
import { HabitMetric, combineValues } from '../features/metrics/metrics';

interface ActivityStats {
  currentStreak: number;
  longestStreak: number;
  isTodayLogged: boolean;
  /** 'day' for normal daily streaks, 'week' for weekly-goal activities */
  unit: 'day' | 'week';
  /** Only relevant in weekly mode: whether this week's goal is already met */
  isThisWeekGoalMet: boolean;
  /** Weekly goal value when in weekly mode, undefined otherwise */
  weeklyGoal?: number;
  /** Number of unique days logged in the current calendar week */
  thisWeekCount: number;
}

/** Everything a new habit can be created with. */
export interface ActivityInput {
  name: string;
  description?: string;
  requiresNote?: boolean;
  weeklyGoal?: number;
  taskSequence?: SequenceTask[];
  sequenceStartDate?: string;
  sequenceMode?: 'calendar' | 'log';
  timeBoundType?: 'before' | 'after' | 'between' | null;
  timeBoundStartTime?: string | null;
  timeBoundEndTime?: string | null;
  activityType?: 'goal' | 'endless';
  streakGoal?: number;
  reminders?: HabitReminder[];
  /** Clearing it keeps a copy as `previousMetric`; the logged values stay either way. */
  metric?: HabitMetric | null;
}

/**
 * A partial update to an existing habit. Undefined fields are left alone. To
 * clear one: `weeklyGoal: 0`, an empty `taskSequence` or `reminders`, and
 * `null` for the time bound fields and `metric`. The activity type and streak
 * goal are fixed once a habit exists.
 */
export type ActivityChanges = Partial<Omit<ActivityInput, 'activityType' | 'streakGoal'>>;

interface AttendanceState {
  activities: Activity[];
  logs: Record<string, LogEntry[]>;
  notes: NotesMap;
  taskHistory: TaskHistoryMap;
  sequenceSkips: SequenceSkipsMap;
  sequenceDrops: SequenceDropsMap;
  selectedActivityId: string | null;
  isLoading: boolean;
  /**
   * True once `hydrate` has loaded stored data. Unlike `isLoading`, which is
   * also false before hydration starts, this can't be mistaken for "loaded,
   * and there's nothing here".
   */
  hasHydrated: boolean;
  isConfettiEnabled: boolean;
  isHideExtraDaysEnabled: boolean;
  isHapticsEnabled: boolean;

  // Actions
  hydrate: () => Promise<void>;
  createActivity: (input: ActivityInput) => Promise<void>;
  editActivity: (id: string, changes: ActivityChanges) => Promise<void>;
  deleteActivity: (id: string) => Promise<void>;
  /** Bulk delete. One persistence pass, so selecting ten habits is one write. */
  deleteActivities: (ids: string[]) => Promise<void>;
  selectActivity: (id: string) => void;
  completeActivity: (id: string) => Promise<void>;
  /** Bulk complete. Same single-pass guarantee as `deleteActivities`. */
  completeActivities: (ids: string[]) => Promise<void>;
  /**
   * Bulk restore: clears `completedAt` so finished habits go back to the active
   * list. Every logged day is kept, so the streak picks up where it left off.
   */
  restoreActivities: (ids: string[]) => Promise<void>;
  setConfettiEnabled: (enabled: boolean) => Promise<void>;
  setHideExtraDaysEnabled: (enabled: boolean) => Promise<void>;
  setHapticsEnabled: (enabled: boolean) => Promise<void>;
  /** `value` is the day's metric value in base units, when the habit tracks one. */
  logToday: (activityId: string, note?: string, value?: number) => Promise<void>;
  /**
   * Logs a past day the user actually completed but forgot to record.
   * Rejects (returning false) unless `getBackfillEligibility` allows it and a
   * reason was written — the rules live in `features/attendance/backfill.ts`.
   */
  logMissedDay: (
    activityId: string,
    dateStr: string,
    reason: string,
    value?: number,
  ) => Promise<boolean>;
  /**
   * Logs a "Mark done" tap from the alarm once the user has confirmed it in
   * the app. The entry carries the tap's own day, time and timezone, so a tap
   * confirmed after midnight still lands on the day it was made. Resolves false
   * if refused (habit gone or finished, or that day already logged).
   */
  logAlarmTap: (
    activityId: string,
    tap: { date: string; ts: string; tz?: string },
    note?: string,
    value?: number,
  ) => Promise<boolean>;
  /**
   * Takes back a log made by mistake — today or a day still inside the
   * correction window (`isDayCorrectable`). Resolves false if refused.
   */
  discardLog: (activityId: string, dateStr: string) => Promise<boolean>;
  /** Logs today AND marks the sequence task as skipped. Streak is maintained but sequence does not advance. */
  logTodayWithSequenceSkip: (activityId: string, note?: string, value?: number) => Promise<void>;
  /**
   * Drops today's sequence task out of the current cycle without doing it, so
   * the next session lands on the task after it. Deliberately independent of
   * logging: drop then log to record a different task today, or drop alone to
   * take the day off with the task gone.
   */
  dropSequenceTask: (activityId: string, note?: string) => Promise<void>;
  /** Removes the most recent drop made today. No-op if there isn't one. */
  undoSequenceDrop: (activityId: string) => Promise<void>;
  resetActivityData: (id: string) => Promise<void>;
  /**
   * Records a metric value on a day that's already logged. `mode: 'add'`
   * combines it with the day's value per the metric's rule (sum or latest);
   * `'set'` replaces it. A null value clears it.
   */
  setLogValue: (
    activityId: string,
    dateStr: string,
    value: number | null,
    mode?: 'add' | 'set',
  ) => Promise<void>;
  /** Appends a new note entry to the activity's journal for the given date. */
  appendNote: (activityId: string, dateStr: string, text: string) => Promise<void>;
  /** Edits the text of an existing note entry by index. The original timestamp is preserved. */
  editNote: (activityId: string, dateStr: string, index: number, text: string) => Promise<void>;
  /** Deletes a note entry by index. Only inside the correction window. */
  deleteNote: (activityId: string, dateStr: string, index: number) => Promise<void>;
  exportData: () => Promise<string>;
  importData: (jsonData: string) => Promise<boolean>;

  // Derived getters
  getActivityStats: (activityId: string) => ActivityStats;
  getNoteEntries: (activityId: string, dateStr: string) => NoteEntry[] | undefined;
  /** Whether a past day can still be fixed, and how much of the quota is left. */
  getBackfillEligibility: (activityId: string, dateStr: string) => BackfillEligibility;
  /** Whether a day's log and notes can still be changed — see `isDayCorrectable`. */
  isDayCorrectable: (activityId: string, dateStr: string) => boolean;
}

export { NoteEntry, getTaskForDate };
export type { LogEntry, SequenceSkipsMap, SequenceDrop, SequenceDropsMap, SequenceTask };

/**
 * Brings the rest of the state in line with an entry that was just written for
 * a day other than through `logToday` — a fixed missed day, or an alarm tap
 * confirmed later. The entry (and `note`, if any) must already be on disk;
 * this persists what follows from it and returns the slice to `set`.
 */
const settleNewEntry = async (
  state: AttendanceState,
  activityId: string,
  newEntry: LogEntry,
  note?: string,
): Promise<Pick<AttendanceState, 'logs' | 'notes' | 'taskHistory' | 'activities'>> => {
  const { logs, notes, taskHistory, activities, sequenceSkips, sequenceDrops } = state;
  const dateStr = newEntry.date;
  const activity = activities.find((a) => a.id === activityId);

  // Keep the in-memory list ascending, the same way the service did on disk.
  const updatedEntries = insertByDate(logs[activityId] ?? [], newEntry);
  const updatedLogs = { ...logs, [activityId]: updatedEntries };

  // Lock in the task for that day, exactly as logging it live would have. In
  // 'log' mode this shifts the *upcoming* task by one step, which is correct:
  // a session that happened is a session the sequence should have advanced on.
  const updatedTaskHistory = { ...taskHistory };
  if (activity?.taskSequence && activity.taskSequence.length > 0) {
    const task = getTaskForDate(activity, dateStr, {
      logs: updatedEntries.map((e) => e.date),
      postponed: sequenceSkips[activityId] ?? [],
      dropped: (sequenceDrops[activityId] ?? []).map((d) => d.date),
    });
    if (task) {
      updatedTaskHistory[activityId] = { ...updatedTaskHistory[activityId], [dateStr]: task };
      await attendanceService.saveTaskHistory(updatedTaskHistory);
    }
  }

  // The note was stored as an ordinary one, so mirror it like appendNote does.
  let updatedNotes = notes;
  if (note) {
    const existing = notes[activityId]?.[dateStr] ?? [];
    updatedNotes = {
      ...notes,
      [activityId]: {
        ...notes[activityId],
        [dateStr]: [...existing, { text: note, time: dayjs().toISOString(), tz: getCurrentTz() }],
      },
    };
  }

  // A late entry can be the one that completes a goal — it stands for work
  // that was actually done, so it settles the goal the same as any other log.
  let updatedActivities = activities;
  if (activity && activity.activityType === 'goal' && activity.streakGoal) {
    const logDates = updatedEntries.map((e) => e.date);
    const newStreak = activity.weeklyGoal
      ? calculateCurrentWeeklyStreak(logDates, activity.weeklyGoal)
      : calculateCurrentStreak(logDates);
    if (newStreak >= activity.streakGoal) {
      updatedActivities = activities.map((a) =>
        a.id === activityId ? { ...a, completedAt: Date.now() } : a,
      );
      await attendanceService.saveActivities(updatedActivities);
    }
  }

  return {
    logs: updatedLogs,
    notes: updatedNotes,
    taskHistory: updatedTaskHistory,
    activities: updatedActivities,
  };
};

export const useAttendanceStore = create<AttendanceState>((set, get) => ({
  activities: [],
  logs: {},
  notes: {},
  taskHistory: {},
  sequenceSkips: {},
  sequenceDrops: {},
  selectedActivityId: null,
  isLoading: false,
  hasHydrated: false,
  isConfettiEnabled: true,
  isHideExtraDaysEnabled: true,
  isHapticsEnabled: true,

  hydrate: async () => {
    set({ isLoading: true });
    const activities = await attendanceService.getActivities();
    const logs = await attendanceService.getLogs();
    const notes = await attendanceService.getNotes();
    const taskHistory = await attendanceService.getTaskHistory();
    const sequenceSkips = await attendanceService.getSequenceSkips();
    const sequenceDrops = await attendanceService.getSequenceDrops();

    // Load confetti setting (default to true)
    try {
      const { default: AsyncStorage } = await import('@react-native-async-storage/async-storage');
      const { StorageKeys } = await import('../constants/storage');
      const confettiStr = await AsyncStorage.getItem(StorageKeys.CONFETTI);
      const isConfettiEnabled = confettiStr ? JSON.parse(confettiStr) : true;

      const hideExtraDaysStr = await AsyncStorage.getItem(StorageKeys.HIDE_EXTRA_DAYS);
      const isHideExtraDaysEnabled = hideExtraDaysStr ? JSON.parse(hideExtraDaysStr) : true;

      const hapticsStr = await AsyncStorage.getItem(StorageKeys.HAPTICS);
      const isHapticsEnabled = hapticsStr ? JSON.parse(hapticsStr) : true;
      // The haptics util is called from plain callbacks, so it keeps its own
      // mirror of this flag rather than subscribing to the store.
      applyHapticsPreference(isHapticsEnabled);

      set({
        activities,
        logs,
        notes,
        taskHistory,
        sequenceSkips,
        sequenceDrops,
        isConfettiEnabled,
        isHideExtraDaysEnabled,
        isHapticsEnabled,
        isLoading: false,
        hasHydrated: true,
      });
    } catch {
      set({
        activities,
        logs,
        notes,
        taskHistory,
        sequenceSkips,
        sequenceDrops,
        isConfettiEnabled: true,
        isHideExtraDaysEnabled: true,
        isHapticsEnabled: true,
        isLoading: false,
        hasHydrated: true,
      });
    }
  },

  createActivity: async ({
    name,
    description,
    requiresNote,
    weeklyGoal,
    taskSequence,
    sequenceStartDate,
    sequenceMode,
    timeBoundType,
    timeBoundStartTime,
    timeBoundEndTime,
    activityType,
    streakGoal,
    reminders,
    metric,
  }) => {
    const { activities } = get();
    const newActivity: Activity = {
      id: Date.now().toString() + Math.random().toString(36).substring(2, 9),
      name,
      createdAt: Date.now(),
      requiresNote: requiresNote ?? false,
      ...(description && description.trim() ? { description: description.trim() } : {}),
      activityType: activityType ?? 'endless',
      ...(activityType === 'goal' && streakGoal && streakGoal > 0 ? { streakGoal } : {}),
      ...(weeklyGoal !== undefined && weeklyGoal > 0 ? { weeklyGoal } : {}),
      ...(taskSequence && taskSequence.length > 0 ? { taskSequence } : {}),
      ...(sequenceStartDate ? { sequenceStartDate } : {}),
      ...(sequenceMode ? { sequenceMode } : {}),
      ...(timeBoundType ? { timeBoundType } : {}),
      ...(timeBoundStartTime ? { timeBoundStartTime } : {}),
      ...(timeBoundEndTime ? { timeBoundEndTime } : {}),
      ...(reminders && reminders.length > 0 ? { reminders } : {}),
      ...(metric ? { metric } : {}),
    };

    const updatedActivities = [...activities, newActivity];
    await attendanceService.saveActivities(updatedActivities);
    set({ activities: updatedActivities });
  },

  editActivity: async (
    id,
    {
      name,
      description,
      requiresNote,
      weeklyGoal,
      taskSequence,
      sequenceStartDate,
      sequenceMode,
      timeBoundType,
      timeBoundStartTime,
      timeBoundEndTime,
      reminders,
      metric,
    },
  ) => {
    const { activities } = get();
    const updatedActivities = activities.map((a) => {
      if (a.id !== id) return a;
      const updated = { ...a };
      if (name !== undefined) updated.name = name;
      if (description !== undefined) {
        const trimmed = description.trim();
        if (trimmed) {
          updated.description = trimmed;
        } else {
          delete updated.description;
        }
      }
      if (requiresNote !== undefined) updated.requiresNote = requiresNote;
      // weeklyGoal=0 means "remove weekly mode"; undefined means "don't change"
      if (weeklyGoal !== undefined) {
        if (weeklyGoal > 0) {
          updated.weeklyGoal = weeklyGoal;
        } else {
          delete updated.weeklyGoal;
        }
      }
      // taskSequence: empty array means "remove sequence"
      if (taskSequence !== undefined) {
        if (taskSequence.length > 0) {
          updated.taskSequence = taskSequence;
        } else {
          delete updated.taskSequence;
          delete updated.sequenceStartDate;
          delete updated.sequenceMode;
        }
      }
      if (sequenceStartDate !== undefined) updated.sequenceStartDate = sequenceStartDate;
      if (sequenceMode !== undefined) updated.sequenceMode = sequenceMode;

      if (timeBoundType !== undefined) {
        if (timeBoundType !== null) {
          updated.timeBoundType = timeBoundType;
        } else {
          delete updated.timeBoundType;
          delete updated.timeBoundStartTime;
          delete updated.timeBoundEndTime;
        }
      }
      if (timeBoundStartTime !== undefined) {
        if (timeBoundStartTime !== null) {
          updated.timeBoundStartTime = timeBoundStartTime;
        } else {
          delete updated.timeBoundStartTime;
        }
      }
      if (timeBoundEndTime !== undefined) {
        if (timeBoundEndTime !== null) {
          updated.timeBoundEndTime = timeBoundEndTime;
        } else {
          delete updated.timeBoundEndTime;
        }
      }
      if (reminders !== undefined) {
        if (reminders.length > 0) {
          updated.reminders = reminders;
        } else {
          delete updated.reminders;
        }
      }
      if (metric !== undefined) {
        if (metric !== null) {
          updated.metric = metric;
          delete updated.previousMetric;
        } else if (updated.metric) {
          updated.previousMetric = updated.metric;
          delete updated.metric;
        }
      }

      return updated;
    });
    set({ activities: updatedActivities });
    await attendanceService.saveActivities(updatedActivities);
  },

  deleteActivity: async (id: string) => {
    await get().deleteActivities([id]);
  },

  deleteActivities: async (ids: string[]) => {
    if (ids.length === 0) return;
    const doomed = new Set(ids);
    const {
      activities,
      logs,
      notes,
      taskHistory,
      sequenceSkips,
      sequenceDrops,
      selectedActivityId,
    } = get();

    // Every per-activity map is keyed the same way, so one helper drops all of
    // the doomed ids from each of them in a single copy.
    const without = <T>(map: Record<string, T>): Record<string, T> => {
      const next = { ...map };
      for (const id of doomed) delete next[id];
      return next;
    };

    const updatedActivities = activities.filter((a) => !doomed.has(a.id));
    const updatedLogs = without(logs);
    const updatedNotes = without(notes);
    const updatedTaskHistory = without(taskHistory);
    const updatedSequenceSkips = without(sequenceSkips);
    const updatedSequenceDrops = without(sequenceDrops);

    await attendanceService.saveActivities(updatedActivities);
    await attendanceService.saveLogs(updatedLogs);
    await attendanceService.saveNotes(updatedNotes);
    await attendanceService.saveTaskHistory(updatedTaskHistory);
    await attendanceService.saveSequenceSkips(updatedSequenceSkips);
    await attendanceService.saveSequenceDrops(updatedSequenceDrops);

    set({
      activities: updatedActivities,
      logs: updatedLogs,
      notes: updatedNotes,
      taskHistory: updatedTaskHistory,
      sequenceSkips: updatedSequenceSkips,
      sequenceDrops: updatedSequenceDrops,
      selectedActivityId:
        selectedActivityId && doomed.has(selectedActivityId) ? null : selectedActivityId,
    });
  },

  selectActivity: (id: string) => {
    set({ selectedActivityId: id });
  },

  completeActivity: async (id: string) => {
    await get().completeActivities([id]);
  },

  completeActivities: async (ids: string[]) => {
    if (ids.length === 0) return;
    const target = new Set(ids);
    const completedAt = Date.now();
    const { activities } = get();
    const updatedActivities = activities.map((a) =>
      target.has(a.id) && !a.completedAt ? { ...a, completedAt } : a,
    );
    await attendanceService.saveActivities(updatedActivities);
    set({ activities: updatedActivities });
  },

  restoreActivities: async (ids: string[]) => {
    if (ids.length === 0) return;
    const target = new Set(ids);
    const { activities } = get();
    const updatedActivities = activities.map((a) =>
      target.has(a.id) && a.completedAt ? { ...a, completedAt: undefined } : a,
    );
    await attendanceService.saveActivities(updatedActivities);
    set({ activities: updatedActivities });
  },

  setConfettiEnabled: async (enabled: boolean) => {
    try {
      const { default: AsyncStorage } = await import('@react-native-async-storage/async-storage');
      const { StorageKeys } = await import('../constants/storage');
      await AsyncStorage.setItem(StorageKeys.CONFETTI, JSON.stringify(enabled));
    } catch {}
    set({ isConfettiEnabled: enabled });
  },

  setHideExtraDaysEnabled: async (enabled: boolean) => {
    try {
      const { default: AsyncStorage } = await import('@react-native-async-storage/async-storage');
      const { StorageKeys } = await import('../constants/storage');
      await AsyncStorage.setItem(StorageKeys.HIDE_EXTRA_DAYS, JSON.stringify(enabled));
    } catch {}
    set({ isHideExtraDaysEnabled: enabled });
  },

  setHapticsEnabled: async (enabled: boolean) => {
    // Mirror into the util first, so the confirming tap of *this* toggle is
    // already silenced (or audible) when it fires.
    applyHapticsPreference(enabled);
    try {
      const { default: AsyncStorage } = await import('@react-native-async-storage/async-storage');
      const { StorageKeys } = await import('../constants/storage');
      await AsyncStorage.setItem(StorageKeys.HAPTICS, JSON.stringify(enabled));
    } catch {}
    set({ isHapticsEnabled: enabled });
  },

  logToday: async (activityId: string, note?: string, value?: number) => {
    const { logs, notes, taskHistory, activities, sequenceSkips, sequenceDrops } = get();
    const today = todayStr();
    const activityLogs = logs[activityId] || [];
    if (activityLogs.some((entry) => entry.date === today)) return;

    set({ isLoading: true });
    await attendanceService.logToday(activityId, note, value);

    const updatedLogs = { ...logs };
    updatedLogs[activityId] = [
      ...activityLogs,
      {
        ts: dayjs().toISOString(),
        date: today,
        tz: getCurrentTz(),
        ...(value !== undefined ? { value } : {}),
      },
    ];

    // Compute and lock in the task history for this specific day
    const updatedTaskHistory = { ...taskHistory };
    const activity = activities.find((a) => a.id === activityId);
    if (activity && activity.taskSequence && activity.taskSequence.length > 0) {
      // getTaskForDate expects plain YYYY-MM-DD date strings
      const task = getTaskForDate(activity, today, {
        logs: updatedLogs[activityId].map((e) => e.date),
        postponed: sequenceSkips[activityId] ?? [],
        dropped: (sequenceDrops[activityId] ?? []).map((d) => d.date),
      });
      if (task) {
        if (!updatedTaskHistory[activityId]) updatedTaskHistory[activityId] = {};
        updatedTaskHistory[activityId] = {
          ...updatedTaskHistory[activityId],
          [today]: task,
        };
        await attendanceService.saveTaskHistory(updatedTaskHistory);
      }
    }

    // Update local notes map if a note was provided
    let updatedNotes = notes;
    if (note && note.trim()) {
      updatedNotes = { ...notes };
      if (!updatedNotes[activityId]) updatedNotes[activityId] = {};
      updatedNotes[activityId] = {
        ...updatedNotes[activityId],
        [today]: [{ text: note.trim(), time: dayjs().toISOString(), tz: getCurrentTz() }],
      };
    }

    // Auto-complete goal-based activities when streakGoal is reached
    let updatedActivities = activities;
    const freshActivity = activities.find((a) => a.id === activityId);
    if (
      freshActivity &&
      freshActivity.activityType === 'goal' &&
      freshActivity.streakGoal &&
      !freshActivity.completedAt
    ) {
      const { calculateCurrentStreak, calculateCurrentWeeklyStreak } =
        await import('../utils/streakUtils');
      const logDates = updatedLogs[activityId].map((e) => e.date);
      const newStreak = freshActivity.weeklyGoal
        ? calculateCurrentWeeklyStreak(logDates, freshActivity.weeklyGoal)
        : calculateCurrentStreak(logDates);
      if (newStreak >= freshActivity.streakGoal) {
        updatedActivities = activities.map((a) =>
          a.id === activityId ? { ...a, completedAt: Date.now() } : a,
        );
        await attendanceService.saveActivities(updatedActivities);
      }
    }

    set({
      logs: updatedLogs,
      notes: updatedNotes,
      taskHistory: updatedTaskHistory,
      activities: updatedActivities,
      isLoading: false,
    });
  },

  logMissedDay: async (activityId: string, dateStr: string, reason: string, value?: number) => {
    const { logs, activities } = get();
    const trimmedReason = reason.trim();
    if (!trimmedReason) return false;

    const activity = activities.find((a) => a.id === activityId);
    const entries = logs[activityId] ?? [];
    // Re-check here rather than trusting the screen: the quota can be spent in
    // another tab, and midnight can pass while the sheet sits open.
    if (!getBackfillEligibility(activity, entries, dateStr).allowed) return false;

    set({ isLoading: true });
    const newEntry = await attendanceService.logPastDate(activityId, dateStr, trimmedReason, value);
    if (!newEntry) {
      set({ isLoading: false });
      return false;
    }

    set({
      ...(await settleNewEntry(get(), activityId, newEntry, trimmedReason)),
      isLoading: false,
    });
    return true;
  },

  logAlarmTap: async (activityId, tap, note, value) => {
    const { activities, logs } = get();
    const activity = activities.find((a) => a.id === activityId);
    if (!activity || activity.completedAt) return false;
    if ((logs[activityId] ?? []).some((entry) => entry.date === tap.date)) return false;
    const trimmedNote = note?.trim() || undefined;

    // Stamped with the tap, not with now: the habit was done when the alarm
    // was answered, however long the phone then sat locked.
    const newEntry: LogEntry = {
      ts: tap.ts,
      date: tap.date,
      ...(tap.tz ? { tz: tap.tz } : {}),
      ...(value !== undefined ? { value } : {}),
    };

    set({ isLoading: true });
    if (!(await attendanceService.insertLog(activityId, newEntry))) {
      set({ isLoading: false });
      return false;
    }
    if (trimmedNote) await attendanceService.appendNote(activityId, tap.date, trimmedNote);

    set({ ...(await settleNewEntry(get(), activityId, newEntry, trimmedNote)), isLoading: false });
    return true;
  },

  discardLog: async (activityId: string, dateStr: string) => {
    const { logs, taskHistory, sequenceSkips, activities } = get();
    const activity = activities.find((a) => a.id === activityId);
    // Re-checked here for the same reason as logMissedDay: midnight can pass
    // while the sheet sits open.
    if (!isDayCorrectable(activity, dateStr)) return false;
    const entries = logs[activityId] ?? [];
    if (!entries.some((entry) => entry.date === dateStr)) return false;

    if (!(await attendanceService.discardLog(activityId, dateStr))) return false;

    const updatedTaskHistory = { ...taskHistory };
    if (updatedTaskHistory[activityId]?.[dateStr]) {
      updatedTaskHistory[activityId] = { ...updatedTaskHistory[activityId] };
      delete updatedTaskHistory[activityId][dateStr];
    }

    const updatedSkips = { ...sequenceSkips };
    if (updatedSkips[activityId]?.includes(dateStr)) {
      updatedSkips[activityId] = updatedSkips[activityId].filter((d) => d !== dateStr);
    }

    set({
      logs: { ...logs, [activityId]: entries.filter((entry) => entry.date !== dateStr) },
      taskHistory: updatedTaskHistory,
      sequenceSkips: updatedSkips,
    });
    return true;
  },

  logTodayWithSequenceSkip: async (activityId: string, note?: string, value?: number) => {
    const { logs, notes, sequenceSkips } = get();
    const today = todayStr();
    const activityLogs = logs[activityId] || [];
    if (activityLogs.some((entry) => entry.date === today)) return;

    set({ isLoading: true });

    // Perform the normal log (saves to AsyncStorage)
    await attendanceService.logToday(activityId, note, value);

    const updatedLogs = { ...logs };
    updatedLogs[activityId] = [
      ...activityLogs,
      {
        ts: dayjs().toISOString(),
        date: today,
        tz: getCurrentTz(),
        ...(value !== undefined ? { value } : {}),
      },
    ];

    // Record the sequence skip
    const updatedSkips = { ...sequenceSkips };
    const activitySkips = updatedSkips[activityId] ? [...updatedSkips[activityId]] : [];
    if (!activitySkips.includes(today)) {
      activitySkips.push(today);
    }
    updatedSkips[activityId] = activitySkips;
    await attendanceService.saveSequenceSkips(updatedSkips);

    // Update local notes map if a note was provided
    let updatedNotes = notes;
    if (note && note.trim()) {
      updatedNotes = { ...notes };
      if (!updatedNotes[activityId]) updatedNotes[activityId] = {};
      updatedNotes[activityId] = {
        ...updatedNotes[activityId],
        [today]: [{ text: note.trim(), time: dayjs().toISOString(), tz: getCurrentTz() }],
      };
    }

    set({ logs: updatedLogs, notes: updatedNotes, sequenceSkips: updatedSkips, isLoading: false });
  },

  dropSequenceTask: async (activityId: string, note?: string) => {
    const { logs, activities, sequenceSkips, sequenceDrops } = get();
    const activity = activities.find((a) => a.id === activityId);
    if (!activity || !activity.taskSequence?.length || activity.completedAt) return;

    const today = todayStr();
    // Dropping after logging would skip the *next* task rather than today's,
    // which is never what the button appears to promise.
    if ((logs[activityId] ?? []).some((entry) => entry.date === today)) return;

    const activityDrops = sequenceDrops[activityId] ?? [];
    const droppedTask = getTaskForDate(activity, today, {
      logs: (logs[activityId] ?? []).map((e) => e.date),
      postponed: sequenceSkips[activityId] ?? [],
      dropped: activityDrops.map((d) => d.date),
    });

    const drop: SequenceDrop = {
      date: today,
      ts: dayjs().toISOString(),
      tz: getCurrentTz(),
      ...(droppedTask ? { task: droppedTask } : {}),
      ...(note && note.trim() ? { note: note.trim() } : {}),
    };

    const updatedDrops = { ...sequenceDrops, [activityId]: [...activityDrops, drop] };
    await attendanceService.saveSequenceDrops(updatedDrops);
    set({ sequenceDrops: updatedDrops });
  },

  undoSequenceDrop: async (activityId: string) => {
    const { logs, sequenceDrops } = get();
    const activityDrops = sequenceDrops[activityId] ?? [];
    const today = todayStr();

    // Once today is logged its task is locked into taskHistory. Putting the
    // drop back would shift every following day out from under that record.
    if ((logs[activityId] ?? []).some((entry) => entry.date === today)) return;

    // Only today's drops are undoable — rolling back an older one would
    // reshuffle every task logged since.
    const lastToday = activityDrops.map((d) => d.date).lastIndexOf(today);
    if (lastToday === -1) return;

    const remaining = activityDrops.filter((_, i) => i !== lastToday);
    const updatedDrops = { ...sequenceDrops };
    if (remaining.length > 0) {
      updatedDrops[activityId] = remaining;
    } else {
      delete updatedDrops[activityId];
    }
    await attendanceService.saveSequenceDrops(updatedDrops);
    set({ sequenceDrops: updatedDrops });
  },

  setLogValue: async (activityId, dateStr, value, mode = 'set') => {
    const { logs, activities } = get();
    const entries = logs[activityId];
    const entry = entries?.find((e) => e.date === dateStr);
    if (!entry) return;
    const metric = activities.find((a) => a.id === activityId)?.metric;

    const next =
      value !== null && mode === 'add' && metric
        ? combineValues(metric, entry.value, value)
        : value;

    await attendanceService.setLogValue(activityId, dateStr, next);
    const updatedEntries = entries.map((e) => (e.date === dateStr ? withLogValue(e, next) : e));
    set({ logs: { ...logs, [activityId]: updatedEntries } });
  },

  appendNote: async (activityId: string, dateStr: string, text: string) => {
    const { notes } = get();
    const trimmed = text.trim();
    if (!trimmed) return;

    await attendanceService.appendNote(activityId, dateStr, trimmed);

    const updatedNotes = { ...notes };
    if (!updatedNotes[activityId]) updatedNotes[activityId] = {};
    const existing = updatedNotes[activityId][dateStr] || [];
    updatedNotes[activityId] = {
      ...updatedNotes[activityId],
      [dateStr]: [...existing, { text: trimmed, time: dayjs().toISOString(), tz: getCurrentTz() }],
    };
    set({ notes: updatedNotes });
  },

  editNote: async (activityId: string, dateStr: string, index: number, text: string) => {
    const { notes, activities } = get();
    const trimmed = text.trim();
    if (!trimmed) return;
    if (
      !isDayCorrectable(
        activities.find((a) => a.id === activityId),
        dateStr,
      )
    )
      return;

    await attendanceService.editNote(activityId, dateStr, index, trimmed);

    const updatedNotes = { ...notes };
    const entries = updatedNotes[activityId]?.[dateStr];
    if (!entries || index < 0 || index >= entries.length) return;
    const updated = [...entries];
    updated[index] = { ...updated[index], text: trimmed };
    updatedNotes[activityId] = { ...updatedNotes[activityId], [dateStr]: updated };
    set({ notes: updatedNotes });
  },

  deleteNote: async (activityId: string, dateStr: string, index: number) => {
    const { notes, activities } = get();
    if (
      !isDayCorrectable(
        activities.find((a) => a.id === activityId),
        dateStr,
      )
    )
      return;
    const entries = notes[activityId]?.[dateStr];
    if (!entries || index < 0 || index >= entries.length) return;

    await attendanceService.deleteNote(activityId, dateStr, index);

    const remaining = entries.filter((_, i) => i !== index);
    const activityNotes = { ...notes[activityId] };
    if (remaining.length > 0) {
      activityNotes[dateStr] = remaining;
    } else {
      delete activityNotes[dateStr];
    }
    set({ notes: { ...notes, [activityId]: activityNotes } });
  },

  resetActivityData: async (id: string) => {
    const { logs, notes, taskHistory, sequenceSkips, sequenceDrops } = get();
    const updatedLogs = { ...logs };
    delete updatedLogs[id];
    await attendanceService.saveLogs(updatedLogs);

    const updatedNotes = { ...notes };
    delete updatedNotes[id];
    await attendanceService.saveNotes(updatedNotes);

    const updatedTaskHistory = { ...taskHistory };
    delete updatedTaskHistory[id];
    await attendanceService.saveTaskHistory(updatedTaskHistory);

    const updatedSequenceSkips = { ...sequenceSkips };
    delete updatedSequenceSkips[id];
    await attendanceService.saveSequenceSkips(updatedSequenceSkips);

    const updatedSequenceDrops = { ...sequenceDrops };
    delete updatedSequenceDrops[id];
    await attendanceService.saveSequenceDrops(updatedSequenceDrops);

    set({
      logs: updatedLogs,
      notes: updatedNotes,
      taskHistory: updatedTaskHistory,
      sequenceSkips: updatedSequenceSkips,
      sequenceDrops: updatedSequenceDrops,
    });
  },

  exportData: async () => {
    return await attendanceService.exportData();
  },

  importData: async (jsonData: string) => {
    const success = await attendanceService.importData(jsonData);
    if (success) {
      const activities = await attendanceService.getActivities();
      const logs = await attendanceService.getLogs();
      const notes = await attendanceService.getNotes();
      const taskHistory = await attendanceService.getTaskHistory();
      const sequenceSkips = await attendanceService.getSequenceSkips();
      const sequenceDrops = await attendanceService.getSequenceDrops();
      set({ activities, logs, notes, taskHistory, sequenceSkips, sequenceDrops });
    }
    return success;
  },

  getActivityStats: (activityId: string) => {
    const logEntries = get().logs[activityId] || [];
    const logs = logEntries.map((e) => e.date); // plain YYYY-MM-DD strings for streak utils
    const activity = get().activities.find((a) => a.id === activityId);
    const isTodayLogged = logEntries.some((e) => e.date === todayStr());

    if (activity?.weeklyGoal) {
      const goal = activity.weeklyGoal;
      return {
        currentStreak: calculateCurrentWeeklyStreak(logs, goal),
        longestStreak: calculateLongestWeeklyStreak(logs, goal),
        isTodayLogged,
        unit: 'week' as const,
        isThisWeekGoalMet: isWeeklyGoalMetThisWeek(logs, goal),
        weeklyGoal: goal,
        thisWeekCount: getThisWeekLogCount(logs),
      };
    }

    return {
      currentStreak: calculateCurrentStreak(logs),
      longestStreak: calculateLongestStreak(logs),
      isTodayLogged,
      unit: 'day' as const,
      isThisWeekGoalMet: false,
      thisWeekCount: 0,
    };
  },

  getNoteEntries: (activityId: string, dateStr: string) => {
    return get().notes[activityId]?.[dateStr];
  },

  getBackfillEligibility: (activityId: string, dateStr: string) => {
    const { activities, logs } = get();
    return getBackfillEligibility(
      activities.find((a) => a.id === activityId),
      logs[activityId] ?? [],
      dateStr,
    );
  },

  isDayCorrectable: (activityId: string, dateStr: string) => {
    return isDayCorrectable(
      get().activities.find((a) => a.id === activityId),
      dateStr,
    );
  },
}));
