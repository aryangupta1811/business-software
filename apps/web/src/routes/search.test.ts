import { createMemoryHistory, createRouter } from '@tanstack/react-router';
import { expect, test } from 'vitest';
import { routeTree } from '../routeTree.gen';

/** What a page gets from its address: the router's own match, with nothing rendered. */
function searchOf(path: string): Record<string, unknown> {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const { pathname, search } = router.latestLocation;
  return { ...router.matchRoutes(pathname, search).at(-1)?.search };
}

// The router hands a page the address's own value for every key that the route's check left out.
test.each([
  ['/assistant?chat=garbage', 'chat'],
  ['/attendance/month?month=2026-13', 'month'],
  ['/attendance/month?userId=5', 'userId'],
  ['/bill?held=garbage', 'held'],
  ['/bills?from=garbage', 'from'],
  ['/bills?mine=garbage', 'mine'],
  ['/customers?tab=garbage', 'tab'],
  ['/gst?month=garbage', 'month'],
  ['/gst?span=garbage', 'span'],
  ['/gst?gstin=5', 'gstin'],
  ['/items?tab=garbage', 'tab'],
  ['/items?low=garbage', 'low'],
  ['/items/new?barcode=true', 'barcode'],
  ['/salary?month=garbage', 'month'],
  ['/salary/some-id?month=garbage', 'month'],
])('%s: a wrong value does not reach the page', (path, key) => {
  expect(searchOf(path)[key]).toBeUndefined();
});

test('a right value does', () => {
  expect(searchOf('/salary?month=2026-11')).toEqual({ month: '2026-11' });
  expect(searchOf('/gst?month=2026-11&span=quarter')).toMatchObject({
    month: '2026-11',
    span: 'quarter',
  });
  expect(searchOf('/items/new?barcode=8901234567890')).toEqual({ barcode: '8901234567890' });
});
