// A small Excel writer (ADR 0053): an .xlsx file is a ZIP of XML files, and Node compresses and
// checksums by itself. Values only, no formulas. Text is always a text cell, so a customer called
// `=HYPERLINK(…)` stays a name; amounts are written as decimals made from whole numbers, so none
// passes through a float.
import { pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw } from 'node:zlib';

/**
 * What a column holds. Numbers are given as the app keeps them: money in paise, quantities in
 * thousandths, rates in basis points (shown as a percentage), dates as `YYYY-MM-DD`.
 */
export type ColumnKind = 'text' | 'money' | 'quantity' | 'rate' | 'count' | 'date';

export interface Column {
  title: string;
  kind: ColumnKind;
  /** In characters, about. */
  width: number;
}

/** One value for each column; null leaves the cell empty. */
export type Row = readonly (string | number | null)[];

/** Excel's own limit, the heading row included. */
const MAX_ROWS = 1_048_576;

/** Positions in `cellXfs` below. */
const STYLES: Record<ColumnKind | 'heading', number> = {
  text: 1,
  heading: 2,
  money: 3,
  quantity: 4,
  date: 5,
  rate: 0,
  count: 0,
};

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

// quotePrefix: text stays text even when someone edits the cell.
const STYLE_SHEET = `${HEAD}<styleSheet xmlns="${MAIN}">
<numFmts count="3"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="#,##0.000"/><numFmt numFmtId="166" formatCode="dd\\-mmm\\-yyyy"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" quotePrefix="1" applyNumberFormat="1" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
</styleSheet>`;

