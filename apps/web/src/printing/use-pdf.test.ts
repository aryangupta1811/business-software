import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeApi, OWNER_SESSION, type FakeAnswer } from '../test/fake-api';
import { usePdf } from './use-pdf';

const PATH = '/api/bills/b1/pdf';
const asked = { body: { id: 'd1', status: 'waiting' } };
const waiting: FakeAnswer = { status: 202, body: { status: 'waiting' } };
const file: FakeAnswer = {
  body: '%PDF',
  headers: { 'content-disposition': 'attachment; filename="HO-26-27-1.pdf"' },
};

describe('usePdf', () => {
  /** The names of the files handed to the browser's downloads. */
  let downloads: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    downloads = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: () => 'blob:made-up', revokeObjectURL: vi.fn() }),
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push(this.download);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const start = () => {
    const { result } = renderHook(() => usePdf());
    act(() => void result.current.download(PATH));
    return result;
  };
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  test('looks every second until the PDF is made, then downloads it once', async () => {
    let looks = 0;
    const api = fakeApi(OWNER_SESSION, {
      [`POST ${PATH}`]: asked,
      [`GET ${PATH}/d1`]: () => (++looks < 3 ? waiting : file),
    });
    const pdf = start();
    await wait(500);
    expect(pdf.current.phase(PATH)).toBe('making');
    expect(downloads).toEqual([]);
    await wait(2_000);
    expect(pdf.current.phase(PATH)).toBe('done');
    expect(downloads).toEqual(['HO-26-27-1.pdf']);
    expect(looks).toBe(3);
    expect(api.sent('POST', PATH)).toHaveLength(1);
  });

  test('a second press while it is being made asks for nothing', async () => {
    const api = fakeApi(OWNER_SESSION, {
      [`POST ${PATH}`]: asked,
      [`GET ${PATH}/d1`]: waiting,
    });
    const pdf = start();
    act(() => void pdf.current.download(PATH));
    await wait(1_500);
    expect(api.sent('POST', PATH)).toHaveLength(1);
  });

  test('stops looking after half a minute and says it is still being made', async () => {
    fakeApi(OWNER_SESSION, { [`POST ${PATH}`]: asked, [`GET ${PATH}/d1`]: waiting });
    const pdf = start();
    await wait(31_000);
    expect(pdf.current.phase(PATH)).toBe('slow');
  });

  test.each<[string, Record<string, FakeAnswer>, string]>([
    [
      'the worker gave up',
      {
        [`POST ${PATH}`]: asked,
        [`GET ${PATH}/d1`]: { status: 409, body: { code: 'document_failed' } },
      },
      'failed',
    ],
    [
      'the hourly limit is reached',
      { [`POST ${PATH}`]: { status: 429, body: { code: 'too_many_documents' } } },
      'tooMany',
    ],
    ['the connection drops', { [`POST ${PATH}`]: { fail: true } }, 'offline'],
  ])('says so when %s', async (_name, routes, phase) => {
    fakeApi(OWNER_SESSION, routes);
    const pdf = start();
    await wait(100);
    expect(pdf.current.phase(PATH)).toBe(phase);
    expect(downloads).toEqual([]);
  });
});
