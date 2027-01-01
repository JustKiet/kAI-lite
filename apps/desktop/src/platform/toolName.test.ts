import { expect, test } from 'vitest';
import { displayToolName, matchesToolName } from './toolName';

test.each([
  ['read_range', 'READ_RANGE'],
  ['GET_ISSUE', 'GET_ISSUE'],
  ['GET_B2B_LEADS', 'GET_B2B_LEADS'],
  ['web-search', 'WEB_SEARCH'],
  ['listOrders', 'LIST_ORDERS'],
  ['getHTTPStatus', 'GET_HTTP_STATUS'],
  ['issues.create', 'ISSUES_CREATE'],
  ['Read issue', 'READ_ISSUE'],
  ['tìm_kiếm', 'TÌM_KIẾM'],
  ['--', '--'],
])('shows %s as %s', (name, shown) => expect(displayToolName(name)).toBe(shown));

test('filters by the displayed name, with spaces for underscores', () => {
  expect(matchesToolName('listOrders', ' list ord')).toBe(true);
  expect(matchesToolName('read_range', '')).toBe(true);
  expect(matchesToolName('read_range', 'write')).toBe(false);
});
