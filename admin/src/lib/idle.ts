import { useEffect, useRef, useState } from 'react';

export const IDLE_TIMEOUT_MS = 10 * 60 * 1000;
export const IDLE_WARNING_MS = 60 * 1000;

const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart'] as const;

/**
 * Calls onIdle after IDLE_TIMEOUT_MS with no user activity. Shows a warning
 * for the final IDLE_WARNING_MS so the user can stay signed in.
 */
export function useIdleTimeout(enabled: boolean, onIdle: () => void) {
  const [warning, setWarning] = useState(false);
  const idleRef = useRef(onIdle);
  idleRef.current = onIdle;

  useEffect(() => {
    if (!enabled) {
      setWarning(false);
      return;
    }

    let warnTimer: number | undefined;
    let logoutTimer: number | undefined;

    const reset = () => {
      window.clearTimeout(warnTimer);
      window.clearTimeout(logoutTimer);
      setWarning(false);
      warnTimer = window.setTimeout(() => setWarning(true), IDLE_TIMEOUT_MS - IDLE_WARNING_MS);
      logoutTimer = window.setTimeout(() => idleRef.current(), IDLE_TIMEOUT_MS);
    };

    reset();
    ACTIVITY_EVENTS.forEach((event) => window.addEventListener(event, reset, { passive: true }));
    return () => {
      window.clearTimeout(warnTimer);
      window.clearTimeout(logoutTimer);
      ACTIVITY_EVENTS.forEach((event) => window.removeEventListener(event, reset));
    };
  }, [enabled]);

  return warning;
}