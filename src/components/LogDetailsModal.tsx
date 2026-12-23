import React from 'react';
import {
  View,
  StyleSheet,
  Modal,
  Pressable,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Keyboard,
  BackHandler,
  Alert,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Text } from 'react-native-paper';
import Animated, {
  FadeIn,
  FadeInDown,
  SlideInDown,
  SlideOutDown,
  Easing,
} from 'react-native-reanimated';
import dayjs from 'dayjs';
import { Typography, Spacing, BorderRadius, alpha } from '../constants';
import { FontAwesome5, Ionicons, MaterialIcons } from '@expo/vector-icons';
import { useTheme } from '../hooks/useTheme';
import { NoteEntry, SequenceDrop, SequenceTask } from '../features/attendance/attendanceService';
import {
  BackfillEligibility,
  describeBackfillBlock,
  BACKFILL_QUOTA,
  BACKFILL_WINDOW_DAYS,
} from '../features/attendance/backfill';
import { formatTimeWithTz } from '../utils/dateUtils';
import { haptics } from '../utils/haptics';
import { SegmentedControl } from './ui';
import { MetricValueInput } from './MetricValueInput';
import {
  HabitMetric,
  METRIC_KINDS,
  emptyValueDraft,
  draftFromBase,
  formatMetricValue,
  isMetricRequired,
  metricTitle,
  parseValueDraft,
} from '../features/metrics/metrics';

export interface LogDetailsModalProps {
  visible: boolean;
  dateStr: string;
  timeData: { time: string; tzDisplay: string | null } | null;
  notes?: NoteEntry[];
  activityName?: string;
  dateKey?: string;
  isToday?: boolean;
  /** Whether this day has an actual log entry. False = tapped on an un-logged day. */
  isLogged?: boolean;
  /** Whether this activity has notes enabled (requiresNote). */
  requiresNote?: boolean;
  /** The task that was active on this logged day (computed by caller). */
  taskForDay?: SequenceTask | null;
  /** Whether the sequence task was postponed on this logged day. */
  isSequenceSkipped?: boolean;
  /** Tasks dropped out of the cycle on this day, logged or not. */
  droppedTasks?: SequenceDrop[];
  /** If today is unlogged and time-bound, whether the window is already passed or not yet open. */
  timeBoundKind?: 'too_early' | 'too_late';
  /** Whether the overall activity has been marked as completed (goal reached or manual). */
  isActivityCompleted?: boolean;
  /** Whether this day was logged after the fact rather than on the day itself. */
  isBackfilled?: boolean;
  /**
   * Whether this un-logged past day can still be fixed, and why not if it
   * can't. Omit to hide the fix affordance entirely.
   */
  backfill?: BackfillEligibility;
  /** Records this day as done, with the reason the user typed. Resolves false if refused. */
  onBackfill?: (reason: string, value?: number) => Promise<boolean>;
  /**
   * Logs today with its first note. Omit when today can't be logged right now
   * (already logged, or outside its time window). Resolves false if refused.
   */
  onLogToday?: (note: string, value?: number) => Promise<boolean>;
  /**
   * Whether this day is still inside the correction window — its log can be
   * discarded and its notes added, edited and deleted. See `isDayCorrectable`.
   */
  canCorrect?: boolean;
  /** Takes back this day's log. Resolves false if refused. */
  onDiscardLog?: () => Promise<boolean>;
  /** The habit's progress metric, if it tracks one. */
  metric?: HabitMetric;
  /** This day's metric value, in base units. */
  value?: number;
  /**
   * Saves a value on this (logged) day. `add` combines with the existing value
   * per the metric's rule; `set` replaces it, and a null value clears it.
   */
  onValueSave?: (value: number | null, mode: 'add' | 'set') => Promise<void>;
  /** Appends a new note entry for today. */
  onNoteAppend?: (text: string) => Promise<void>;
  /** Edits an existing note entry by index. */
  onNoteEdit?: (index: number, text: string) => Promise<void>;
  /** Deletes an existing note entry by index. */
  onNoteDelete?: (index: number) => Promise<void>;
  onClose: () => void;
}

