// Real PDFs from a real browser: the Chrome installed on this computer, or CHROMIUM_PATH.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { htmlToPdf } from './chromium.js';

const executablePath = process.env.CHROMIUM_PATH;

describe('htmlToPdf', () => {
  let server: Server;
  let url: string;
  const asked: string[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      asked.push(request.url ?? '');
      response.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(() => {
    server.close();
  });

  it('makes a PDF, with a page for each printed page', async () => {
    const pdf = await htmlToPdf(
      '<style>@page{size:A4}</style><p>one</p><p style="break-before:page">two</p>',
      { executablePath },
    );
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdf.toString('latin1');
    expect(text).toMatch(/\/Count 2\b/);
    // A4 in points.
    expect(text).toMatch(/\/MediaBox \[0 0 59[45](\.\d+)? 84[12](\.\d+)?\]/);
  });

  it("runs no script and asks for nothing, even if a page's own rules let it", async () => {
    const pdf = await htmlToPdf(
      `<img src="${url}/img"><link rel="stylesheet" href="${url}/css"><iframe src="${url}/frame">
       </iframe><script>fetch('${url}/js'); document.body.style.breakAfter = 'page';
       document.body.insertAdjacentHTML('beforeend', '<p style="break-before:page">x</p>')</script>
       <p>text</p>`,
      { executablePath },
    );
    expect(asked).toEqual([]);
    expect(pdf.toString('latin1')).toMatch(/\/Count 1\b/);
  });

  it('gives up at the time limit instead of hanging', async () => {
    const started = Date.now();
    await expect(
      htmlToPdf(`<p>${'word '.repeat(3_000_000)}</p>`, { executablePath, timeoutMs: 1_500 }),
    ).rejects.toThrow(/longer than 1500 ms|Timeout 1500ms/);
    expect(Date.now() - started).toBeLessThan(6_000);
  });
});
