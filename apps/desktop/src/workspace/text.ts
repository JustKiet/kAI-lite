import { useIntl } from 'react-intl';

/** Looks up a message by id; `shared.tsx` re-exports this for the Documents screen. */
export function useText() {
  const intl = useIntl();
  return (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
}

export type Text = ReturnType<typeof useText>;

/** dd/mm/yyyy, the format used on the boards, for both languages. */
export function useDate() {
  const intl = useIntl();
  const locale = intl.locale.startsWith('vi') ? 'vi-VN' : 'en-GB';
  return (value?: string | null) => {
    if (!value) return undefined;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return undefined;
    return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
  };
}

/** "Today 10:30 · 12 min ago" and "14/08/2026 · 2 days ago": a moment in time, as the boards write it. */
export function useWhen() {
  const intl = useIntl();
  const locale = intl.locale.startsWith('vi') ? 'vi-VN' : 'en-GB';
  const formats = {
    short: new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' }),
    long: new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'long' }),
  };
  const units: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3_600], ['minute', 60]];
  const ago = (date: Date, style: 'short' | 'long' = 'short') => {
    const relative = formats[style];
    const seconds = Math.round((date.getTime() - Date.now()) / 1000);
    for (const [unit, size] of units) {
      if (Math.abs(seconds) >= size) return relative.format(Math.trunc(seconds / size), unit);
    }
    return relative.format(0, 'second');
  };
  return {
    /** "12 min ago" (short, in tables) or "12 minutes ago" (long, in sentences). */
    ago: (value?: string | null, style: 'short' | 'long' = 'short') => {
      const date = value ? new Date(value) : undefined;
      return date && !Number.isNaN(date.getTime()) ? ago(date, style) : undefined;
    },
    at: (value?: string | null) => {
      const date = value ? new Date(value) : undefined;
      if (!date || Number.isNaN(date.getTime())) return undefined;
      const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date);
      const day = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
      const today = new Date().toDateString() === date.toDateString();
      const label = today ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'day') : day;
      return `${label.charAt(0).toUpperCase()}${label.slice(1)} ${time} · ${ago(date)}`;
    },
  };
}

/** "2.1 KB", "4.1 MB". Sizes on the boards use one decimal place. */
export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 100) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(1)} ${units[unit]}`;
}
