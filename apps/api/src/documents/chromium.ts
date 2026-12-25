// HTML to an A4 PDF with headless Chromium (ADRs 0014, 0055). A browser is started for one
// document and killed after it, whatever happened: the worker holds no browser's memory while it
// waits, and a page that hangs or leaks can't outlive its job.
import { chromium } from 'playwright-core';

export interface ChromiumOptions {
  /** The browser to run; without one, the Chrome installed on this computer. */
  executablePath?: string | undefined;
  /** From starting the browser to the finished file. */
  timeoutMs?: number;
}

/** A page takes well under a second; the rest is a slow start on a busy server. */
const TIMEOUT_MS = 15_000;

/**
 * Chromium's own sandbox needs rights a container doesn't have, so in the worker's image the
 * container is the sandbox: no root, no Linux capabilities, no way to gain any (compose.yaml). The
 * page itself has no script and no network. `disable-dev-shm-usage`: Docker's /dev/shm is 64 MB.
 */
const ARGS = ['--disable-dev-shm-usage', '--disable-gpu'];

export async function htmlToPdf(html: string, options: ChromiumOptions = {}): Promise<Buffer> {
  const { executablePath, timeoutMs = TIMEOUT_MS } = options;
  const deadline = Date.now() + timeoutMs;
  const sandbox = executablePath === undefined;
  // A server and not `launch()`, because only a server can be killed; closing asks the browser.
  const server = await chromium.launchServer({
    ...(sandbox ? { channel: 'chrome' } : { executablePath }),
    // The zygote only starts sandboxed processes: without a sandbox it is memory for nothing, and
    // with one, Chromium on Linux refuses to start without it.
    args: sandbox ? ARGS : [...ARGS, '--no-zygote'],
    chromiumSandbox: sandbox,
    host: '127.0.0.1',
    timeout: timeoutMs,
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      print(server.wsEndpoint(), html),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => {
            reject(new Error(`The PDF took longer than ${String(timeoutMs)} ms`));
          },
          Math.max(0, deadline - Date.now()),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await server.kill();
  }
}

async function print(endpoint: string, html: string): Promise<Buffer> {
  const browser = await chromium.connect(endpoint);
  const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
  // `documentHtml` allows no requests either; this holds whatever the HTML says.
  await context.route('**', (route) => route.abort());
  const page = await context.newPage();
  // 'load' waits for the fonts too: they are inside the page, and `font-display: block`.
  await page.setContent(html, { waitUntil: 'load' });
  return page.pdf({ preferCSSPageSize: true, printBackground: true });
}
