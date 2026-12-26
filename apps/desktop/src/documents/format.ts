import { useMemo } from 'react';
import { useIntl, type IntlShape } from 'react-intl';

/** The extension as a short upper-case tag: PDF, XLSX, CSV; the MIME subtype when there is none. */
export function kindLabel(name: string, mime?: string | null) {
  const extension = name.includes('.') ? name.split('.').at(-1)! : '';
  const label = extension || mime?.split('/').at(-1)?.split(/[+;]/)[0] || 'FILE';
  return label.slice(0, 5).toLocaleUpperCase();
}

/** 182 KB, 2.4 MB: decimal units, one decimal at most. */
export function formatSize(intl: IntlShape, bytes: number) {
  const number = (value: number) => intl.formatNumber(value, { maximumFractionDigits: value >= 100 ? 0 : 1 });
  if (bytes < 1000) return `${number(bytes)} B`;
  if (bytes < 1_000_000) return `${number(bytes / 1000)} KB`;
  if (bytes < 1_000_000_000) return `${number(bytes / 1_000_000)} MB`;
  return `${number(bytes / 1_000_000_000)} GB`;
}

const typeNames: Record<string, string> = {
  pdf: 'PDF', docx: 'Word', doc: 'Word', xlsx: 'Excel', xls: 'Excel', pptx: 'PowerPoint', csv: 'CSV', tsv: 'TSV',
  png: 'Image', jpg: 'Image', jpeg: 'Image', gif: 'Image', webp: 'Image', avif: 'Image', svg: 'SVG',
  md: 'Markdown', txt: 'Text', log: 'Text', json: 'JSON', html: 'HTML', htm: 'HTML', xml: 'XML',
  py: 'Python', js: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript', yaml: 'YAML', yml: 'YAML',
  sql: 'SQL', sh: 'Shell', css: 'CSS', zip: 'ZIP',
};

/** "PDF", "Excel", "Python": what to call a file in words, from its extension and then its MIME type. */
export function typeName(name: string, mime?: string | null) {
  const extension = name.includes('.') ? name.split('.').at(-1)!.toLowerCase() : '';
  if (typeNames[extension]) return typeNames[extension];
  if (mime?.startsWith('image/')) return 'Image';
  if (mime?.startsWith('text/')) return 'Text';
  return kindLabel(name, mime);
}

const valid = (value?: string | null) => {
  const date = value ? new Date(value) : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
};

/** Dates the way the boards write them: 09/10/2026 08:14, 08:17, "15m ago", "3 min". The same in both languages. */
export function useFormat() {
  const intl = useIntl();
  const locale = intl.locale.startsWith('vi') ? 'vi-VN' : 'en-GB';
  return useMemo(() => {
    const day = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
    const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    const message = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);

    const time = (value?: string | null) => {
      const date = valid(value);
      return date ? clock.format(date) : undefined;
    };
    const date = (value?: string | null) => {
      const parsed = valid(value);
      return parsed ? day.format(parsed) : undefined;
    };
    return {
      date,
      time,
      /** 09/10/2026 08:14 */
      dateTime: (value?: string | null) => {
        const parsed = valid(value);
        return parsed ? `${day.format(parsed)} ${clock.format(parsed)}` : undefined;
      },
      /** just now, 1m ago, 2h ago, 3d ago, then the date. */
      ago: (value?: string | null, now = Date.now()) => {
        const parsed = valid(value);
        if (!parsed) return undefined;
        const seconds = Math.max(0, Math.round((now - parsed.getTime()) / 1000));
        if (seconds < 45) return message('doc.ago.now');
        const minutes = Math.round(seconds / 60);
        if (minutes < 60) return message('doc.ago.minutes', { n: minutes });
        const hours = Math.round(minutes / 60);
        if (hours < 24) return message('doc.ago.hours', { n: hours });
        const days = Math.round(hours / 24);
        if (days < 30) return message('doc.ago.days', { n: days });
        return day.format(parsed);
      },
      /** "3 min", "45 s", "1 h 5 min" */
      duration: (milliseconds: number) => {
        const seconds = Math.max(0, Math.round(milliseconds / 1000));
        if (seconds < 60) return message('doc.duration.seconds', { n: Math.max(1, seconds) });
        const minutes = Math.round(seconds / 60);
        if (minutes < 60) return message('doc.duration.minutes', { n: minutes });
        return message('doc.duration.hours', { h: Math.floor(minutes / 60), m: minutes % 60 });
      },
    };
  }, [intl, locale]);
}

export const timestamp = (value?: string | null) => valid(value)?.getTime();
