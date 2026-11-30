import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import dayjs from 'dayjs';
import type { Activity } from '../features/attendance/attendanceService';
import { msUntilNextWindowChange } from '../utils/timeWindow';

const currentTime = () => dayjs().format('HH:mm');

/**
 * The current 'HH:mm', updated only when it matters to these habits: at the
 * next moment a time window opens or closes (or midnight), when the screen
 * regains focus, and when the app returns to the foreground — timers do not
 * run while the app is in the background, so that is when a missed change is
 * caught up.
 */
export const useWindowClock = (habits: Activity[]): string => {
  const [now, setNow] = useState(currentTime);
  const isFocused = useIsFocused();

  useFocusEffect(
    useCallback(() => {
      setNow(currentTime());
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') setNow(currentTime());
      });
      return () => sub.remove();
    }, []),
  );

  useEffect(() => {
    if (!isFocused) return;
    // A second of slack so the timer lands inside the new minute, not on its edge.
    const delay = msUntilNextWindowChange(habits, new Date()) + 1000;
    const id = setTimeout(() => setNow(currentTime()), delay);
    return () => clearTimeout(id);
  }, [habits, now, isFocused]);

  return now;
};
