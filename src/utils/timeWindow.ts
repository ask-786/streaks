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

/**
 * Milliseconds from `from` until the next moment any habit's window opens or
 * closes today, or until midnight (when "today" itself rolls over) if none is
 * left. Used to re-rank the list exactly when it can change, not on a poll.
 */
export const msUntilNextWindowChange = (habits: TimeBound[], from: Date): number => {
  const nowMin = from.getHours() * 60 + from.getMinutes();
  let next = 24 * 60; // midnight
  for (const h of habits) {
    if (!h.timeBoundType) continue;
    for (const t of [h.timeBoundStartTime, h.timeBoundEndTime]) {
      if (!t) continue;
      const [hh, mm] = t.split(':').map(Number);
      const m = hh * 60 + mm;
      if (m > nowMin && m < next) next = m;
    }
  }
  const target = new Date(from);
  target.setHours(0, next, 0, 0);
  return target.getTime() - from.getTime();
};
