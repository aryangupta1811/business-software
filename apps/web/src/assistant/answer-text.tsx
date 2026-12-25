import { useMemo, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { answerBlocks, type Align, type Block } from './answer-blocks';

/** `**bold**`; a marker still waiting for its end stays as it is. */
function inline(text: string): ReactNode {
  return text.split(/\*\*(?=\S)(.+?)\*\*/).map((part, index) =>
    index % 2 === 1 ? (
      <strong key={index} className="font-semibold">
        {part}
      </strong>
    ) : (
      part
    ),
  );
}

const ALIGN: Record<Align, string> = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
};

/** An answer, built as React elements: text from the shop can only ever show as text. */
export function AnswerText({ text }: { text: string }) {
  const blocks = useMemo(() => answerBlocks(text), [text]);
  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} />
      ))}
    </div>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case 'text':
      return <p className="whitespace-pre-line">{inline(block.lines.join('\n'))}</p>;
    case 'heading':
      return <p className="font-semibold">{inline(block.text)}</p>;
    case 'list': {
      const items = block.items.map((item, index) => <li key={index}>{inline(item)}</li>);
      const looks = 'flex flex-col gap-1 pl-5 marker:text-muted';
      return block.ordered ? (
        <ol start={block.start} className={cn('list-decimal', looks)}>
          {items}
        </ol>
      ) : (
        <ul className={cn('list-disc', looks)}>{items}</ul>
      );
    }
    case 'table':
      return (
        <div className="overflow-x-auto">
          <table className="w-full tabular-nums">
            <thead>
              <tr className="border-b border-border text-label text-muted">
                {block.head.map((cell, column) => (
                  <th
                    key={column}
                    scope="col"
                    className={cn('py-1.5 pr-4 font-medium', ALIGN[block.align[column] ?? 'left'])}
                  >
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, index) => (
                <tr key={index} className="border-b border-border last:border-0">
                  {row.map((cell, column) => (
                    <td
                      key={column}
                      className={cn('py-1.5 pr-4', ALIGN[block.align[column] ?? 'left'])}
                    >
                      {inline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}
