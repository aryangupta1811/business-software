// How the API tells the worker that a PDF is wanted (ADR 0055). The API can't put a job on the
// queue itself, because it doesn't have the queue's login (ADR 0022). It says so on a PostgreSQL
// channel instead, in the transaction that stores the request, so the bell rings only if the request
// is really there. The message is two ids, never anything a shop typed.
import { Logger } from '@nestjs/common';
import { sql, type Database, type Transaction } from '@business-software/db';
import { z } from 'zod';
import { describeError } from '../errors.js';

const CHANNEL = 'document_requested';

export const documentRingSchema = z.strictObject({ businessId: z.uuid(), documentId: z.uuid() });
export type DocumentRing = z.infer<typeof documentRingSchema>;

export async function ringBell(
  tx: Transaction,
  businessId: string,
  documentId: string,
): Promise<void> {
  const ring: DocumentRing = { businessId, documentId };
  await tx.execute(sql`select pg_notify(${CHANNEL}, ${JSON.stringify(ring)})`);
}

/** How long to wait before listening again after the connection is lost. */
const RETRY_MS = 5_000;
/** How often to ask the connection if it is still there: a dead network says nothing by itself. */
const HEARTBEAT_MS = 30_000;

/**
 * Listens on one connection of the pool until `close()`, and again after losing it. A ring while
 * nobody listens is lost, which is why the API rings on every look at a waiting PDF.
 */
export class Bell {
  private readonly logger = new Logger('Bell');
  private closed = false;
  private timer: NodeJS.Timeout | undefined;
  /** Ends the current connection, if there is one. */
  private hangUp: ((error?: Error) => void) | undefined;

  constructor(
    private readonly database: Database,
    private readonly onRing: (ring: DocumentRing) => void,
  ) {}

  /** Never fails: a database that isn't there yet is tried again, as everywhere in the worker. */
  async listen(): Promise<void> {
    try {
      const client = await this.database.pool.connect();
      const hangUp = (error?: Error) => {
        if (this.hangUp !== hangUp) return;
        this.hangUp = undefined;
        clearTimeout(this.timer);
        client.removeAllListeners('notification');
        // Destroyed, not given back: the next user of the pool must not get a listening one.
        client.release(error ?? true);
        if (error === undefined || this.closed) return;
        this.logger.warn(`Lost the connection: ${describeError(error)}`);
        this.again();
      };
      this.hangUp = hangUp;
      client.on('error', hangUp);
      client.on('notification', ({ payload }) => {
        const ring = documentRingSchema.safeParse(parse(payload));
        if (ring.success) this.onRing(ring.data);
      });
      await client.query(`listen ${CHANNEL}`);
      const beat = () => {
        this.timer = setTimeout(() => {
          client.query('select 1').then(beat, hangUp);
        }, HEARTBEAT_MS);
      };
      beat();
      if (this.isClosed()) hangUp();
    } catch (error) {
      if (this.hangUp !== undefined) {
        this.hangUp(error instanceof Error ? error : new Error('listen failed'));
        return;
      }
      if (this.closed) return;
      this.logger.warn(`Can't listen for PDF requests: ${describeError(error)}`);
      this.again();
    }
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.hangUp?.();
  }

  private isClosed(): boolean {
    return this.closed;
  }

  private again(): void {
    this.timer = setTimeout(() => void this.listen(), RETRY_MS);
  }
}

function parse(payload: string | undefined): unknown {
  try {
    return JSON.parse(payload ?? '');
  } catch {
    return undefined;
  }
}
