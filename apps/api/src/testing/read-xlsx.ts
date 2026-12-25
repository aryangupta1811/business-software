// Reads back what `src/export/xlsx.ts` writes: every sheet's cells, as text and numbers. It checks
// the ZIP as strictly as Excel does (the list of parts, each part's place, size and checksum).
import { crc32, inflateRawSync } from 'node:zlib';

export type ReadCell = string | number | null;

function unzip(file: Buffer): Map<string, string> {
  const end = file.length - 22;
  if (file.readUInt32LE(end) !== 0x06054b50) throw new Error('No end of the ZIP');
  const parts = new Map<string, string>();
  let at = file.readUInt32LE(end + 16);
  if (at + file.readUInt32LE(end + 12) !== end) throw new Error('The list of parts is misplaced');
  for (let left = file.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (file.readUInt32LE(at) !== 0x02014b50) throw new Error('Not a part in the list');
    const nameLength = file.readUInt16LE(at + 28);
    const name = file.toString('utf8', at + 46, at + 46 + nameLength);
    const local = file.readUInt32LE(at + 42);
    if (file.readUInt32LE(local) !== 0x04034b50) throw new Error(`${name} is misplaced`);
    // The two descriptions of a part agree.
    if (!file.subarray(at + 6, at + 32).equals(file.subarray(local + 4, local + 30))) {
      throw new Error(`${name} is described in two ways`);
    }
    const start = local + 30 + nameLength;
    const bytes = inflateRawSync(file.subarray(start, start + file.readUInt32LE(at + 20)));
    if (bytes.length !== file.readUInt32LE(at + 24)) throw new Error(`${name}: wrong size`);
    if (crc32(bytes) !== file.readUInt32LE(at + 16)) throw new Error(`${name}: wrong checksum`);
    parts.set(name, bytes.toString('utf8'));
    at += 46 + nameLength;
  }
  return parts;
}

const unescape = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

function cells(xml: string): ReadCell[][] {
  return [...xml.matchAll(/<row r="\d+">(.*?)<\/row>/gs)].map(([, row = '']) => {
    const read: ReadCell[] = [];
    for (const [, letters = '', body = ''] of row.matchAll(
      /<c r="([A-Z]+)\d+"[^>]*>(.*?)<\/c>/gs,
    )) {
      let column = 0;
      for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
      while (read.length < column - 1) read.push(null);
      const text = /<t [^>]*>(.*)<\/t>/s.exec(body)?.[1];
      read.push(text === undefined ? Number(/<v>(.*)<\/v>/.exec(body)?.[1]) : unescape(text));
    }
    return read;
  });
}

/** Every sheet by name, in the order of the tabs. */
export function readXlsx(file: Buffer): Map<string, ReadCell[][]> {
  const parts = unzip(file);
  const names = [...(parts.get('xl/workbook.xml') ?? '').matchAll(/<sheet name="([^"]*)"/g)];
  return new Map(
    names.map(([, name = ''], index) => [
      unescape(name),
      cells(parts.get(`xl/worksheets/sheet${String(index + 1)}.xml`) ?? ''),
    ]),
  );
}
