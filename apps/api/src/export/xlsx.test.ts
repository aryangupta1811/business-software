import { describe, expect, it } from 'vitest';
import { readXlsx } from '../testing/read-xlsx.js';
import { Workbook, type Column, type Row } from './xlsx.js';

const NAME: Column = { title: 'Name', kind: 'text', width: 20 };

async function oneList(columns: Column[], rows: Row[]) {
  const book = new Workbook();
  await book.addList('List', columns, [rows]);
  return readXlsx(await book.finish()).get('List');
}

describe('Workbook', () => {
  it('writes each kind of value exactly', async () => {
    const columns: Column[] = [
      NAME,
      { title: 'Amount', kind: 'money', width: 12 },
      { title: 'Quantity', kind: 'quantity', width: 12 },
      { title: 'Rate', kind: 'rate', width: 8 },
      { title: 'Bills', kind: 'count', width: 8 },
      { title: 'Date', kind: 'date', width: 12 },
    ];
    const sheet = await oneList(columns, [
      ['Rice', 1_234_567_89, 2_500, 25, 7, '2026-12-25'],
      ['Return', -5, -1, 1800, 0, '2024-02-29'],
      [null, 0, null, 0, null, null],
      ['Biggest', Number.MAX_SAFE_INTEGER, null, null, null, null],
    ]);
    expect(sheet).toEqual([
      ['Name', 'Amount', 'Quantity', 'Rate', 'Bills', 'Date'],
      ['Rice', 1234567.89, 2.5, 0.25, 7, 46_381],
      ['Return', -0.05, -0.001, 18, 0, 45_351],
      [null, 0, null, 0],
      ['Biggest', 90071992547409.91],
    ]);
  });

  // The formula cases: as text cells they are never run, whatever they start with.
  it.each([
    '=HYPERLINK("http://example.com","Pay")',
    '+1',
    '-1',
    '@SUM(A1)',
    '0401',
    'A & B <Traders> "Co"',
    'गुप्ता ट्रेडर्स',
    'क्‍ष 🎉',
    '  two  spaces  ',
    'line\nbreak',
    '&lt;',
  ])('keeps %j as the same text', async (text) => {
    expect(await oneList([NAME], [[text]])).toEqual([['Name'], [text]]);
  });

  it('drops only what XML can not hold', async () => {
    expect(await oneList([NAME], [['a\u0000b\u001fc\ud800d\uffffe']])).toEqual([
      ['Name'],
      ['abcde'],
    ]);
  });

  it('keeps the order of sheets, rows and columns past Z', async () => {
    const book = new Workbook();
    const wide = Array.from({ length: 28 }, (_, index) => ({ ...NAME, title: String(index) }));
    await book.addPage('First & last', [NAME], [{ row: ['Title'], heading: true }, { row: ['x'] }]);
    await book.addList('Wide', wide, [[wide.map(({ title }) => title)], [], [['next']]]);
    const sheets = readXlsx(await book.finish());
    expect([...sheets.keys()]).toEqual(['First & last', 'Wide']);
    expect(sheets.get('First & last')).toEqual([['Title'], ['x']]);
    const titles = wide.map(({ title }) => title);
    expect(sheets.get('Wide')).toEqual([titles, titles, ['next']]);
  });

  it('refuses a value that does not fit its column', async () => {
    const money: Column = { title: 'Amount', kind: 'money', width: 12 };
    await expect(oneList([money], [['12']])).rejects.toThrow(TypeError);
    await expect(oneList([money], [[0.5]])).rejects.toThrow(RangeError);
    await expect(oneList([money], [[1, 2]])).rejects.toThrow(RangeError);
  });

  it('fails when its rows fail', async () => {
    async function* broken(): AsyncGenerator<Row[]> {
      yield [['one']];
      await Promise.resolve();
      throw new Error('The database went away');
    }
    await expect(new Workbook().addList('List', [NAME], broken())).rejects.toThrow('went away');
  });
});
