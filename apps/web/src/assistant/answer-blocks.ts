// An answer comes from a model that may write light Markdown, and it can quote anything the shop
// typed in. This knows paragraphs, headings, lists and tables; everything else (links, images,
// HTML) stays the plain text it is.
export type Align = 'left' | 'right' | 'center';

export type Block =
  | { kind: 'text'; lines: string[] }
  | { kind: 'heading'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: string[] }
  | { kind: 'table'; align: Align[]; head: string[]; rows: string[][] };

const HEADING = /^#{1,6}\s+(.+)$/;
const BULLET = /^\s*[-*•]\s+(.+)$/;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+(.+)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_LINE = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/;

/** The cells of `| a | b |`. A pipe inside a cell is written `\|`. */
const cellsOf = (line: string): string[] =>
  line
    .trim()
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replaceAll('\\|', '|').trim());

const alignOf = (cell: string): Align =>
  !cell.endsWith(':') ? 'left' : cell.startsWith(':') ? 'center' : 'right';

/** Splits an answer into blocks, line by line. Half an answer is fine: it is parsed again. */
export function answerBlocks(answer: string): Block[] {
  const blocks: Block[] = [];
  const lines = answer.split(/\r?\n/);
  // What the next plain line may join: a blank line ends it.
  let open: Block | null = null;
  const add = (block: Block) => {
    blocks.push(block);
    open = block;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const last = open as Block | null;
    if (line.trim() === '' || RULE.test(line)) {
      // A list may have blank lines between its points; a paragraph or table ends here.
      if (last?.kind !== 'list') open = null;
      continue;
    }
    if (TABLE_LINE.test(line)) {
      if (last?.kind === 'table') {
        last.rows.push(cellsOf(line));
        continue;
      }
      const rule = lines[index + 1] ?? '';
      if (TABLE_RULE.test(rule)) {
        add({ kind: 'table', head: cellsOf(line), align: cellsOf(rule).map(alignOf), rows: [] });
        index += 1;
        continue;
      }
    }
    const heading = HEADING.exec(line)?.[1];
    if (heading !== undefined) {
      blocks.push({ kind: 'heading', text: heading });
      open = null;
      continue;
    }
    const numbered = NUMBERED.exec(line);
    const item = numbered?.[2] ?? BULLET.exec(line)?.[1];
    if (item !== undefined) {
      const ordered = numbered !== null;
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(item);
      else add({ kind: 'list', ordered, start: Number(numbered?.[1] ?? 1), items: [item] });
      continue;
    }
    if (last?.kind === 'text') last.lines.push(line.trim());
    else add({ kind: 'text', lines: [line.trim()] });
  }
  return blocks;
}

/** While an answer is still being written, the last `**` may be waiting for its other half. */
export function closeBold(text: string): string {
  if (text.split('**').length % 2 === 1) return text;
  return text.endsWith('**') ? text.slice(0, -2) : `${text}**`;
}
