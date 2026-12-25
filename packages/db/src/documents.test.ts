// Integration test on a throwaway PostgreSQL (ADR 0013): what the `documents` table refuses by
// itself (P1.15 PR 2; ADR 0055), whatever the worker or the API gets wrong.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, type Database } from './client.js';
import { documents } from './schema.js';
import { withBusiness, withNewBusiness } from './tenancy.js';
import { insertTestBusiness, startTestDatabase, type TestDatabase } from './testing.js';

function failsWith(code: string, constraint?: string) {
  return {
    cause: expect.objectContaining({ code, ...(constraint && { constraint }) }) as unknown,
  };
}

const PDF = Buffer.from('%PDF-1.4 made up');

describe('the documents table', () => {
  let server: TestDatabase;
  let runtime: Database;
  type Shop = Awaited<ReturnType<typeof insertTestBusiness>>;
  let a: Shop;
  let b: Shop;

  const signUp = (name: string): Promise<Shop> =>
    withNewBusiness(runtime.db, (tx, businessId) => insertTestBusiness(tx, businessId, name));

  const request = (shop: Shop, overrides: Partial<typeof documents.$inferInsert> = {}) => ({
    kind: 'bill',
    subjectId: crypto.randomUUID(),
    contentHash: 'a'.repeat(64),
    data: { number: 'HO/26-27/1' },
    fileName: 'HO-26-27-1.pdf',
    createdBy: shop.ownerId,
    ...overrides,
  });

  async function add(shop: Shop, overrides: Partial<typeof documents.$inferInsert> = {}) {
    const [row] = await withBusiness(runtime.db, shop.businessId, (tx) =>
      tx.insert(documents).values(request(shop, overrides)).returning({ id: documents.id }),
    );
    if (row === undefined) throw new Error('no row');
    return row.id;
  }

  const change = (shop: Shop, id: string, values: Partial<typeof documents.$inferInsert>) =>
    withBusiness(runtime.db, shop.businessId, (tx) =>
      tx.update(documents).set(values).where(eq(documents.id, id)).returning({ id: documents.id }),
    );

  beforeAll(async () => {
    server = await startTestDatabase();
    runtime = createDatabase(server.runtimeUrl, vi.fn());
    a = await signUp('Sharma Kirana');
    b = await signUp('Gupta Medical');
  });

  afterAll(async () => {
    await runtime.close();
    await server.stop();
  });

  it('is finished once, and never changes after that', async () => {
    const id = await add(a);
    const ready = { status: 'ready', pdf: PDF, finishedAt: new Date() };
    expect(await change(a, id, ready)).toEqual([{ id }]);
    expect(await change(a, id, { ...ready, pdf: Buffer.from('another') })).toEqual([]);
    expect(await change(a, id, { status: 'failed', pdf: null })).toEqual([]);
    const rows = await withBusiness(runtime.db, a.businessId, (tx) =>
      tx.select().from(documents).where(eq(documents.id, id)),
    );
    expect(rows[0]).toMatchObject({ status: 'ready', pdf: PDF });
  });

  it('never changes what was asked for, not even while it waits', async () => {
    const id = await add(a);
    await expect(change(a, id, { data: {} })).rejects.toMatchObject(failsWith('42501'));
    await expect(change(a, id, { subjectId: a.ownerId })).rejects.toMatchObject(failsWith('42501'));
  });

  it('is ready exactly when it has a file', async () => {
    const id = await add(a);
    await expect(change(a, id, { status: 'ready', finishedAt: new Date() })).rejects.toMatchObject(
      failsWith('23514', 'documents_finished_check'),
    );
    await expect(change(a, id, { status: 'failed' })).rejects.toMatchObject(
      failsWith('23514', 'documents_finished_check'),
    );
  });

  it('keeps one row for the same paper, and lets a failed one be asked for again', async () => {
    const subjectId = crypto.randomUUID();
    const id = await add(a, { subjectId });
    await expect(add(a, { subjectId })).rejects.toMatchObject(
      failsWith('23505', 'documents_content_unique'),
    );
    // Different content is a different paper, and another shop's is its own.
    await add(a, { subjectId, contentHash: 'b'.repeat(64) });
    await add(b, { subjectId });
    await change(a, id, { status: 'failed', finishedAt: new Date() });
    expect(await add(a, { subjectId })).not.toBe(id);
  });

  it("can't be seen or finished by another business", async () => {
    const id = await add(a);
    const seen = await withBusiness(runtime.db, b.businessId, (tx) =>
      tx.select().from(documents).where(eq(documents.id, id)),
    );
    expect(seen).toEqual([]);
    expect(await change(b, id, { status: 'failed', finishedAt: new Date() })).toEqual([]);
    await expect(add(b, { createdBy: a.ownerId })).rejects.toMatchObject(
      failsWith('23503', 'documents_created_by_fk'),
    );
  });

  it('takes only a file name that is safe in a header', async () => {
    await expect(add(a, { fileName: 'a"\r\nSet-Cookie: x.pdf' })).rejects.toMatchObject(
      failsWith('23514', 'documents_file_name_check'),
    );
  });
});
