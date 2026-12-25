// Integration test on a throwaway PostgreSQL (ADR 0013): migration 0023 moves every shop that
// printed its bills in Hinglish to English, leaves the others alone, and then refuses Hinglish
// (owner, 2026-12-23: Hinglish removed; `00` #25, NFR 7).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from './migrate.js';
import { startTestDatabase, type TestDatabase } from './testing.js';

describe('migration 0023 on a database that already has shops printing in Hinglish', () => {
  let server: TestDatabase;
  let admin: Pool;
  let owner: Pool;
  let scratch: string;

  const urlOf = (base: string, database: string) => {
    const url = new URL(base);
    url.pathname = `/${database}`;
    return url.toString();
  };

  beforeAll(async () => {
    server = await startTestDatabase();
    const root = new Pool({ connectionString: server.adminUrl });
    await root.query('create database before_0023 owner app_owner');
    await root.end();
    // Everything up to 0022, as production has it.
    const migrations = fileURLToPath(new URL('../migrations', import.meta.url));
    scratch = mkdtempSync(join(tmpdir(), 'migrations-0022-'));
    cpSync(migrations, scratch, { recursive: true });
    const journalFile = join(scratch, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as {
      entries: { idx: number }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 22);
    writeFileSync(journalFile, JSON.stringify(journal), { encoding: 'utf8' });
    owner = new Pool({ connectionString: urlOf(server.ownerUrl, 'before_0023'), max: 1 });
    await migrate(drizzle(owner), { migrationsFolder: scratch });
    admin = new Pool({ connectionString: urlOf(server.adminUrl, 'before_0023'), max: 1 });
  });

  afterAll(async () => {
    await admin.end();
    await owner.end();
    rmSync(scratch, { recursive: true, force: true });
    await server.stop();
  });

  it('moves Hinglish shops to English, keeps the rest, and refuses Hinglish afterwards', async () => {
    for (const [name, language] of [
      ['Hinglish shop', 'hi-Latn'],
      ['Hindi shop', 'hi'],
      ['English shop', 'en'],
    ] as const) {
      await admin.query(
        `insert into businesses (name, business_type, phone, gst_status, features, bill_language)
         values ($1, 'kirana', '9111111111', 'unregistered', '{}', $2)`,
        [name, language],
      );
    }

    // The trap (ADR 0027): the migration role sees no rows under FORCE ROW LEVEL SECURITY.
    const seen = await owner.query<{ n: number }>('select count(*)::int as n from businesses');
    expect(seen.rows[0]?.n).toBe(0);

    await runMigrations(urlOf(server.ownerUrl, 'before_0023'));

    const rows = await admin.query<{ name: string; bill_language: string }>(
      'select name, bill_language from businesses order by name',
    );
    expect(rows.rows).toEqual([
      { name: 'English shop', bill_language: 'en' },
      { name: 'Hindi shop', bill_language: 'hi' },
      { name: 'Hinglish shop', bill_language: 'en' },
    ]);

    await expect(
      admin.query(`update businesses set bill_language = 'hi-Latn' where name = 'Hindi shop'`),
    ).rejects.toMatchObject({ code: '23514', constraint: 'businesses_bill_language_check' });

    // Row-level security is forced again.
    const state = await admin.query<{ relforcerowsecurity: boolean }>(
      `select relforcerowsecurity from pg_class where relname = 'businesses'`,
    );
    expect(state.rows[0]?.relforcerowsecurity).toBe(true);
  });
});
