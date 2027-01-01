import { expect, test } from 'vitest';
import type { IntlShape } from 'react-intl';
import { toolLabel } from './tools';

const intl = { formatMessage: ({ id }: { id: string }, values?: { tool: string }) => values ? `${id} ${values.tool}` : id } as unknown as IntlShape;
const label = (toolName: string) => toolLabel(intl, { toolName, status: 'resolved' });

test('names a tool in UPPER_SNAKE_CASE', () => {
  expect(label('provider_list_orders')).toBe('chat.tool.done PROVIDER_LIST_ORDERS');
});

test('names a Composio tool without its generated connector prefix', () => {
  expect(label('cp-googlesh-1a2b3c4_BATCH_GET')).toBe('chat.tool.done BATCH_GET');
  expect(label('cp-googledo-1a2b3c4_CREATE_DOCUMENT')).toBe('chat.tool.done CREATE_DOCUMENT');
});

test('still describes built-in activity in words', () => {
  expect(label('documents_search_documents')).toBe('chat.tool.documents.done');
});
