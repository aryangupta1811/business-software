import {
  effectivePermissions,
  PERMISSIONS,
  type ActiveSession,
  type SessionView,
} from '@business-software/shared';
import { createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { App } from '../app';
import { createQueryClient } from '../query-client';
import { createAppRouter } from '../router';

// Made-up IDs and names, never real ones.
export const OWNER_SESSION: ActiveSession = {
  state: 'active',
  user: { id: '00000000-0000-4000-8000-000000000001', role: 'owner', name: 'Ravi Sharma' },
  business: { id: '00000000-0000-4000-8000-000000000002', name: 'Sharma Medical' },
  branch: { id: '00000000-0000-4000-8000-000000000003', code: 'HO', name: 'Main shop' },
  csrfToken: 'made-up-csrf-token',
  idleMinutes: 5,
  emailConfirmed: true,
  emailLimited: false,
  discountLimitBasisPoints: null,
  permissions: [...PERMISSIONS],
  printing: { receiptSize: 80, autoPrint: true },
};

export const STAFF_SESSION: ActiveSession = {
  ...OWNER_SESSION,
  user: { id: '00000000-0000-4000-8000-000000000004', role: 'staff', name: 'Meena' },
  idleMinutes: 30,
  discountLimitBasisPoints: 0,
  permissions: effectivePermissions({ added: [], removed: [] }),
};

export interface FakeAnswer {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** The connection drops: `fetch` rejects, as it does with no network. */
  fail?: boolean;
  /** An answer that arrives piece by piece (`test/fake-assistant.ts`), instead of `body`. */
  stream?: ReadableStream<Uint8Array>;
  /** The answer comes only after this promise settles (a request still on its way). */
  wait?: Promise<unknown>;
}

/**
 * Stands in for the API: `routes` maps "METHOD /path" to an answer (or a function making one).
 * `GET /api/session` answers `session`, an unlisted `GET /api/holidays` an empty calendar; anything else unlisted answers the health check. A
 * route function gets the request body and the URL.
 */
export function fakeApi(
  session: SessionView,
  routes: Record<string, FakeAnswer | ((body: unknown, url: string) => FakeAnswer)> = {},
) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    // A route listed without its query string answers every query (`GET /api/staff?...`).
    const route = routes[`${method} ${url}`] ?? routes[`${method} ${url.split('?')[0] ?? url}`];
    const answer =
      typeof route === 'function'
        ? route(body, url)
        : (route ??
          (url === '/api/session'
            ? { body: session }
            : // The Settings page lists the shop holidays; most tests have none.
              method === 'GET' && url.startsWith('/api/holidays')
              ? { body: [] }
              : // The home page asks for the branch picker, the dashboard and, for staff, held bills
                // and their month (P2.9, P2.10): a test that isn't about them gets an empty picker,
                // nothing hidden or held, and widgets that are still loading.
                method === 'GET' && url === '/api/branches/picker'
                ? { body: [] }
                : method === 'GET' && url === '/api/held-bills'
                  ? { body: [] }
                  : method === 'GET' && url === '/api/dashboard/layout'
                    ? { body: { hidden: [] } }
                    : method === 'GET' &&
                        (url.startsWith('/api/dashboard/') ||
                          url.startsWith('/api/attendance/month'))
                      ? { body: null, wait: new Promise(() => undefined) }
                      : { body: { status: 'ok', database: 'ok' } }));
    const status = answer.status ?? 200;
    if (answer.fail === true) return Promise.reject(new TypeError('fetch failed'));
    const response =
      status === 204
        ? new Response(null, { status })
        : answer.stream !== undefined
          ? new Response(answer.stream, { status })
          : Response.json(answer.body ?? null, { status, headers: answer.headers ?? {} });
    return answer.wait === undefined ? Promise.resolve(response) : answer.wait.then(() => response);
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    /** The requests sent to `METHOD /path`, as [body, headers]. */
    sent(method: string, path: string) {
      return fetchMock.mock.calls
        .filter(([url, init]) => url === path && (init?.method ?? 'GET') === method)
        .map(([, init]) => ({
          body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
          headers: (init?.headers ?? {}) as Record<string, string>,
        }));
    },
  };
}

export function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App router={createAppRouter(history)} queryClient={createQueryClient()} />);
  return history;
}
