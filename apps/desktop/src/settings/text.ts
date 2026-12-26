import { useIntl } from 'react-intl';
import { dateLocale } from '../calendar/format';

/** Looks up a message by id: `t('st.profile')`, `t('st.unsaved', { count: 2 })`. */
export type Text = (id: string, values?: Record<string, string | number>) => string;

export function useText(): Text {
  const intl = useIntl();
  return (id, values) => intl.formatMessage({ id }, values);
}

/** Joins phrases in the person's language: "a, b and c". */
export function useListText() {
  const { locale } = useIntl();
  return (items: string[]) => {
    try {
      return new Intl.ListFormat(dateLocale(locale), { style: 'long', type: 'conjunction' }).format(items);
    } catch {
      return items.join(', ');
    }
  };
}
