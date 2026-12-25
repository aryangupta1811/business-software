// The worker's side of a PDF (P1.15 PR 2, design section 5; ADR 0055): the bell puts a job on the
// queue, and the job draws the stored data with the print template and keeps the file.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { documents, eq, withBusiness, type Database } from '@business-software/db';
import { documentHtml, FONT_FILES, type DocumentData } from '@business-software/print';
import type { BillLanguage, DocumentKind } from '@business-software/shared';
import type { Job, PgBoss } from 'pg-boss';
import { DATABASE } from '../database.module.js';
import { describeError } from '../errors.js';
import { QUEUE } from '../queue.module.js';
import { Bell, type DocumentRing } from './bell.js';

export const RENDER_QUEUE = 'document.render';
/** Where pg-boss puts a job that used up its tries, or whose worker died on the last one. */
const FAILED_QUEUE = 'document.render_failed';

/** `htmlToPdf` with this server's browser; tests pass one that fails or counts. */
export type HtmlToPdf = (html: string) => Promise<Buffer>;
export const HTML_TO_PDF = 'HTML_TO_PDF';

@Injectable()
export class DocumentJobs implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Documents');
  private bell: Bell | undefined;

  constructor(
    @Inject(QUEUE) private readonly boss: PgBoss,
    @Inject(DATABASE) private readonly database: Database,
    @Inject(HTML_TO_PDF) private readonly htmlToPdf: HtmlToPdf,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const { boss } = this;
    await boss.createQueue(FAILED_QUEUE, { retryLimit: 10, retryDelay: 5, retryBackoff: true });
    await boss.createQueue(RENDER_QUEUE, {
      retryLimit: 2,
      retryDelay: 1,
      // The renderer has its own time limit. This one is for a worker that died with the job.
      expireInSeconds: 60,
      deadLetter: FAILED_QUEUE,
    });
    // One job at a time (pg-boss's default), so one browser at a time.
    const workerId = await boss.work(RENDER_QUEUE, async ([job]: Job<DocumentRing>[]) => {
      if (job !== undefined) await this.make(job.data);
    });
    await boss.work(FAILED_QUEUE, async ([job]: Job<DocumentRing>[]) => {
      if (job === undefined) return;
      await this.finish(job.data, { status: 'failed' });
      this.logger.error(`Gave up on ${job.data.documentId}`);
    });
    this.bell = new Bell(this.database, (ring) => {
      // The document's id is the job's: however often it rings, there is one job for one PDF.
      boss
        .send(RENDER_QUEUE, ring, { id: ring.documentId })
        .then(() => {
          boss.notifyWorker(workerId);
        })
        .catch((error: unknown) => {
          this.logger.error(`Could not queue ${ring.documentId}: ${describeError(error)}`);
        });
    });
    await this.bell.listen();
  }

  /** Lets the PDF being made finish before the modules that own the queue and database close. */
  async beforeApplicationShutdown(): Promise<void> {
    this.bell?.close();
    await Promise.all([this.boss.offWork(RENDER_QUEUE), this.boss.offWork(FAILED_QUEUE)]);
  }

  private async make(ring: DocumentRing): Promise<void> {
    const started = Date.now();
    try {
      const [row] = await withBusiness(this.database.db, ring.businessId, (tx) =>
        tx
          .select({
            kind: documents.kind,
            data: documents.data,
            fileName: documents.fileName,
            status: documents.status,
          })
          .from(documents)
          .where(eq(documents.id, ring.documentId)),
      );
      // Already finished: a job can run twice, if its worker died just after keeping the file.
      if (row?.status !== 'waiting') return;
      const fonts = await fontUrls();
      const html = documentHtml(
        row.kind as DocumentKind,
        row.data as DocumentData[DocumentKind] & { language: BillLanguage },
        { title: row.fileName.replace(/\.pdf$/, ''), fontUrl: (file) => fonts.get(file) ?? '' },
      );
      // No transaction is open while the browser runs.
      await this.finish(ring, { status: 'ready', pdf: await this.htmlToPdf(html) });
      this.logger.log(`Made ${ring.documentId} in ${String(Date.now() - started)} ms`);
    } catch (error) {
      this.logger.warn(`Could not make ${ring.documentId}: ${describeError(error)}`);
      throw error;
    }
  }

  /** The database takes this only from `waiting`, so finishing twice changes nothing. */
  private async finish(
    { businessId, documentId }: DocumentRing,
    result: { status: 'ready'; pdf: Buffer } | { status: 'failed' },
  ): Promise<void> {
    await withBusiness(this.database.db, businessId, (tx) =>
      tx
        .update(documents)
        .set({ ...result, finishedAt: new Date() })
        .where(eq(documents.id, documentId)),
    );
  }
}

const require = createRequire(import.meta.url);

/** The six font files as `data:` URLs, read once: the page may load nothing. */
let fontCache: Promise<Map<string, string>> | undefined;
function fontUrls(): Promise<Map<string, string>> {
  fontCache ??= Promise.all(
    FONT_FILES.map(async ({ family, file }) => {
      const name = family.toLowerCase().replaceAll(' ', '-');
      const bytes = await readFile(require.resolve(`@fontsource/${name}/files/${file}`));
      return [file, `data:font/woff2;base64,${bytes.toString('base64')}`] as const;
    }),
  ).then((entries) => new Map(entries));
  return fontCache;
}