/** Text for XML: what XML can't hold at all (control characters, half a surrogate pair) goes. */
function escapeXml(text: string): string {
  return text
    .replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 12345 with 2 places is "123.45", from the digits alone. */
function decimal(value: number, places: number): string {
  if (!Number.isSafeInteger(value)) throw new RangeError(`Not a whole number: ${String(value)}`);
  const digits = String(Math.abs(value)).padStart(places + 1, '0');
  return `${value < 0 ? '-' : ''}${digits.slice(0, -places)}.${digits.slice(-places)}`;
}

/** Excel counts days; its day 0 is 30 December 1899, for every date after February 1900. */
function dayNumber(date: string): number {
  const day = (Date.parse(`${date}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;
  if (!Number.isInteger(day)) throw new RangeError(`Not a date: ${date}`);
  return day;
}

/** 0 is A, 26 is AA. */
function columnName(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : columnName(Math.floor(index / 26) - 1) + letter;
}

function numberText(kind: ColumnKind, value: string | number): string {
  if (kind === 'date' && typeof value === 'string') return String(dayNumber(value));
  if (typeof value !== 'number') throw new TypeError(`A ${kind} column can't hold text`);
  if (kind === 'money' || kind === 'rate') return decimal(value, 2);
  if (kind === 'quantity') return decimal(value, 3);
  return String(value);
}

function rowXml(columns: readonly Column[], row: Row, number: number, heading: boolean): string {
  const cells = row.map((value, index) => {
    const column = columns[index];
    if (column === undefined) throw new RangeError('A row has more cells than there are columns');
    if (value === null) return '';
    const at = `<c r="${columnName(index)}${String(number)}"`;
    if (heading || column.kind === 'text') {
      const style = String(STYLES[heading ? 'heading' : 'text']);
      return `${at} s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
    }
    return `${at} s="${String(STYLES[column.kind])}"><v>${numberText(column.kind, value)}</v></c>`;
  });
  return `<row r="${String(number)}">${cells.join('')}</row>`;
}

interface Part {
  name: string;
  checksum: number;
  size: number;
  compressed: Buffer;
}

async function compress(name: string, text: AsyncIterable<string> | string[]): Promise<Part> {
  let checksum = 0;
  let size = 0;
  const chunks: Buffer[] = [];
  await pipeline(
    text,
    async function* (source: AsyncIterable<string> | string[]) {
      for await (const piece of source) {
        const bytes = Buffer.from(piece);
        checksum = crc32(bytes, checksum);
        size += bytes.length;
        yield bytes;
      }
    },
    createDeflateRaw(),
    async (source: AsyncIterable<Buffer>) => {
      for await (const chunk of source) chunks.push(chunk);
    },
  );
  return { name, checksum, size, compressed: Buffer.concat(chunks) };
}

/** The ZIP container (PKWARE's APPNOTE, without ZIP64): each part, then the list of parts. */
function zip(parts: readonly Part[]): Buffer {
  const pieces: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name);
    // From "version needed" to "extra length": the same in both places a part is described.
    const facts = Buffer.alloc(26);
    facts.writeUInt16LE(20, 0);
    facts.writeUInt16LE(8, 4); // deflate
    facts.writeUInt16LE(0x21, 8); // 1 January 1980: the file doesn't depend on the clock
    facts.writeUInt32LE(part.checksum, 10);
    facts.writeUInt32LE(part.compressed.length, 14);
    facts.writeUInt32LE(part.size, 18);
    facts.writeUInt16LE(name.length, 22);

    const local = [Buffer.from('PK\x03\x04'), facts, name, part.compressed];
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    directory.push(Buffer.from('PK\x01\x02\x14\x00'), facts, rest, name);
    for (const piece of local) offset += piece.length;
    pieces.push(...local);
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(parts.length, 4);
  end.writeUInt16LE(parts.length, 6);
  end.writeUInt32LE(list.length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...pieces, list, Buffer.from('PK\x05\x06'), end]);
}

/**
 * One file. Add its sheets one after another, then `finish`. A sheet's rows come in batches, which
 * are compressed as they arrive, so only the compressed file stays in memory.
 */
export class Workbook {
  private readonly names: string[] = [];
  private readonly sheets: Part[] = [];

  /** A list: the columns' titles, frozen at the top, then the rows. */
  async addList(
    name: string,
    columns: readonly Column[],
    batches: AsyncIterable<readonly Row[]> | Iterable<readonly Row[]>,
  ): Promise<void> {
    async function* rows(): AsyncGenerator<{ row: Row; heading: boolean }[]> {
      yield [{ row: columns.map((column) => column.title), heading: true }];
      for await (const batch of batches) yield batch.map((row) => ({ row, heading: false }));
    }
    await this.add(name, columns, rows(), true);
  }

  /** A page of short tables and notes: rows with `heading` are bold text. */
  async addPage(
    name: string,
    columns: readonly Omit<Column, 'title'>[],
    rows: readonly { row: Row; heading?: boolean }[],
  ): Promise<void> {
    const titled = columns.map((column) => ({ ...column, title: '' }));
    const all = rows.map(({ row, heading = false }) => ({ row, heading }));
    await this.add(name, titled, [all], false);
  }

  private async add(
    name: string,
    columns: readonly Column[],
    batches:
      AsyncIterable<{ row: Row; heading: boolean }[]> | Iterable<{ row: Row; heading: boolean }[]>,
    frozen: boolean,
  ): Promise<void> {
    async function* text(): AsyncGenerator<string> {
      const pane = '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>';
      const widths = columns.map(
        ({ width }, index) =>
          `<col min="${String(index + 1)}" max="${String(index + 1)}" width="${String(width)}" customWidth="1"/>`,
      );
      yield `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0">${frozen ? pane : ''}</sheetView></sheetViews><cols>${widths.join('')}</cols><sheetData>`;
      let number = 0;
      for await (const batch of batches) {
        if (number + batch.length > MAX_ROWS) throw new RangeError(`Too many rows for ${name}`);
        yield batch.map(({ row, heading }) => rowXml(columns, row, ++number, heading)).join('');
      }
      yield '</sheetData></worksheet>';
    }
    this.names.push(name);
    this.sheets.push(await compress(`xl/worksheets/sheet${String(this.names.length)}.xml`, text()));
  }

  async finish(): Promise<Buffer> {
    const each = (line: (name: string, number: string) => string) =>
      this.names.map((name, index) => line(name, String(index + 1))).join('');
    const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
    const styles = String(this.names.length + 1);
    const fixed: [string, string][] = [
      [
        '[Content_Types].xml',
        `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>${each((_name, number) => `<Override PartName="/xl/worksheets/sheet${number}.xml" ContentType="${type}.worksheet+xml"/>`)}</Types>`,
      ],
      [
        '_rels/.rels',
        `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ],
      [
        'xl/workbook.xml',
        `<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets>${each((name, number) => `<sheet name="${escapeXml(name)}" sheetId="${number}" r:id="rId${number}"/>`)}</sheets></workbook>`,
      ],
      [
        'xl/_rels/workbook.xml.rels',
        `<Relationships xmlns="${PACKAGE}/relationships">${each((_name, number) => `<Relationship Id="rId${number}" Type="${RELATIONS}/worksheet" Target="worksheets/sheet${number}.xml"/>`)}<Relationship Id="rId${styles}" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>`,
      ],
    ];
    const parts: Part[] = [];
    for (const [name, xml] of fixed) parts.push(await compress(name, [HEAD + xml]));
    parts.push(await compress('xl/styles.xml', [STYLE_SHEET]));
    return zip([...parts, ...this.sheets]);
  }
}
