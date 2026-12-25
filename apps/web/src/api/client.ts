import type { FieldErrors } from '@business-software/shared';

/**
 * An answer the API gave instead of success. `code` is the API's error code (`email_taken`,
 * `invalid_body`, `not_logged_in`), or `network` when the server couldn't be reached at all.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly fields: FieldErrors = {},
    /** With `too_many_attempts`: when trying again is allowed (Module 00 #41). */
    readonly retryAt?: string,
    /** The rest of the answer, such as the item that already has a barcode. */
    readonly detail: Readonly<Record<string, unknown>> = {},
    /** With `busy` (a 503): the seconds the `Retry-After` header asks to wait (ADR 0041). */
    readonly retryAfterSeconds?: number,
  ) {
    super(`API answered ${String(status)} ${code}`);
  }
}

const REQUEST_TIMEOUT_MS = 15_000;
/** A file of a big quarter takes longer to make. */
const FILE_TIMEOUT_MS = 60_000;
/** A streamed answer may take minutes in all, but never goes this long without a word. */
const QUIET_STREAM_MS = 60_000;

// The session's CSRF token (ADR 0009), from `GET /api/session` or a login. Kept in memory only:
// a reload asks for it again.
let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

// Told when an answer says the session is locked or gone (#21, #29), or that this login no
// longer holds a permission or its old discount limit (P1.5: the owner changed it), so the
// screen can follow.
const authListeners = new Set<(code: string) => void>();

export function onAuthError(listener: (code: string) => void): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

// Told when the public demo shop refuses something (ADR 0016's 2026-11-24 note), so one banner can
// say why instead of every screen having to.
const demoListeners = new Set<() => void>();

export function onDemoRefused(listener: () => void): () => void {
  demoListeners.add(listener);
  return () => demoListeners.delete(listener);
}

const AUTH_CODES = new Set(['locked', 'not_logged_in', 'session_ended']);

/** Sends JSON to the API. Every failure becomes an `ApiError`. */
async function send(
  method: string,
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken !== null) headers['x-csrf-token'] = csrfToken;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      cache: 'no-store',
      signal,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  if (!response.ok) {
    const answer = (await response.json().catch(() => null)) as {
      code?: unknown;
      fields?: FieldErrors;
      retryAt?: string;
    } | null;
    const code = typeof answer?.code === 'string' ? answer.code : 'server';
    const lostAuth = response.status === 401 && AUTH_CODES.has(code);
    // A 403 `forbidden` means what this login may do changed since the screen was drawn; so does
    // `approval_required` when the screen saw no need to ask: its discount limit was lowered.
    const accessChanged =
      response.status === 403 && (code === 'forbidden' || code === 'approval_required');
    if (lostAuth || accessChanged) {
      for (const listener of authListeners) listener(code);
    }
    if (response.status === 403 && code === 'demo_refused') {
      for (const listener of demoListeners) listener();
    }
    const retryAfter = Number.parseInt(response.headers.get('retry-after') ?? '', 10);
    throw new ApiError(
      response.status,
      code,
      answer?.fields,
      answer?.retryAt,
      answer ?? {},
      Number.isSafeInteger(retryAfter) && retryAfter >= 0 ? retryAfter : undefined,
    );
  }
  return response;
}

/** Sends JSON to the API and reads JSON back. */
export async function apiRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await send(method, path, body, AbortSignal.timeout(REQUEST_TIMEOUT_MS));
  // A 204 has no body: null.
  return (await response.json().catch(() => null)) as T;
}

/**
 * Sends JSON and hands over the answer line by line as it arrives, one JSON value a line. A
 * connection that breaks or goes quiet, or a line cut short, is a `network` error.
 */
export async function* apiLines<T>(path: string, body: unknown): AsyncGenerator<T, void> {
  const quiet = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      quiet.abort();
    }, QUIET_STREAM_MS);
  };
  heard();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await send('POST', path, body, quiet.signal);
    reader = response.body?.getReader();
    // Holds back the first bytes of a letter whose last ones are still on the way.
    const decoder = new TextDecoder();
    let rest = '';
    for (;;) {
      const piece = await reader?.read().catch(() => {
        throw new ApiError(0, 'network');
      });
      heard();
      const lines = (rest + decoder.decode(piece?.value, { stream: true })).split('\n');
      const ended = piece?.done !== false;
      rest = ended ? '' : (lines.pop() ?? '');
      for (const line of lines) if (line.trim() !== '') yield parseLine(line) as T;
      if (ended) return;
    }
  } finally {
    clearTimeout(timer);
    // Whoever stopped listening early lets the connection go too.
    void reader?.cancel().catch(() => undefined);
  }
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    throw new ApiError(0, 'network');
  }
}

/** Asks for a file and hands it to the browser's downloads. Answers its name. */
export async function apiDownload(path: string, body: unknown): Promise<string> {
  return saveFile(await send('POST', path, body, AbortSignal.timeout(FILE_TIMEOUT_MS)));
}

/** Fetches a file that may still be being made (a `202`): false then, and nothing downloaded. */
export async function apiFile(path: string): Promise<boolean> {
  const response = await send('GET', path, undefined, AbortSignal.timeout(REQUEST_TIMEOUT_MS));
  if (response.status === 202) return false;
  await saveFile(response);
  return true;
}

async function saveFile(response: Response): Promise<string> {
  const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1];
  const file = await response.blob().catch(() => {
    throw new ApiError(0, 'network');
  });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name ?? '';
  link.click();
  // The browser may still be reading it when click() returns.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
  return link.download;
}
