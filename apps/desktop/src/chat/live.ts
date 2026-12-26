import { useEffect, useRef, useState } from 'react';

/** Whole seconds since `active` last turned on or `key` changed; counts only while active. */
export function useElapsed(active: boolean, key: string) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    setSeconds(0);
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [active, key]);
  return seconds;
}

/** True after `after` milliseconds without `signature` changing while `active`. */
export function useIdle(active: boolean, signature: string, after = 20_000) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    setIdle(false);
    if (!active) return;
    const timer = setTimeout(() => setIdle(true), after);
    return () => clearTimeout(timer);
  }, [active, signature, after]);
  return idle;
}

/** `0:07`, `1:24`. */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Keep a value mounted for `ms` after it goes away, so an exit animation can play. */
export function useLingering<T>(value: T | undefined, ms = 220) {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (value !== undefined) {
      setShown(value);
      return;
    }
    const timer = setTimeout(() => setShown(undefined), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return { shown: value ?? shown, leaving: value === undefined && shown !== undefined };
}

/** The current time, refreshed every `every` milliseconds. */
export function useNow(every = 60_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

/**
 * The seconds a run has been going, and how long the last one took once it ended.
 * Neither comes from the server: both are measured here, so a reply that ended before this screen opened has no duration.
 */
export function useRunClock(active: boolean, key: string) {
  const seconds = useElapsed(active, key);
  const [done, setDone] = useState<{ key: string; seconds: number }>();
  const started = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (active) {
      started.current = Date.now();
      return;
    }
    if (started.current != null) {
      setDone({ key, seconds: Math.max(1, Math.round((Date.now() - started.current) / 1000)) });
      started.current = undefined;
    }
  }, [active, key]);
  return { seconds, replied: done?.key === key ? done.seconds : undefined };
}
