import { render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { answerBlocks, closeBold } from './answer-blocks';
import { AnswerText } from './answer-text';

const show = (text: string) => render(<AnswerText text={text} />).container;

test('paragraphs, bold and lists', () => {
  const box = show(
    'Sales were **₹1,200** today.\nThat is 3 bills.\n\n## By item\n- **Rice**: 5 kg\n- Dal\n\n1. First\n2) Second',
  );
  const [first] = box.querySelectorAll('p');
  expect(first?.textContent).toBe('Sales were ₹1,200 today.\nThat is 3 bills.');
  expect(within(box).getByText('₹1,200').tagName).toBe('STRONG');
  expect(within(box).getByText('By item').tagName).toBe('P');
  const [bullets, numbers] = screen.getAllByRole('list');
  expect(bullets?.tagName).toBe('UL');
  expect(bullets?.children).toHaveLength(2);
  expect(numbers?.tagName).toBe('OL');
  expect(numbers).toHaveTextContent('FirstSecond');
});

test('a table with its columns the way the answer lined them up', () => {
  show('| Item | Sold |\n|:---|---:|\n| Rice | **5 kg** |\n| A\\|B | 2 |');
  expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
    'Item',
    'Sold',
  ]);
  expect(screen.getByRole('cell', { name: '5 kg' })).toHaveClass('text-right');
  expect(screen.getByRole('cell', { name: 'A|B' })).toHaveClass('text-left');
});

test('text from the shop only ever shows as text', () => {
  const nasty = [
    '<img src=x onerror="alert(1)">',
    '<script>alert(1)</script>',
    '[click](javascript:alert(1))',
    '![pic](https://example.com/a.png)',
    'https://example.com',
  ];
  const box = show(nasty.map((line) => `- **Item**: ${line}`).join('\n'));
  expect(box.querySelectorAll('a, img, script, iframe')).toHaveLength(0);
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(
    nasty.map((line) => `Item: ${line}`),
  );
});

test('bold shows as bold while its end is still on the way', () => {
  expect(closeBold('Rice sold **5')).toBe('Rice sold **5**');
  expect(closeBold('Rice sold **')).toBe('Rice sold ');
  expect(closeBold('**Rice** sold 5')).toBe('**Rice** sold 5');
  expect(closeBold('')).toBe('');
});

test('half-written Markdown stays readable text', () => {
  expect(show('Rice sold **5').textContent).toBe('Rice sold **5');
  // The table's second line isn't here yet.
  expect(answerBlocks('| Item | Sold |')).toEqual([{ kind: 'text', lines: ['| Item | Sold |'] }]);
  expect(answerBlocks('')).toEqual([]);
  // A price of -5 or 1.5 kg at the start of a line is not a list.
  expect(answerBlocks('-5\n1.5 kg')).toEqual([{ kind: 'text', lines: ['-5', '1.5 kg'] }]);
});
