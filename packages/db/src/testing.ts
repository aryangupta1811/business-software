// Test-only helper (exported for tests through the `source` condition, never built):
// a throwaway PostgreSQL with the app roles and migrations, like a fresh production server.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import { runMigrations } from './migrate.js';
import { bills, branches, creditNotes, purchases, users } from './schema.js';
import type { Transaction } from './tenancy.js';

const bootstrapFile = fileURLToPath(new URL('../bootstrap/create-roles.sql', import.meta.url));
const backupRoleFile = fileURLToPath(
  new URL('../bootstrap/create-backup-role.sql', import.meta.url),
);
const queueRoleFile = fileURLToPath(new URL('../bootstrap/create-queue-role.sql', import.meta.url));

export interface TestDatabase {
  /** The container's superuser on the app's database, for things the app roles may not do. */
  adminUrl: string;
  /** The database the bootstrap script ran in (the administrator's own, like `postgres` on RDS). */
  adminDatabase: string;
  ownerUrl: string;
  runtimeUrl: string;
  /** The backup role (ADR 0037): reads every row, writes nothing. */
  backupUrl: string;
  /** The job queue's role (ADR 0022): owns schema `pgboss` and sees nothing in `public`. */
  queueUrl: string;
  /** For running tools inside it (psql, pg_dump), as the backup test does. */
  container: StartedPostgreSqlContainer;
  stop(): Promise<void>;
}

// The same image as local development: compose.yaml is the one place the version is written.
export function composePostgresImage(): string {
  const compose = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const image = /^\s*image:\s*(postgres:\S+)\s*$/m.exec(compose)?.[1];
  if (image === undefined) throw new Error('No postgres image found in compose.yaml');
  return image;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer(composePostgresImage())
    .withEnvironment({
      APP_OWNER_PASSWORD: 'owner-test',
      APP_RUNTIME_PASSWORD: 'runtime-test',
      APP_BACKUP_PASSWORD: 'backup-test',
      APP_QUEUE_PASSWORD: 'queue-test',
    })
    .withCopyFilesToContainer([
      { source: bootstrapFile, target: '/docker-entrypoint-initdb.d/10-create-roles.sql' },
      { source: backupRoleFile, target: '/docker-entrypoint-initdb.d/20-create-backup-role.sql' },
      { source: queueRoleFile, target: '/docker-entrypoint-initdb.d/30-create-queue-role.sql' },
    ])
    .start();
  const server = `${container.getHost()}:${String(container.getPort())}/business_software`;
  const ownerUrl = `postgresql://app_owner:owner-test@${server}`;
  await runMigrations(ownerUrl);
  // getConnectionUri() names the container's default database, not the app's.
  const adminUrl = new URL(container.getConnectionUri());
  adminUrl.pathname = '/business_software';
  return {
    adminUrl: adminUrl.toString(),
    adminDatabase: container.getDatabase(),
    ownerUrl,
    runtimeUrl: `postgresql://app_runtime:runtime-test@${server}`,
    backupUrl: `postgresql://app_backup:backup-test@${server}`,
    queueUrl: `postgresql://app_queue:queue-test@${server}`,
    container,
    stop: async () => {
      await container.stop();
    },
  };
}

/** A valid `businesses` row with the fields signup always fills; no `id` means the default. */
export function testBusiness(name: string, id?: string) {
  return {
    ...(id !== undefined && { id }),
    name,
    businessType: 'kirana',
    phone: '9111111111',
    gstStatus: 'unregistered',
    features: [] as string[],
  };
}

/** A valid `branches` row. */
export function testBranch(businessId: string, name: string, code = 'HO') {
  return { businessId, name, code, stateCode: '27' };
}

/** A valid `bills` row of nothing at all, for tests that only need a bill to point at. */
export function testBill(
  shop: { branchId: string; ownerId: string },
  sequence: number,
): typeof bills.$inferInsert {
  return {
    branchId: shop.branchId,
    billKey: crypto.randomUUID(),
    requestHash: 'x',
    financialYear: '2026-27',
    sequence,
    number: `26-27/${String(sequence)}`,
    document: 'bill',
    businessDate: '2026-11-20',
    priceList: 'retail',
    supplierStateCode: '27',
    placeOfSupplyStateCode: '27',
    tax: 'none',
    seller: {},
    grossPaise: 0,
    subtotalPaise: 0,
    billDiscountPaise: 0,
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    totalPaise: 0,
    roundOffPaise: 0,
    grandTotalPaise: 0,
    createdBy: shop.ownerId,
  };
}

/** A valid `credit_notes` row worth nothing, for tests that only need one to point at. */
export function testCreditNote(
  shop: { branchId: string; ownerId: string },
  billId: string,
  sequence: number,
): typeof creditNotes.$inferInsert {
  return {
    billId,
    branchId: shop.branchId,
    requestKey: crypto.randomUUID(),
    requestHash: 'x',
    financialYear: '2026-27',
    sequence,
    number: `26-27/C${String(sequence)}`,
    businessDate: '2026-11-20',
    reason: 'changed_mind',
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    totalPaise: 0,
    roundOffPaise: 0,
    refundPaise: 0,
    createdBy: shop.ownerId,
  };
}

/** A valid `purchases` row worth nothing, for tests that only need one to point at. */
export function testPurchase(
  shop: { branchId: string; ownerId: string },
  supplierId: string,
): typeof purchases.$inferInsert {
  return {
    branchId: shop.branchId,
    supplierId,
    requestKey: crypto.randomUUID(),
    requestHash: 'x',
    supplierName: 'Supplier',
    supplierStateCode: '27',
    billNumber: '1',
    billDate: '2026-11-20',
    financialYear: '2026-27',
    businessDate: '2026-11-20',
    gstStatus: 'unregistered',
    tax: 'none',
    pricesIncludeTax: false,
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    totalPaise: 0,
    roundOffPaise: 0,
    billTotalPaise: 0,
    createdBy: shop.ownerId,
  };
}

/** Inside `withNewBusiness`: the business, its first branch and its owner, as signup makes them. */
export async function insertTestBusiness(
  tx: Transaction,
  businessId: string,
  name: string,
): Promise<{ businessId: string; branchId: string; ownerId: string }> {
  // Only the columns it fills: Drizzle names every column it knows, and the migration tests make
  // their shop in a database that doesn't have the newest ones yet.
  const { businessType, phone, gstStatus } = testBusiness(name);
  await tx.execute(sql`
    insert into businesses (id, name, business_type, phone, gst_status, features)
    values (${businessId}, ${name}, ${businessType}, ${phone}, ${gstStatus}, '{}')`);
  const [branch] = await tx
    .insert(branches)
    .values(testBranch(businessId, `${name} main`))
    .returning({ id: branches.id });
  const [owner] = await tx
    .insert(users)
    .values({ businessId, role: 'owner', email: `owner-${businessId}@example.test` })
    .returning({ id: users.id });
  if (branch === undefined || owner === undefined) throw new Error('no row returned');
  // As signup does: the owner's email finds the business at login (P1.4).
  await tx.execute(sql`select app_register_owner_login(${owner.id})`);
  return { businessId, branchId: branch.id, ownerId: owner.id };
}
