import { useIntl } from 'react-intl';

/** Looks up a message by id. */
export function useText() {
  const intl = useIntl();
  return (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
}

export type Text = ReturnType<typeof useText>;