export const LogDetailsModal: React.FC<LogDetailsModalProps> = ({
  visible,
  dateStr,
  timeData,
  notes,
  activityName,
  isToday = false,
  isLogged = true,
  requiresNote = false,
  taskForDay,
  isSequenceSkipped = false,
  droppedTasks = [],
  timeBoundKind,
  isActivityCompleted = false,
  isBackfilled = false,
  backfill,
  onBackfill,
  onLogToday,
  canCorrect = false,
  onDiscardLog,
  metric,
  value,
  onValueSave,
  onNoteAppend,
  onNoteEdit,
  onNoteDelete,
  onClose,
}) => {
  const { colors } = useTheme();

  /**
   * What the stacked text sheet is currently for. `fix` writes the mandatory
   * reason for a missed day rather than an ordinary note — same input, very
   * different consequence, so the two are distinct modes rather than a flag.
   */
  type DraftMode =
    { kind: 'add' } | { kind: 'edit'; index: number } | { kind: 'fix' } | { kind: 'value' };

  const [draftMode, setDraftMode] = React.useState<DraftMode | null>(null);
  const [draftNote, setDraftNote] = React.useState('');
  const [valueDraft, setValueDraft] = React.useState(emptyValueDraft);
  /** Whether the value sheet adds to the day's value or replaces it. */
  const [valueMode, setValueMode] = React.useState<'add' | 'set'>('set');
  /** Whether a new note also logs the day. Only meaningful while `canLogWithNote`. */
  const [noteIntent, setNoteIntent] = React.useState<'note' | 'log'>('note');
  const [isSaving, setIsSaving] = React.useState(false);
  const [copiedIndex, setCopiedIndex] = React.useState<number | null>(null);
  const inputRef = React.useRef<TextInput>(null);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const noteModalVisible = draftMode !== null;
  const isEditMode = draftMode?.kind === 'edit';
  const isFixMode = draftMode?.kind === 'fix';
  const isValueMode = draftMode?.kind === 'value';
  /**
   * The first note on an un-logged day often means the habit was done, so that
   * note offers to log the day too. A past day goes through the same fix rules
   * (and quota) as "I actually did this", with the note as its reason.
   */
  const canLogWithNote =
    draftMode?.kind === 'add' &&
    !isLogged &&
    !notes?.length &&
    (isToday ? !!onLogToday : !!backfill?.allowed && !!onBackfill);
  const isLoggingWithNote = canLogWithNote && noteIntent === 'log';
  /** Adding only differs from replacing for summed metrics on a day that has a value. */
  const canAddToValue = metric?.combine === 'sum' && value !== undefined;

  const parsedValue = metric ? parseValueDraft(metric, valueDraft) : null;
  const isValueEntryOk = (() => {
    if (!parsedValue) return true;
    if (parsedValue.state === 'ok') return true;
    if (parsedValue.state === 'invalid') return false;
    // Empty: fine when the metric is optional, except that adding nothing is no edit.
    if (isValueMode && valueMode === 'add') return false;
    return !isMetricRequired(metric);
  })();
  const canSaveDraft = isValueMode
    ? isValueEntryOk
    : isFixMode || isLoggingWithNote
      ? !!draftNote.trim() && isValueEntryOk
      : !!draftNote.trim();

  // Close note modal state when the main modal closes
  React.useEffect(() => {
    if (!visible) {
      setDraftMode(null);
      setDraftNote('');
    }
  }, [visible]);

  // Handle hardware back button since we removed Modal
  React.useEffect(() => {
    if (visible || noteModalVisible) {
      const backAction = () => {
        if (noteModalVisible) {
          handleCloseNoteModal();
        } else {
          onClose();
        }
        return true; // prevent default behavior
      };
      const backHandler = BackHandler.addEventListener('hardwareBackPress', backAction);
      return () => backHandler.remove();
    }
  }, [visible, noteModalVisible, onClose]);

  const openAdd = () => {
    haptics.medium();
    setDraftNote('');
    setValueDraft(emptyValueDraft());
    setNoteIntent('note');
    setDraftMode({ kind: 'add' });
  };

  const openEdit = (index: number) => {
    haptics.medium();
    setDraftNote(notes?.[index]?.text ?? '');
    setDraftMode({ kind: 'edit', index });
  };

  const openFix = () => {
    haptics.medium();
    setDraftNote('');
    setValueDraft(emptyValueDraft());
    setDraftMode({ kind: 'fix' });
  };

  const openValue = () => {
    if (!metric) return;
    haptics.medium();
    // A summed day with a value starts on "add more" — the common case is a
    // second session. Otherwise the field opens on the value to correct it.
    const adding = metric.combine === 'sum' && value !== undefined;
    setValueMode(adding ? 'add' : 'set');
    setValueDraft(adding ? emptyValueDraft() : draftFromBase(metric, value));
    setDraftMode({ kind: 'value' });
  };

  const switchValueMode = (mode: 'add' | 'set') => {
    if (!metric) return;
    setValueMode(mode);
    setValueDraft(mode === 'add' ? emptyValueDraft() : draftFromBase(metric, value));
  };

  const handleSave = async () => {
    const trimmed = draftNote.trim();
    if (!draftMode || !canSaveDraft) return haptics.warning();
    const enteredValue = parsedValue?.state === 'ok' ? parsedValue.value : undefined;
    setIsSaving(true);
    try {
      if (draftMode.kind === 'value') {
        await onValueSave?.(enteredValue ?? null, valueMode);
      } else if (draftMode.kind === 'fix') {
        // A refusal here means the rules changed under the sheet — the quota
        // ran out elsewhere, or midnight pushed the day out of the window.
        // Closing puts the reason why back in front of the user.
        const done = await onBackfill?.(trimmed, enteredValue);
        if (!done) {
          haptics.error();
          Keyboard.dismiss();
          setDraftMode(null);
          setDraftNote('');
          return;
        }
      } else if (draftMode.kind === 'edit') {
        await onNoteEdit?.(draftMode.index, trimmed);
      } else if (isLoggingWithNote) {
        const done = await (isToday ? onLogToday : onBackfill)?.(trimmed, enteredValue);
        if (!done) {
          // The day stopped being loggable while the sheet was open. Keep the
          // text on screen so it can still be saved as a plain note.
          haptics.error();
          setNoteIntent('note');
          Alert.alert(
            "This day can't be logged",
            'It can no longer be logged, but you can still save your note.',
          );
          return;
        }
      } else {
        await onNoteAppend?.(trimmed);
      }
      haptics.success();
      Keyboard.dismiss();
      setDraftMode(null);
      setDraftNote('');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCloseNoteModal = () => {
    haptics.light();
    Keyboard.dismiss();
    setDraftMode(null);
    setDraftNote('');
  };

  const confirmDeleteNote = (index: number) => {
    if (!onNoteDelete) return;
    haptics.warning();
    Alert.alert('Delete note?', 'This note will be removed from the day.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          await onNoteDelete(index);
          haptics.success();
        },
      },
    ]);
  };

  const confirmDiscardLog = () => {
    if (!onDiscardLog) return;
    haptics.warning();
    Alert.alert(
      'Discard this log?',
      isBackfilled
        ? 'The day goes back to missed, and the fix returns to your quota. Notes are kept.'
        : 'The day goes back to not logged and your streak is recounted. Notes are kept.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Discard',
          style: 'destructive',
          onPress: async () => {
            const done = await onDiscardLog();
            if (done) haptics.success();
            else haptics.error();
          },
        },
      ],
    );
  };

  const handleCopy = async (text: string, index: number) => {
    await Clipboard.setStringAsync(text);
    haptics.success();
    setCopiedIndex(index);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedIndex(null), 1500);
  };

  // Notes stay open for as long as the day itself does — today and the
  // correction window behind it, and never once the habit is finished.
  const canAddNote = canCorrect && !!onNoteAppend;
  const canEditNote = canCorrect && !!onNoteEdit;
  const canDeleteNote = canCorrect && !!onNoteDelete;
  const canDiscardLog = isLogged && canCorrect && !!onDiscardLog;
  const hasNotes = notes && notes.length > 0;
  // Always show the notes section so users can annotate any logged day
  const showNotesSection = true;

  return (
    <>
      {/* ── Main log-details sheet ─────────────────────────────────────────── */}
      {(visible || noteModalVisible) && (
        <View
          style={[StyleSheet.absoluteFill, { zIndex: 9999, elevation: 9999 }]}
          pointerEvents="box-none"
        >
          <Animated.View
            entering={FadeIn.duration(120)}
            style={[styles.backdrop, { zIndex: 0, backgroundColor: colors.scrim }]}
          >
            <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
          </Animated.View>

          <View style={[styles.kvWrapper, { zIndex: 1 }]} pointerEvents="box-none">
            <View style={styles.wrapper} pointerEvents="box-none">
              <Animated.View
                entering={SlideInDown.duration(220).easing(Easing.out(Easing.cubic))}
                exiting={SlideOutDown.duration(160).easing(Easing.in(Easing.cubic))}
                style={[styles.sheet, { backgroundColor: colors.surface }]}
              >
                {/* Handle bar */}
                <View style={[styles.handleBar, { backgroundColor: colors.surfaceVariant }]} />

                {/* Main container */}
                <View style={styles.sheetContainer}>
                  {/* Header (Sticky Top) */}
                  <View style={styles.headerRow}>
                    <View
                      style={[
                        styles.iconContainer,
                        {
                          backgroundColor: colors.primaryMuted,
                        },
                      ]}
                    >
                      <FontAwesome5 name="calendar-check" size={18} color={colors.primary} />
                    </View>
                    <View style={styles.headerText}>
                      <Text style={[styles.title, { color: colors.textPrimary }]}>Log Details</Text>
                      {activityName ? (
                        <Text style={[styles.activityBadgeText, { color: colors.primary }]}>
                          {activityName}
                        </Text>
                      ) : null}
                    </View>
                    {/* Close ×  button */}
                    <Pressable
                      onPress={onClose}
                      onPressIn={() => haptics.light()}
                      hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                      style={({ pressed }) => [
                        styles.closeIconBtn,
                        {
                          backgroundColor: colors.surfaceVariant,
                          opacity: pressed ? 0.6 : 1,
                        },
                      ]}
                      android_ripple={{
                        color: colors.textSecondary + '33',
                        radius: 20,
                        borderless: true,
                      }}
                    >
                      <Ionicons name="close" size={18} color={colors.textSecondary} />
                    </Pressable>
                  </View>

                  {/* Scrollable middle */}
                  <ScrollView
                    style={styles.sheetScroll}
                    contentContainerStyle={styles.scrollContent}
                    showsVerticalScrollIndicator={false}
                  >
                    {/* Info card */}
                    <View
                      style={[
                        styles.infoCard,
                        { backgroundColor: colors.background, borderColor: colors.border },
                      ]}
                    >
                      {/* Date row */}
                      <View style={styles.infoRow}>
                        <View
                          style={[
                            styles.infoIconWrap,
                            {
                              backgroundColor: colors.primaryMuted,
                            },
                          ]}
                        >
                          <FontAwesome5 name="calendar-day" size={13} color={colors.primary} />
                        </View>
                        <View style={styles.infoTextWrap}>
                          <Text style={[styles.infoLabel, { color: colors.textSecondary }]}>
                            Date
                          </Text>
                          <Text style={[styles.infoValue, { color: colors.textPrimary }]}>
                            {dateStr}
                          </Text>
                        </View>
                      </View>

                      <View style={[styles.divider, { backgroundColor: colors.surfaceVariant }]} />

                      {/* Time row — hidden for un-logged days */}
                      {isLogged ? (
                        <View style={styles.infoRow}>
                          <View
                            style={[
                              styles.infoIconWrap,
                              {
                                backgroundColor: isBackfilled
                                  ? colors.warningMuted
                                  : timeData
                                    ? colors.successMuted
                                    : colors.surfaceVariant,
                              },
                            ]}
                          >
                            <FontAwesome5
                              name={isBackfilled ? 'history' : 'clock'}
                              size={13}
                              color={
                                isBackfilled
                                  ? colors.warning
                                  : timeData
                                    ? colors.success
                                    : colors.textSecondary
                              }
                            />
                          </View>
                          <View style={styles.infoTextWrap}>
                            <Text style={[styles.infoLabel, { color: colors.textSecondary }]}>
                              {isBackfilled ? 'How it was logged' : 'Time Logged'}
                            </Text>
                            <Text
                              style={[
                                styles.infoValue,
                                {
                                  color:
                                    isBackfilled || !timeData
                                      ? colors.textSecondary
                                      : colors.textPrimary,
                                },
                              ]}
                            >
                              {isBackfilled ? (
                                'Added afterwards, not on the day'
                              ) : timeData ? (
                                <Text>
                                  {timeData.time}
                                  {timeData.tzDisplay && (
                                    <Text style={{ fontSize: 12, color: colors.textSecondary }}>
                                      {' '}
                                      {timeData.tzDisplay}
                                    </Text>
                                  )}
                                </Text>
                              ) : (
                                'No exact time recorded'
                              )}
                            </Text>
                          </View>
                          {isBackfilled ? (
                            <View
                              style={[styles.statusBadge, { backgroundColor: colors.warningMuted }]}
                            >
                              <Ionicons name="time-outline" size={14} color={colors.warning} />
                              <Text style={[styles.statusBadgeText, { color: colors.warning }]}>
                                Fixed
                              </Text>
                            </View>
                          ) : timeData ? (
                            <View
                              style={[styles.statusBadge, { backgroundColor: colors.successMuted }]}
                            >
                              <Ionicons name="checkmark-circle" size={14} color={colors.success} />
                              <Text style={[styles.statusBadgeText, { color: colors.success }]}>
                                Logged
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      ) : (
                        /* Un-logged day banner */
                        <View style={styles.infoRow}>
                          <View
                            style={[
                              styles.infoIconWrap,
                              {
                                backgroundColor: isToday
                                  ? timeBoundKind === 'too_late'
                                    ? colors.dangerMuted
                                    : colors.warningMuted
                                  : colors.surfaceVariant,
                              },
                            ]}
                          >
                            <FontAwesome5
                              name={
                                isToday
                                  ? timeBoundKind === 'too_late'
                                    ? 'calendar-times'
                                    : 'clock'
                                  : 'calendar-times'
                              }
                              size={13}
                              color={
                                isToday
                                  ? timeBoundKind === 'too_late'
                                    ? colors.danger
                                    : colors.warning
                                  : colors.textSecondary
                              }
                            />
                          </View>
                          <View style={styles.infoTextWrap}>
                            <Text style={[styles.infoLabel, { color: colors.textSecondary }]}>
                              Status
                            </Text>
                            <Text
                              style={[
                                styles.infoValue,
                                {
                                  color: isToday
                                    ? timeBoundKind === 'too_late'
                                      ? colors.danger
                                      : colors.warning
                                    : colors.textSecondary,
                                },
                              ]}
                            >
                              {isToday
                                ? timeBoundKind === 'too_late'
                                  ? 'Window passed'
                                  : 'Not yet logged'
                                : 'Not logged'}
                            </Text>
                          </View>
                          <View
                            style={[
                              styles.statusBadge,
                              {
                                backgroundColor: isToday
                                  ? timeBoundKind === 'too_late'
                                    ? colors.dangerMuted
                                    : colors.warningMuted
                                  : colors.surfaceVariant,
                              },
                            ]}
                          >
                            <Ionicons
                              name={
                                isToday
                                  ? timeBoundKind === 'too_late'
                                    ? 'close-circle'
                                    : 'time-outline'
                                  : 'close-circle'
                              }
                              size={14}
                              color={
                                isToday
                                  ? timeBoundKind === 'too_late'
                                    ? colors.danger
                                    : colors.warning
                                  : colors.textSecondary
                              }
                            />
                            <Text
                              style={[
                                styles.statusBadgeText,
                                {
                                  color: isToday
                                    ? timeBoundKind === 'too_late'
                                      ? colors.danger
                                      : colors.warning
                                    : colors.textSecondary,
                                },
                              ]}
                            >
                              {isToday
                                ? timeBoundKind === 'too_late'
                                  ? 'Missed'
                                  : 'Pending'
                                : 'Missed'}
                            </Text>
                          </View>
                        </View>
                      )}

                      {/* ── Progress metric ── */}
                      {isLogged && metric ? (
                        <>
                          <View
                            style={[styles.divider, { backgroundColor: colors.surfaceVariant }]}
                          />
                          <View style={styles.infoRow}>
                            <View
                              style={[
                                styles.infoIconWrap,
                                {
                                  backgroundColor:
                                    value !== undefined
                                      ? colors.primaryMuted
                                      : colors.surfaceVariant,
                                },
                              ]}
                            >
                              <FontAwesome5
                                name={METRIC_KINDS[metric.kind].icon}
                                size={13}
                                color={value !== undefined ? colors.primary : colors.textSecondary}
                              />
                            </View>
                            <View style={styles.infoTextWrap}>
                              <Text style={[styles.infoLabel, { color: colors.textSecondary }]}>
                                {metricTitle(metric)}
                              </Text>
                              <Text
                                style={[
                                  styles.infoValue,
                                  {
                                    color:
                                      value !== undefined
                                        ? colors.textPrimary
                                        : colors.textSecondary,
                                  },
                                ]}
                              >
                                {value !== undefined
                                  ? formatMetricValue(metric, value)
                                  : 'Not recorded'}
                              </Text>
                              {metric.target ? (
                                <Text
                                  style={[styles.infoDescription, { color: colors.textTertiary }]}
                                >
                                  {value !== undefined && value >= metric.target
                                    ? `Target of ${formatMetricValue(metric, metric.target)} reached`
                                    : `Target ${formatMetricValue(metric, metric.target)}`}
                                </Text>
                              ) : null}
                            </View>
                            {onValueSave && !isActivityCompleted ? (
                              <Pressable
                                onPress={openValue}
                                hitSlop={8}
                                style={({ pressed }) => [
                                  styles.valueEditBtn,
                                  {
                                    backgroundColor: colors.primaryMuted,
                                    opacity: pressed ? 0.7 : 1,
                                  },
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={
                                  value !== undefined
                                    ? `Edit ${metricTitle(metric)}`
                                    : `Add ${metricTitle(metric)}`
                                }
                              >
                                <FontAwesome5
                                  name={value !== undefined ? 'pen' : 'plus'}
                                  size={11}
                                  color={colors.primary}
                                />
                                <Text style={[styles.valueEditText, { color: colors.primary }]}>
                                  {value !== undefined ? 'Edit' : 'Add'}
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        </>
                      ) : null}

                      {/* ── Taking back a log made by mistake ── */}
                      {canDiscardLog ? (
                        <>
                          <View
                            style={[styles.divider, { backgroundColor: colors.surfaceVariant }]}
                          />
                          <View style={styles.infoRow}>
                            <View
                              style={[
                                styles.infoIconWrap,
                                { backgroundColor: colors.surfaceVariant },
                              ]}
                            >
                              <FontAwesome5 name="undo" size={13} color={colors.textSecondary} />
                            </View>
                            <View style={styles.infoTextWrap}>
                              <Text style={[styles.infoLabel, { color: colors.textSecondary }]}>
                                Logged by mistake?
                              </Text>
                              <Text
                                style={[styles.infoDescription, { color: colors.textTertiary }]}
                              >
                                A log can be taken back for {BACKFILL_WINDOW_DAYS} days after the
                                day itself. After that it stays.
                              </Text>
                              <Pressable
                                style={({ pressed }) => [
                                  styles.fixBtn,
                                  {
                                    backgroundColor: colors.dangerMuted,
                                    borderColor: colors.dangerBorder,
                                    opacity: pressed ? 0.7 : 1,
                                  },
                                ]}
                                onPress={confirmDiscardLog}
                                android_ripple={{ color: colors.danger + '33', radius: 80 }}
                                accessibilityRole="button"
                                accessibilityLabel="Discard this log"
                              >
                                <Ionicons name="trash-outline" size={15} color={colors.danger} />
                                <Text style={[styles.fixBtnText, { color: colors.danger }]}>
                                  Discard this log
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                        </>
                      ) : null}

                      {/* ── Fixing a day that was done but never logged ── */}
                      {!isLogged && backfill ? (
                        <>
                          <View
                            style={[styles.divider, { backgroundColor: colors.surfaceVariant }]}
                          />
                          <View style={styles.infoRow}>
                            <View
                              style={[
                                styles.infoIconWrap,
                                {
                                  backgroundColor: backfill.allowed
                                    ? colors.primaryMuted
                                    : colors.surfaceVariant,
                                },
                              ]}
                            >
                              <FontAwesome5
                                name="history"
                                size={13}
                                color={backfill.allowed ? colors.primary : colors.textTertiary}
                              />
                            </View>
                            <View style={styles.infoTextWrap}>
                              <Text style={[styles.infoLabel, { color: colors.textSecondary }]}>
                                Did it, forgot to log?
                              </Text>
                              {backfill.allowed ? (
                                <>
                                  <Text
                                    style={[styles.infoDescription, { color: colors.textTertiary }]}
                                  >
                                    You can still record it — but it stays marked as fixed
                                    afterwards, and you get {BACKFILL_QUOTA} of these a month.
                                    {backfill.remaining} left.
                                  </Text>
                                  <Pressable
                                    style={({ pressed }) => [
                                      styles.fixBtn,
                                      {
                                        backgroundColor: colors.primaryMuted,
                                        borderColor: colors.primaryBorder,
                                        opacity: pressed ? 0.7 : 1,
                                      },
                                    ]}
                                    onPress={openFix}
                                    android_ripple={{ color: colors.primary + '33', radius: 80 }}
                                    accessibilityRole="button"
                                    accessibilityLabel="Log this missed day"
                                  >
                                    <Ionicons
                                      name="checkmark-done"
                                      size={15}
                                      color={colors.primary}
                                    />
                                    <Text style={[styles.fixBtnText, { color: colors.primary }]}>
                                      I actually did this
                                    </Text>
                                  </Pressable>
                                </>
                              ) : (
                                <Text
                                  style={[styles.infoDescription, { color: colors.textTertiary }]}
                                >
                                  {describeBackfillBlock(backfill.block, backfill.used)}
                                </Text>
                              )}
                            </View>
                          </View>
                        </>
                      ) : null}

                      {/* ── Task that day ── */}
                      {taskForDay ? (
                        <>
                          <View
                            style={[styles.divider, { backgroundColor: colors.surfaceVariant }]}
                          />
                          <View style={styles.infoRow}>
                            <View
                              style={[
                                styles.infoIconWrap,
                                {
                                  backgroundColor: isSequenceSkipped
                                    ? colors.warningMuted
                                    : colors.primaryMuted,
                                },
                              ]}
                            >
                              <FontAwesome5
                                name={isSequenceSkipped ? 'clock' : 'list-ol'}
                                size={13}
                                color={isSequenceSkipped ? colors.warning : colors.primary}
                              />
                            </View>
                            <View style={styles.infoTextWrap}>
                              {/* Label row: text left, skipped pill right */}
                              <View
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                }}
                              >
                                <Text style={[styles.infoLabel, { color: colors.textSecondary }]}>
                                  {isSequenceSkipped ? 'Task kept for later' : 'Task that day'}
                                </Text>
                                {isSequenceSkipped && (
                                  <View
                                    style={[
                                      styles.skippedInlinePill,
                                      {
                                        backgroundColor: colors.warningMuted,
                                        borderColor: colors.warning,
                                      },
                                    ]}
                                  >
                                    <FontAwesome5 name="clock" size={9} color={colors.warning} />
                                    <Text
                                      style={[
                                        styles.skippedInlinePillText,
                                        { color: colors.warning },
                                      ]}
                                    >
                                      Doing later
                                    </Text>
                                  </View>
                                )}
                              </View>
                              <Text
                                style={[
                                  styles.infoValue,
                                  {
                                    color: isSequenceSkipped
                                      ? colors.textSecondary
                                      : colors.textPrimary,
                                  },
                                ]}
                              >
                                {taskForDay.title}
                              </Text>
                              {taskForDay.description ? (
                                <Text
                                  style={[styles.infoDescription, { color: colors.textTertiary }]}
                                >
                                  {taskForDay.description}
                                </Text>
                              ) : null}
                            </View>
                          </View>
                        </>
                      ) : null}

                      {/* ── Tasks skipped out of the cycle on this day ── */}
                      {droppedTasks.length > 0 ? (
                        <>
                          <View
                            style={[styles.divider, { backgroundColor: colors.surfaceVariant }]}
                          />
                          <View style={styles.infoRow}>
                            <View
                              style={[
                                styles.infoIconWrap,
                                { backgroundColor: colors.surfaceVariant },
                              ]}
                            >
                              <FontAwesome5 name="forward" size={13} color={colors.textSecondary} />
                            </View>
                            <View style={styles.infoTextWrap}>
                              <Text style={[styles.infoLabel, { color: colors.textSecondary }]}>
                                {droppedTasks.length > 1 ? 'Skipped tasks' : 'Skipped task'}
                              </Text>
                              {droppedTasks.map((drop, i) => (
                                <View
                                  key={`${drop.date}-${i}`}
                                  style={i > 0 ? styles.droppedExtra : undefined}
                                >
                                  <Text
                                    style={[
                                      styles.infoValue,
                                      {
                                        color: colors.textSecondary,
                                        textDecorationLine: 'line-through',
                                      },
                                    ]}
                                  >
                                    {drop.task?.title ?? 'Sequence task'}
                                  </Text>
                                  {drop.note ? (
                                    <Text
                                      style={[
                                        styles.infoDescription,
                                        { color: colors.textTertiary },
                                      ]}
                                    >
                                      {drop.note}
                                    </Text>
                                  ) : null}
                                </View>
                              ))}
                              <Text
                                style={[styles.infoDescription, { color: colors.textTertiary }]}
                              >
                                Left the cycle without being done.
                              </Text>
                            </View>
                          </View>
                        </>
                      ) : null}

                      {/* ── Notes section — only shown when requiresNote is true ── */}
                      {showNotesSection ? (
                        <>
                          <View
                            style={[styles.divider, { backgroundColor: colors.surfaceVariant }]}
                          />
                          <View style={styles.notesSection}>
                            {/* Section header */}
                            <View style={styles.notesSectionHeader}>
                              <View
                                style={[
                                  styles.infoIconWrap,
                                  {
                                    backgroundColor: colors.primaryMuted,
                                  },
                                ]}
                              >
                                <FontAwesome5 name="sticky-note" size={13} color={colors.primary} />
                              </View>
                              <Text
                                style={[styles.notesSectionTitle, { color: colors.textSecondary }]}
                              >
                                Notes
                              </Text>
                              {hasNotes ? (
                                <View
                                  style={[
                                    styles.countBadge,
                                    {
                                      backgroundColor: colors.primaryMuted,
                                    },
                                  ]}
                                >
                                  <Text style={[styles.countBadgeText, { color: colors.primary }]}>
                                    {notes!.length}
                                  </Text>
                                </View>
                              ) : null}
                            </View>

                            {/* ── Notes timeline ── */}
                            {hasNotes ? (
                              <View>
                                {notes!.map((entry, i) => (
                                  <Animated.View
                                    key={i}
                                    entering={FadeInDown.delay(i * 50).duration(220)}
                                    style={styles.timelineRow}
                                  >
                                    {/* Dot + connector */}
                                    <View style={styles.timelineIndicator}>
                                      <View
                                        style={[
                                          styles.dot,
                                          {
                                            backgroundColor: colors.primary,
                                            borderColor: colors.background,
                                          },
                                        ]}
                                      />
                                      {i < notes!.length - 1 ? (
                                        <View
                                          style={[
                                            styles.connector,
                                            { backgroundColor: colors.surfaceVariant },
                                          ]}
                                        />
                                      ) : null}
                                    </View>

                                    {/* Note card */}
                                    <View
                                      style={[
                                        styles.noteCard,
                                        {
                                          backgroundColor: colors.surface,
                                          borderColor: colors.border,
                                        },
                                      ]}
                                    >
                                      {/* Time pill + action icons row */}
                                      <View style={styles.noteCardTop}>
                                        {entry.time ? (
                                          <View
                                            style={[
                                              styles.timePill,
                                              {
                                                backgroundColor: colors.primaryMuted,
                                              },
                                            ]}
                                          >
                                            <Text
                                              style={[
                                                styles.timePillText,
                                                { color: colors.primary },
                                              ]}
                                            >
                                              {(() => {
                                                const formatted = formatTimeWithTz(
                                                  entry.time!,
                                                  entry.tz,
                                                );
                                                return (
                                                  <Text>
                                                    {formatted.time}
                                                    {formatted.tzDisplay && (
                                                      <Text
                                                        style={{
                                                          fontSize: 10,
                                                          color: colors.textTertiary,
                                                        }}
                                                      >
                                                        {' '}
                                                        {formatted.tzDisplay}
                                                      </Text>
                                                    )}
                                                  </Text>
                                                );
                                              })()}
                                            </Text>
                                          </View>
                                        ) : (
                                          <View style={{ flex: 1 }} />
                                        )}

                                        {/* Action buttons — grouped on the right */}
                                        <View style={styles.noteCardActions}>
                                          {/* Copy icon — always visible */}
                                          <Pressable
                                            style={({ pressed }) => [
                                              styles.copyIconBtn,
                                              {
                                                backgroundColor:
                                                  copiedIndex === i
                                                    ? colors.successMuted
                                                    : colors.surfaceVariant,
                                                opacity: pressed ? 0.55 : 1,
                                              },
                                            ]}
                                            onPress={() => handleCopy(entry.text, i)}
                                            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                                            android_ripple={{
                                              color: colors.primary + '33',
                                              radius: 16,
                                              borderless: true,
                                            }}
                                          >
                                            <Ionicons
                                              name={
                                                copiedIndex === i ? 'checkmark' : 'copy-outline'
                                              }
                                              size={13}
                                              color={
                                                copiedIndex === i
                                                  ? colors.success
                                                  : colors.textSecondary
                                              }
                                            />
                                          </Pressable>

                                          {/* Edit icon — only inside the correction window */}
                                          {canEditNote ? (
                                            <Pressable
                                              style={({ pressed }) => [
                                                styles.editIconBtn,
                                                {
                                                  backgroundColor: colors.surfaceVariant,
                                                  opacity: pressed ? 0.55 : 1,
                                                },
                                              ]}
                                              onPress={() => openEdit(i)}
                                              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                                              android_ripple={{
                                                color: colors.primary + '33',
                                                radius: 16,
                                                borderless: true,
                                              }}
                                            >
                                              <MaterialIcons
                                                name="edit"
                                                size={13}
                                                color={colors.textSecondary}
                                              />
                                            </Pressable>
                                          ) : null}

                                          {canDeleteNote ? (
                                            <Pressable
                                              style={({ pressed }) => [
                                                styles.editIconBtn,
                                                {
                                                  backgroundColor: colors.dangerMuted,
                                                  opacity: pressed ? 0.55 : 1,
                                                },
                                              ]}
                                              onPress={() => confirmDeleteNote(i)}
                                              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                                              android_ripple={{
                                                color: colors.danger + '33',
                                                radius: 16,
                                                borderless: true,
                                              }}
                                              accessibilityRole="button"
                                              accessibilityLabel="Delete note"
                                            >
                                              <MaterialIcons
                                                name="delete-outline"
                                                size={13}
                                                color={colors.danger}
                                              />
                                            </Pressable>
                                          ) : null}
                                        </View>
                                      </View>

                                      <Text
                                        style={[styles.noteCardText, { color: colors.textPrimary }]}
                                      >
                                        {entry.text}
                                      </Text>
                                    </View>
                                  </Animated.View>
                                ))}
                              </View>
                            ) : (
                              <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                                No notes yet
                              </Text>
                            )}

                            {/* Add Note button — outside the scroll area */}
                            {canAddNote ? (
                              <Pressable
                                style={({ pressed }) => [
                                  styles.addNoteBtn,
                                  {
                                    backgroundColor: colors.primaryMuted,
                                    opacity: pressed ? 0.7 : 1,
                                  },
                                ]}
                                onPress={openAdd}
                                android_ripple={{ color: colors.primary + '33', radius: 80 }}
                              >
                                <Ionicons
                                  name="add-circle-outline"
                                  size={16}
                                  color={colors.primary}
                                />
                                <Text style={[styles.addNoteBtnText, { color: colors.primary }]}>
                                  {hasNotes ? 'Add Another Note' : 'Add Note'}
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        </>
                      ) : null}
                    </View>
                  </ScrollView>
                </View>
              </Animated.View>
            </View>
          </View>

          {/* ── Add / Edit note layer (stacked on top inside same Modal) ───────────────────────── */}
          {noteModalVisible && (
            <View
              style={[StyleSheet.absoluteFill, { zIndex: 100, elevation: 100 }]}
              pointerEvents="box-none"
            >
              <Animated.View
                entering={FadeIn.duration(100)}
                style={[styles.backdrop, { zIndex: 0, backgroundColor: colors.scrim }]}
              >
                <Pressable style={StyleSheet.absoluteFill} onPress={handleCloseNoteModal} />
              </Animated.View>

              <KeyboardAvoidingView
                style={[styles.kavWrapper, { zIndex: 1 }]}
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 24}
                pointerEvents="box-none"
              >
                <View style={styles.kavInner} pointerEvents="box-none">
                  <Animated.View
                    entering={SlideInDown.duration(200).easing(Easing.out(Easing.cubic))}
                    exiting={SlideOutDown.duration(150).easing(Easing.in(Easing.cubic))}
                    style={[styles.addNoteSheet, { backgroundColor: colors.surface }]}
                  >
                    {/* Handle */}
                    <View style={[styles.handleBar, { backgroundColor: colors.surfaceVariant }]} />

                    {/* Header */}
                    <View style={styles.addNoteHeader}>
                      <View
                        style={[
                          styles.addNoteIconWrap,
                          {
                            backgroundColor: colors.primaryMuted,
                          },
                        ]}
                      >
                        <FontAwesome5
                          name={
                            isValueMode && metric
                              ? METRIC_KINDS[metric.kind].icon
                              : isFixMode
                                ? 'history'
                                : 'pen'
                          }
                          size={16}
                          color={colors.primary}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.addNoteTitle, { color: colors.textPrimary }]}>
                          {isValueMode && metric
                            ? metricTitle(metric)
                            : isFixMode
                              ? 'Fix a missed day'
                              : isEditMode
                                ? 'Edit Note'
                                : 'Add Note'}
                        </Text>
                        {activityName ? (
                          <Text style={[styles.addNoteSubtitle, { color: colors.primary }]}>
                            {isFixMode || isValueMode || !isToday
                              ? `${activityName} · ${dateStr}`
                              : activityName}
                          </Text>
                        ) : null}
                      </View>
                      <Pressable
                        onPress={handleCloseNoteModal}
                        hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                        style={({ pressed }) => [
                          styles.closeBtn,
                          {
                            backgroundColor: colors.surfaceVariant,
                            opacity: pressed ? 0.6 : 1,
                          },
                        ]}
                        android_ripple={{
                          color: colors.textSecondary + '33',
                          radius: 20,
                          borderless: true,
                        }}
                      >
                        <Ionicons name="close" size={18} color={colors.textSecondary} />
                      </Pressable>
                    </View>

                    <Text style={[styles.addNoteHint, { color: colors.textSecondary }]}>
                      {isValueMode
                        ? valueMode === 'add'
                          ? `Adds to the ${formatMetricValue(metric!, value ?? 0)} already recorded for this day.`
                          : isMetricRequired(metric)
                            ? 'Correct the value recorded for this day.'
                            : 'Correct the value, or clear it to leave the day without one.'
                        : isFixMode
                          ? 'Only if you genuinely did it that day. Write what you did and why it went unlogged — the note is kept with the day, and the day stays marked as fixed afterwards.'
                          : isEditMode
                            ? 'Update the note text below.'
                            : isLoggingWithNote
                              ? isToday
                                ? 'Saves the note and logs today as done.'
                                : `Only if you did it that day. The day stays marked as fixed, and this uses 1 of your ${backfill?.remaining ?? 0} remaining ${backfill?.remaining === 1 ? 'fix' : 'fixes'}.`
                              : canLogWithNote
                                ? "This day isn't logged yet. Save just the note, or log the day with it."
                                : 'Add a note for this day — e.g. reason for missing, what you covered, etc.'}
                    </Text>

                    {canLogWithNote ? (
                      <View style={styles.valueModeRow}>
                        <SegmentedControl
                          options={[
                            { value: 'note' as const, label: 'Just the note', icon: 'sticky-note' },
                            { value: 'log' as const, label: 'Note + log', icon: 'check' },
                          ]}
                          value={noteIntent}
                          onChange={setNoteIntent}
                        />
                      </View>
                    ) : null}

                    {isValueMode && canAddToValue ? (
                      <View style={styles.valueModeRow}>
                        <SegmentedControl
                          options={[
                            { value: 'add' as const, label: 'Add more', icon: 'plus' },
                            { value: 'set' as const, label: 'Change total', icon: 'pen' },
                          ]}
                          value={valueMode}
                          onChange={switchValueMode}
                        />
                      </View>
                    ) : null}

                    {metric && (isValueMode || isFixMode || isLoggingWithNote) ? (
                      <View style={styles.valueField}>
                        {isFixMode || isLoggingWithNote ? (
                          <Text style={[styles.valueFieldLabel, { color: colors.textTertiary }]}>
                            {metricTitle(metric)}
                            {isMetricRequired(metric) ? '' : ' (optional)'}
                          </Text>
                        ) : null}
                        <MetricValueInput
                          key={valueMode}
                          metric={metric}
                          draft={valueDraft}
                          onChange={setValueDraft}
                          fieldBackground={colors.background}
                          autoFocus={isValueMode}
                          accessibilityLabel={metricTitle(metric)}
                        />
                      </View>
                    ) : null}

                    {/* Input */}
                    {isValueMode ? null : (
                      <View
                        style={[
                          styles.inputWrapper,
                          { backgroundColor: colors.background, borderColor: colors.primary },
                        ]}
                      >
                        <TextInput
                          ref={inputRef}
                          style={[styles.noteTextInput, { color: colors.textPrimary }]}
                          value={draftNote}
                          onChangeText={setDraftNote}
                          placeholder={
                            isFixMode
                              ? 'e.g. Ran the 5k before work, phone was dead all evening'
                              : 'Write your note here…'
                          }
                          placeholderTextColor={colors.textSecondary}
                          multiline
                          maxLength={500}
                          scrollEnabled={false}
                          textAlignVertical="top"
                          selectionColor={colors.primary}
                        />
                      </View>
                    )}

                    {/* Character count */}
                    {isValueMode ? null : (
                      <Text
                        style={[
                          styles.charCount,
                          { color: draftNote.length > 450 ? colors.warning : colors.textSecondary },
                        ]}
                      >
                        {draftNote.length}/500
                      </Text>
                    )}

                    {/* Actions */}
                    <View style={styles.addNoteActions}>
                      <Pressable
                        style={({ pressed }) => [
                          styles.cancelBtn,
                          { backgroundColor: colors.surfaceVariant, opacity: pressed ? 0.7 : 1 },
                        ]}
                        onPress={handleCloseNoteModal}
                        disabled={isSaving}
                        android_ripple={{ color: colors.textSecondary + '22' }}
                      >
                        <Text style={[styles.cancelBtnText, { color: colors.textSecondary }]}>
                          Cancel
                        </Text>
                      </Pressable>

                      <Pressable
                        style={({ pressed }) => [
                          styles.saveBtn,
                          {
                            backgroundColor: colors.primary,
                            opacity: !canSaveDraft || isSaving ? 0.5 : pressed ? 0.85 : 1,
                          },
                        ]}
                        onPress={handleSave}
                        disabled={isSaving || !canSaveDraft}
                        android_ripple={{ color: '#ffffff33' }}
                      >
                        {isSaving ? (
                          <ActivityIndicator size={16} color="#fff" />
                        ) : (
                          <>
                            <Ionicons
                              name={isFixMode ? 'checkmark-done' : 'checkmark'}
                              size={16}
                              color="#fff"
                            />
                            <Text style={styles.saveBtnText}>
                              {isValueMode
                                ? valueMode === 'add'
                                  ? 'Add'
                                  : 'Save'
                                : isFixMode
                                  ? 'Yes, I did this'
                                  : isEditMode
                                    ? 'Update Note'
                                    : isLoggingWithNote
                                      ? 'Save & Log'
                                      : 'Save Note'}
                            </Text>
                          </>
                        )}
                      </Pressable>
                    </View>
                  </Animated.View>
                </View>
              </KeyboardAvoidingView>
            </View>
          )}
        </View>
      )}
    </>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  valueEditBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: Spacing.sm + 2,
    paddingVertical: 6,
    borderRadius: BorderRadius.full,
  },
  valueEditText: {
    ...Typography.labelMedium,
    fontWeight: '700',
  },
  valueModeRow: {
    marginBottom: Spacing.md,
  },
  valueField: {
    gap: Spacing.sm,
    marginBottom: Spacing.md,
  },
  valueFieldLabel: {
    ...Typography.overline,
    marginLeft: 2,
  },
  kvWrapper: {
    flex: 1,
  },
  wrapper: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  kavWrapper: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  kavInner: {
    justifyContent: 'flex-end',
    flex: 1,
  },
  // Main sheet
  sheet: {
    borderTopLeftRadius: BorderRadius.xxl,
    borderTopRightRadius: BorderRadius.xxl,
    paddingTop: Spacing.sm,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.18,
    shadowRadius: 24,
    elevation: 20,
    maxHeight: '90%',
  },
  sheetContainer: {
    flexShrink: 1,
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.lg,
  },
  sheetScroll: {
    flexShrink: 1,
  },
  scrollContent: {
    paddingBottom: Spacing.md,
  },
  handleBar: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: Spacing.md,
    marginTop: Spacing.xs,
  },
  // Header
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: Spacing.md,
    flexShrink: 0,
  },
  iconContainer: {
    width: 40,
    height: 40,
    borderRadius: BorderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: Spacing.sm,
  },
  closeIconBtn: {
    width: 34,
    height: 34,
    borderRadius: BorderRadius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: Spacing.xs,
  },
  headerText: {
    flex: 1,
  },
  title: {
    ...Typography.headlineLarge,
  },
  activityBadgeText: {
    ...Typography.labelMedium,
    marginTop: 2,
    fontWeight: '600',
  },
  // Info card
  infoCard: {
    width: '100%',
    borderRadius: BorderRadius.xl,
    borderWidth: 1,
    overflow: 'hidden',
    marginBottom: Spacing.md,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  infoIconWrap: {
    width: 32,
    height: 32,
    borderRadius: BorderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: Spacing.md,
    marginTop: 2,
  },
  infoTextWrap: {
    flex: 1,
  },
  infoLabel: {
    ...Typography.labelMedium,
    marginBottom: 2,
  },
  infoValue: {
    ...Typography.bodyLarge,
    fontWeight: '600',
  },
  infoDescription: {
    ...Typography.bodySmall,
    marginTop: 3,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: BorderRadius.full,
    gap: 4,
  },
  statusBadgeText: {
    ...Typography.labelMedium,
    fontWeight: '700',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: Spacing.md,
  },
  // Notes section
  notesSection: {
    paddingHorizontal: Spacing.md,
    paddingTop: Spacing.md,
    paddingBottom: Spacing.md,
    gap: Spacing.sm,
  },
  notesSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    marginBottom: 2,
  },
  notesSectionTitle: {
    ...Typography.labelMedium,
    flex: 1,
  },
  countBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: BorderRadius.full,
  },
  countBadgeText: {
    ...Typography.labelMedium,
    fontWeight: '700',
    fontSize: 12,
  },
  emptyText: {
    ...Typography.bodyMedium,
    paddingVertical: Spacing.xs,
  },

  // Timeline
  timelineRow: {
    flexDirection: 'row',
    marginBottom: Spacing.sm,
  },
  timelineIndicator: {
    width: 20,
    alignItems: 'center',
    paddingTop: 6,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 2,
  },
  connector: {
    width: 2,
    flex: 1,
    marginTop: 3,
    minHeight: 10,
  },
  noteCard: {
    flex: 1,
    marginLeft: Spacing.sm,
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
    padding: Spacing.sm,
    gap: 4,
  },
  noteCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.xs,
  },
  timePill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: BorderRadius.full,
  },
  timePillText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  noteCardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  copyIconBtn: {
    width: 24,
    height: 24,
    borderRadius: BorderRadius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editIconBtn: {
    width: 24,
    height: 24,
    borderRadius: BorderRadius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noteCardText: {
    ...Typography.bodyMedium,
    lineHeight: 20,
  },
  // Add Note button
  addNoteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.lg,
    marginTop: Spacing.xs,
  },
  addNoteBtnText: {
    ...Typography.labelMedium,
    fontWeight: '700',
  },
  // Deliberately a modest outlined button rather than a filled call to action —
  // fixing a missed day is a recovery path, not something to invite.
  fixBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    marginTop: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm - 2,
    borderRadius: BorderRadius.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fixBtnText: {
    ...Typography.labelMedium,
    fontWeight: '700',
  },

  // ── Add / Edit note modal sheet ────────────────────────────────────────────
  addNoteSheet: {
    borderTopLeftRadius: BorderRadius.xxl,
    borderTopRightRadius: BorderRadius.xxl,
    paddingTop: Spacing.sm,
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.lg,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.18,
    shadowRadius: 24,
    elevation: 20,
  },
  addNoteHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    marginBottom: Spacing.sm,
  },
  addNoteIconWrap: {
    width: 44,
    height: 44,
    borderRadius: BorderRadius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addNoteTitle: {
    ...Typography.headlineLarge,
  },
  addNoteSubtitle: {
    ...Typography.labelMedium,
    fontWeight: '600',
    marginTop: 1,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: BorderRadius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addNoteHint: {
    ...Typography.bodyMedium,
    lineHeight: 20,
    marginBottom: Spacing.md,
  },
  inputWrapper: {
    borderRadius: BorderRadius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    marginBottom: Spacing.xs,
    minHeight: 110,
  },
  noteTextInput: {
    ...Typography.bodyLarge,
    lineHeight: 22,
    minHeight: 90,
  },
  charCount: {
    ...Typography.bodySmall,
    textAlign: 'right',
    marginBottom: Spacing.lg,
  },
  addNoteActions: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: Spacing.md,
    borderRadius: BorderRadius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    ...Typography.labelLarge,
    fontWeight: '600',
  },
  saveBtn: {
    flex: 2,
    flexDirection: 'row',
    paddingVertical: Spacing.md,
    borderRadius: BorderRadius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
  },
  saveBtnText: {
    ...Typography.labelLarge,
    color: '#FFFFFF',
    fontWeight: '700',
  },
  droppedExtra: {
    marginTop: Spacing.xs,
  },
  skippedInlinePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderWidth: 1,
    borderRadius: BorderRadius.full,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  skippedInlinePillText: {
    ...Typography.bodySmall,
    fontWeight: '700',
    fontSize: 10,
  },
});
