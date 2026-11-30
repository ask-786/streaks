import type { Activity } from '../features/attendance/attendanceService';

type TimeBound = Pick<Activity, 'timeBoundType' | 'timeBoundStartTime' | 'timeBoundEndTime'>;

/**
 * Where a habit's log window stands at `now` ('HH:mm'):
 * - `open`: it can be logged; `deadline` is set when the window closes today.
 * - `notYet`: the window opens later today, at `opensAt`.
 * - `closed`: the window has passed for today.
 */
export type TimeWindowState =
  | { status: 'open'; deadline?: string }
  | { status: 'notYet'; opensAt: string }
  | { status: 'closed' };

export const getTimeWindowState = (habit: TimeBound, now: string): TimeWindowState => {
  const { timeBoundType: type, timeBoundStartTime: start, timeBoundEndTime: end } = habit;

  if (type === 'before' && start) {
    return now < start ? { status: 'open', deadline: start } : { status: 'closed' };
  }
  if (type === 'after' && start) {
    return now < start ? { status: 'notYet', opensAt: start } : { status: 'open' };
  }
  if (type === 'between' && start && end) {
    if (now < start) return { status: 'notYet', opensAt: start };
    return now < end ? { status: 'open', deadline: end } : { status: 'closed' };
  }
  return { status: 'open' };
};

/**
 * Sort key for a pending habit, most urgent first: a window closing soonest,
 * then anything open with no deadline, then windows that open later (earliest
 * first), then windows that already closed today. `HH:mm` sorts as a string.
 */
export const pendingUrgency = (state: TimeWindowState): [number, string] => {
  switch (state.status) {
    case 'open':
      return state.deadline ? [0, state.deadline] : [1, ''];
    case 'notYet':
      return [2, state.opensAt];
    case 'closed':
      return [3, ''];
  }
};
