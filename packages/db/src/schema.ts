// Drizzle table definitions (ADRs 0006, 0027). Every business-owned table uses the helpers
// below; src/tenancy-guard.test.ts fails if a table misses one.
import {
  ADJUSTMENT_KINDS,
  ALERT_FAMILIES,
  ALERT_SUBJECT_TYPES,
  ALERT_TYPES,
  BUILT_IN_UNITS,
  BUSINESS_TYPES,
  FEATURES,
  ADJUSTMENT_REASONS,
  APPROVAL_KINDS,
  ATTENDANCE_STATUSES,
  BILL_DOCUMENTS,
  DEFAULT_DUE_DAYS,
  DEFAULT_RECOVERY_CAP_PERCENT,
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  GST_RATES,
  GST_STATUSES,
  INDIAN_STATES,
  BILL_LANGUAGES,
  FOOTER_NOTE_MAX_LENGTH,
  ITEM_KINDS,
  MAX_QUESTION_LENGTH,
  MAX_DUE_DAYS,
  MAX_PURCHASE_ROUND_OFF_PAISE,
  MONEY_PAYMENT_MODES,
  NEGATIVE_STOCK_SETTINGS,
  OVER_CREDIT_LIMIT_SETTINGS,
  PAYMENT_MODES,
  PRICE_LISTS,
  PURCHASE_PAYMENT_MODES,
  QUESTION_OUTCOMES,
  RECEIPT_SIZES,
  REFUND_MODES,
  RETURN_REASONS,
  SALARY_ENTRY_KINDS,
  SALARY_KINDS,
  SALARY_PAYMENT_MODES,
  STOCK_MOVEMENT_KINDS,
  UDHAAR_ENTRY_KINDS,
  type SalaryDay,
  type StockAlertDetails,
} from '@business-software/shared';
import { sql, type SQL } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

/** Time-ordered UUIDs, so new rows append to the index (ADR 0027). */
export const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`);

export const businessId = () =>
  uuid('business_id')
    .notNull()
    .references(() => businesses.id);

export const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

// A list of fixed names as SQL literals. Only for the constants in packages/shared, never for
// input: changing a list there makes drizzle-kit generate the new check.
const literals = (values: readonly string[]): SQL =>
  sql.raw(values.map((value) => `'${value}'`).join(', '));

/**
 * The two policies every tenant table has; spread them into the table's extra config.
 *
 * - `tenant_isolation`: rows are visible and writable only inside `withBusiness` for their
 *   own business. The same check in USING and WITH CHECK stops inserting, or moving a row
 *   into, another business.
 * - `backup_read` (ADR 0037): the backup role reads every row and writes none. Only
 *   app_backup is in it, and no app role belongs to app_backup (tenancy guard). Without it
 *   the nightly pg_dump, which runs with RLS on, would write this table empty.
 *
 * The migration adds FORCE ROW LEVEL SECURITY by hand: drizzle-kit can't generate it.
 */
export function tenantPolicies(column: AnyPgColumn) {
  const check = sql`${column} = (select app_current_business_id())`;
  return [
    pgPolicy('tenant_isolation', {
      as: 'permissive',
      for: 'all',
      to: 'public',
      using: check,
      withCheck: check,
    }),
    pgPolicy('backup_read', {
      as: 'permissive',
      for: 'select',
      to: 'app_backup',
      using: sql`true`,
    }),
  ];
}

// Module 00 #6–8, #21, #29. Format checks repeat the shared schemas' rules, so the database
// refuses a bad value even from code that skipped them.
export const businesses = pgTable(
  'businesses',
  {
    id: id(),
    name: text('name').notNull(),
    businessType: text('business_type').notNull(),
    phone: text('phone').notNull(),
    gstStatus: text('gst_status').notNull(),
    pan: text('pan'),
    features: text('features').array().notNull(),
    ownerLockMinutes: smallint('owner_lock_minutes').notNull().default(5),
    staffIdleMinutes: smallint('staff_idle_minutes').notNull().default(30),
    /** Module 01 #12: selling past zero stock warns or is blocked (P1.14 reads it). */
    negativeStock: text('negative_stock').notNull().default('warn'),
    /** `03` #8, #9: udhaar past a customer's credit limit warns the owner, or needs their password. */
    overCreditLimit: text('over_credit_limit').notNull().default('warn'),
    /** `00` #61: starts a one-branch business's invoice numbers; null for none (`26-27/42`). */
    invoicePrefix: text('invoice_prefix'),
    /** `02` #17: the language every bill prints in. */
    billLanguage: text('bill_language').notNull().default('en'),
    /** The note under every bill (`02` #16); null for none. */
    billFooterNote: text('bill_footer_note'),
    /** The alert types the app shows (Module 07 #3). A type left out still records alerts. */
    alertTypes: text('alert_types')
      .array()
      .notNull()
      .default(sql`array[${literals(ALERT_TYPES)}]::text[]`),
    /**
     * ADR 0016's 2026-11-24 note: the public demo shop. Only the demo seed sets it; the services
     * refuse what could spoil it for the next visitor (apps/api/src/demo).
     */
    demo: boolean('demo').notNull().default(false),
    /** `09` #17: the AI assistant, off until the owner turns it on. */
    assistantEnabled: boolean('assistant_enabled').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.id),
    check(
      'businesses_business_type_check',
      sql`${t.businessType} in (${literals(BUSINESS_TYPES)})`,
    ),
    check('businesses_gst_status_check', sql`${t.gstStatus} in (${literals(GST_STATUSES)})`),
    check('businesses_phone_check', sql`${t.phone} ~ '^[1-9][0-9]{9}$'`),
    check('businesses_pan_check', sql`${t.pan} ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'`),
    check('businesses_features_check', sql`${t.features} <@ array[${literals(FEATURES)}]::text[]`),
    check('businesses_owner_lock_minutes_check', sql`${t.ownerLockMinutes} between 1 and 30`),
    check('businesses_staff_idle_minutes_check', sql`${t.staffIdleMinutes} between 5 and 120`),
    check(
      'businesses_alert_types_check',
      sql`${t.alertTypes} <@ array[${literals(ALERT_TYPES)}]::text[]`,
    ),
    check('businesses_invoice_prefix_check', sql`${t.invoicePrefix} ~ '^[A-Z0-9]{1,4}$'`),
    check(
      'businesses_bill_language_check',
      sql`${t.billLanguage} in (${literals(BILL_LANGUAGES)})`,
    ),
    check(
      'businesses_bill_footer_note_check',
      sql`char_length(${t.billFooterNote}) between 1 and ${sql.raw(String(FOOTER_NOTE_MAX_LENGTH))}`,
    ),
    check(
      'businesses_negative_stock_check',
      sql`${t.negativeStock} in (${literals(NEGATIVE_STOCK_SETTINGS)})`,
    ),
    check(
      'businesses_over_credit_limit_check',
      sql`${t.overCreditLimit} in (${literals(OVER_CREDIT_LIMIT_SETTINGS)})`,
    ),
  ],
);

// Place-based details are per branch (Module 00 #14): a branch in another state has its own
// GSTIN, and licences belong to the premises.
export const branches = pgTable(
  'branches',
  {
    id: id(),
    businessId: businessId(),
    name: text('name').notNull(),
    /** Short code for invoice numbers and lists: 1 to 4 capital letters or digits (P1.6, `00` #61). */
    code: text('code').notNull(),
    stateCode: text('state_code').notNull(),
    address: text('address'),
    pinCode: text('pin_code'),
    gstin: text('gstin'),
    drugLicence: text('drug_licence'),
    fssai: text('fssai'),
    /** Archived, never deleted (ADR 0007): its history stays readable. */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // Branch-level tables reference (business_id, branch_id), so a row can't point at
  // another business's branch.
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('branches_business_id_id_unique').on(t.businessId, t.id),
    unique('branches_business_id_code_unique').on(t.businessId, t.code),
    check('branches_code_check', sql`${t.code} ~ '^[A-Z0-9]{1,4}$'`),
    // Not 97 (Other Territory): a place of supply outside any state, never a shop's address.
    check(
      'branches_state_code_check',
      sql`${t.stateCode} ~ '^[0-9]{2}$' and ${t.stateCode} <> '97'`,
    ),
    check('branches_pin_code_check', sql`${t.pinCode} ~ '^[1-9][0-9]{5}$'`),
    // The GSTIN starts with the branch's own state code.
    check(
      'branches_gstin_check',
      sql`${t.gstin} ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' and left(${t.gstin}, 2) = ${t.stateCode}`,
    ),
    check('branches_fssai_check', sql`${t.fssai} ~ '^[0-9]{14}$'`),
  ],
);

// Owner and staff (Module 00 #15, #27). P1.3 creates the owner at signup; P1.4 adds sessions,
// P1.5 staff logins.
export const users = pgTable(
  'users',
  {
    id: id(),
    businessId: businessId(),
    role: text('role').notNull(),
    name: text('name'),
    email: text('email'),
    /** A PHC string (ADR 0035); null for staff without a login (Module 00 #19). */
    passwordHash: text('password_hash'),
    /** Staff only, lower case, unique within the business (Module 00 #28, #43). */
    username: text('username'),
    /** Module 00 #32; until then only the recovery key resets the password. */
    emailConfirmedAt: timestamp('email_confirmed_at', { withTimezone: true }),
    passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }),
    /** Module 00 #34: a login that left is never deleted; it can't log in and its sessions end. */
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    /** Module 00 #35: the branch a staff login belongs to; null for the owner. */
    homeBranchId: uuid('home_branch_id'),
    /**
     * Staff switches the owner turned on / off from the defaults (P1.5, ADR 0044). Names aren't
     * checked here: the list grows with every module, so the code reads them with
     * `effectivePermissions`, which ignores any it doesn't know.
     */
    permissionsAdded: text('permissions_added')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    permissionsRemoved: text('permissions_removed')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** `02` #12: what this login may discount alone, in basis points; null: never set. */
    discountLimitBasisPoints: integer('discount_limit_basis_points'),
    /** The dashboard widgets this person hid (`08` #12), saved per person, not per browser. */
    dashboardHidden: text('dashboard_hidden')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // The staff record (P2.3, `05` #1; design section 3). The owner's row leaves them all empty.
    /** 10 digits, like a customer's. */
    phone: text('phone'),
    /** The IST day they joined; no attendance before it. Required for staff. */
    joiningDate: date('joining_date', { mode: 'string' }),
    /** 0 = Sunday ... 6 = Saturday; null = no weekly off. */
    weeklyOffDay: smallint('weekly_off_day'),
    paidLeavesPerMonth: smallint('paid_leaves_per_month').notNull().default(0),
    /** Paise per hour; null = overtime is off (`05` #15). */
    overtimeRatePaise: bigint('overtime_rate_paise', { mode: 'number' }),
    /** The edit pattern of items and customers: a stale copy is refused. */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('users_business_id_id_unique').on(t.businessId, t.id),
    foreignKey({
      name: 'users_home_branch_fk',
      columns: [t.businessId, t.homeBranchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    // #27: one email, one owner account across the whole app. Unique indexes see every row,
    // whatever RLS hides, so a second signup fails here (23505) with no cross-business read.
    // The one unique key without business_id, on purpose (ADR 0027 note).
    uniqueIndex('users_owner_email_unique')
      .on(t.email)
      .where(sql`${t.role} = 'owner'`),
    uniqueIndex('users_one_owner_per_business')
      .on(t.businessId)
      .where(sql`${t.role} = 'owner'`),
    check('users_role_check', sql`${t.role} in ('owner', 'staff')`),
    // Lower case, trimmed, printable ASCII only: one mailbox has one spelling, so a look-alike
    // letter or a zero-width space can't make a second owner for it (#27).
    check(
      'users_email_check',
      sql`${t.email} = lower(btrim(${t.email})) and ${t.email} ~ '^[!-~]+$'`,
    ),
    check('users_owner_email_check', sql`${t.role} <> 'owner' or ${t.email} is not null`),
    unique('users_business_id_username_unique').on(t.businessId, t.username),
    check('users_username_check', sql`${t.username} ~ '^[a-z0-9._-]{3,32}$'`),
    check('users_owner_username_check', sql`${t.role} <> 'owner' or ${t.username} is null`),
    // A login always has a username (P1.4 planned it); staff without a login come with P2.3.
    check(
      'users_staff_username_check',
      sql`${t.role} <> 'staff' or ${t.passwordHash} is null or ${t.username} is not null`,
    ),
    check(
      'users_staff_home_branch_check',
      sql`${t.role} <> 'staff' or ${t.homeBranchId} is not null`,
    ),
    check(
      'users_permissions_overlap_check',
      sql`not (${t.permissionsAdded} && ${t.permissionsRemoved})`,
    ),
    check('users_discount_limit_check', sql`${t.discountLimitBasisPoints} between 0 and 10000`),
    check('users_phone_check', sql`${t.phone} ~ '^[1-9][0-9]{9}$'`),
    check('users_weekly_off_check', sql`${t.weeklyOffDay} between 0 and 6`),
    check('users_paid_leaves_check', sql`${t.paidLeavesPerMonth} between 0 and 31`),
    check('users_overtime_rate_check', sql`${t.overtimeRatePaise} > 0`),
    check('users_version_check', sql`${t.version} >= 1`),
    check(
      'users_staff_joining_date_check',
      sql`${t.role} <> 'staff' or ${t.joiningDate} is not null`,
    ),
    check(
      'users_owner_record_check',
      sql`${t.role} <> 'owner' or (${t.phone} is null and ${t.joiningDate} is null and ${t.weeklyOffDay} is null and ${t.paidLeavesPerMonth} = 0 and ${t.overtimeRatePaise} is null)`,
    ),
    // The owner holds everything by role, so these stay empty.
    check(
      'users_owner_permissions_check',
      sql`${t.role} <> 'owner' or (cardinality(${t.permissionsAdded}) = 0 and cardinality(${t.permissionsRemoved}) = 0 and ${t.discountLimitBasisPoints} is null)`,
    ),
  ],
);

// The extra branches a staff login may work at (Module 00 #35, P1.6); the home branch is
// always allowed and isn't repeated here. Permission data, not a business record: unticking a
// branch deletes its row (the only delete the app may do) and every change is in the entry log.
export const staffBranches = pgTable(
  'staff_branches',
  {
    id: id(),
    businessId: businessId(),
    userId: uuid('user_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('staff_branches_business_id_user_id_branch_id_unique').on(
      t.businessId,
      t.userId,
      t.branchId,
    ),
    foreignKey({
      name: 'staff_branches_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'staff_branches_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
  ],
);

// Module 00 #31: shown once at signup, stored only as a SHA-256 hash. A used key gets
// `used_at` and a new row replaces it (P1.4); nothing is deleted.
export const recoveryKeys = pgTable(
  'recovery_keys',
  {
    id: id(),
    businessId: businessId(),
    userId: uuid('user_id').notNull(),
    keyHash: text('key_hash').notNull(),
    createdAt: createdAt(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    foreignKey({
      name: 'recovery_keys_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    uniqueIndex('recovery_keys_one_unused_per_user')
      .on(t.businessId, t.userId)
      .where(sql`${t.usedAt} is null`),
    check('recovery_keys_key_hash_check', sql`${t.keyHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

// Append-only: the migration revokes UPDATE from app_runtime, and DELETE was never granted
// (ADR 0028). Rows are written only through recordEntry, which never passes business_id.
export const entryLog = pgTable(
  'entry_log',
  {
    id: id(),
    businessId: businessId().default(sql`app_current_business_id()`),
    branchId: uuid('branch_id'),
    actorId: uuid('actor_id'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    reason: text('reason'),
    before: jsonb('before'),
    after: jsonb('after'),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    foreignKey({
      name: 'entry_log_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    // ADR 0028: the actor is a user of the same business; NULL is the system.
    foreignKey({
      name: 'entry_log_actor_fk',
      columns: [t.businessId, t.actorId],
      foreignColumns: [users.businessId, users.id],
    }),
  ],
);

// Every token is stored as its SHA-256 in lower-case hex (P1.4 design, section 4).
const tokenHashCheck = (column: AnyPgColumn) => sql`${column} ~ '^[0-9a-f]{64}$'`;

// A counter computer that knows its business (Module 00 #28, #44). The browser holds
// `<businessId>.<token>` in a cookie; only the hash is stored. Forgotten, never deleted.
export const devices = pgTable(
  'devices',
  {
    id: id(),
    businessId: businessId(),
    branchId: uuid('branch_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    name: text('name'),
    registeredBy: uuid('registered_by').notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** `02` #29, #30: this counter's receipt paper in mm, and whether a saved bill prints at once. */
    receiptSize: smallint('receipt_size').notNull().default(80),
    autoPrint: boolean('auto_print').notNull().default(true),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('devices_business_id_id_unique').on(t.businessId, t.id),
    unique('devices_business_id_token_hash_unique').on(t.businessId, t.tokenHash),
    foreignKey({
      name: 'devices_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'devices_registered_by_fk',
      columns: [t.businessId, t.registeredBy],
      foreignColumns: [users.businessId, users.id],
    }),
    check('devices_token_hash_check', tokenHashCheck(t.tokenHash)),
    check(
      'devices_receipt_size_check',
      sql`${t.receiptSize} in (${sql.raw(RECEIPT_SIZES.join(', '))})`,
    ),
  ],
);

/** Why a session ended (P1.4 design, section 3). */
export const SESSION_END_REASONS = [
  'logout',
  'idle',
  'replaced',
  'password_changed',
  'deactivated',
  'reset',
  'device_forgotten',
  'device_moved',
  'branch_removed',
] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];

// A login on one browser (ADR 0009). Rows end with `ended_at` and are kept: they show who was
// logged in when (ADR 0007). The cookie holds `<businessId>.<token>`; only hashes are stored.
export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    businessId: businessId(),
    userId: uuid('user_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    deviceId: uuid('device_id'),
    tokenHash: text('token_hash').notNull(),
    csrfHash: text('csrf_hash').notNull(),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
    lastActiveAt: timestamp('last_active_at', { withTimezone: true }).notNull().defaultNow(),
    /** The owner's auto-lock (Module 00 #21); null while unlocked. */
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endReason: text('end_reason'),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('sessions_business_id_token_hash_unique').on(t.businessId, t.tokenHash),
    foreignKey({
      name: 'sessions_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'sessions_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'sessions_device_fk',
      columns: [t.businessId, t.deviceId],
      foreignColumns: [devices.businessId, devices.id],
    }),
    index('sessions_open_by_user')
      .on(t.businessId, t.userId)
      .where(sql`${t.endedAt} is null`),
    check('sessions_token_hash_check', tokenHashCheck(t.tokenHash)),
    check('sessions_csrf_hash_check', tokenHashCheck(t.csrfHash)),
    check('sessions_end_reason_check', sql`${t.endReason} in (${literals(SESSION_END_REASONS)})`),
    check('sessions_ended_check', sql`(${t.endedAt} is null) = (${t.endReason} is null)`),
    check('sessions_user_agent_check', sql`length(${t.userAgent}) <= 200`),
  ],
);

/** What an emailed link does (Module 00 #30, #32). */
export const AUTH_TOKEN_KINDS = ['confirm_email', 'reset_password'] as const;
export type AuthTokenKind = (typeof AUTH_TOKEN_KINDS)[number];

// A one-time link sent by email (P1.4 design, section 6). Only the hash is stored. Using a
// token, or making a newer one, sets `used_at`; rows are kept, so the trail shows every link.
export const authTokens = pgTable(
  'auth_tokens',
  {
    id: id(),
    businessId: businessId(),
    userId: uuid('user_id').notNull(),
    kind: text('kind').notNull(),
    tokenHash: text('token_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    foreignKey({
      name: 'auth_tokens_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    // One open link per user and kind: a new link replaces the old one in the same transaction.
    uniqueIndex('auth_tokens_one_open_per_user')
      .on(t.businessId, t.userId, t.kind)
      .where(sql`${t.usedAt} is null`),
    check('auth_tokens_kind_check', sql`${t.kind} in (${literals(AUTH_TOKEN_KINDS)})`),
    check('auth_tokens_token_hash_check', tokenHashCheck(t.tokenHash)),
    check('auth_tokens_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

// ---- Items (P1.7, Module 01; design docs/plans/2026-11-19-p1.7-items-design.md) ----
// Names sort with the `item_name` ICU collation (migration 0005): Latin before Devanagari,
// numbers by value. Queries name it (`collate item_name`); the columns keep the default.
// Nothing here is ever deleted: rows are archived (`archived_at`) or removed (`removed_at`).

const money = (name: string) => bigint(name, { mode: 'number' });
/** Defaults to the transaction's business, like entry_log: code never passes another one. */
const ownBusinessId = () => businessId().default(sql`app_current_business_id()`);
const archivedAt = () => timestamp('archived_at', { withTimezone: true });

/** Unique among live rows, case ignored, within one business. */
function liveName(
  name: string,
  t: { businessId: AnyPgColumn; name: AnyPgColumn; archivedAt: AnyPgColumn },
) {
  return uniqueIndex(name)
    .on(t.businessId, sql`lower(${t.name})`)
    .where(sql`${t.archivedAt} is null`);
}

// Module 00 #4: none pre-loaded; owners add their own.
export const categories = pgTable(
  'categories',
  {
    id: id(),
    businessId: ownBusinessId(),
    name: text('name').notNull(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('categories_business_id_id_unique').on(t.businessId, t.id),
    liveName('categories_live_name_unique', t),
    check('categories_name_check', sql`char_length(${t.name}) between 1 and 60`),
  ],
);

// Module 01 #16: the owner's own units, each a size of a built-in unit (1 crate = 24 piece).
export const units = pgTable(
  'units',
  {
    id: id(),
    businessId: ownBusinessId(),
    name: text('name').notNull(),
    hindiName: text('hindi_name'),
    baseUnit: text('base_unit').notNull(),
    /** Thousandths of the base unit; an item can change it for itself (owner's answer 3). */
    defaultSize: bigint('default_size', { mode: 'number' }).notNull(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('units_business_id_id_unique').on(t.businessId, t.id),
    liveName('units_live_name_unique', t),
    check('units_name_check', sql`char_length(${t.name}) between 1 and 30`),
    check('units_not_built_in_check', sql`lower(${t.name}) not in (${literals(BUILT_IN_UNITS)})`),
    check('units_base_unit_check', sql`${t.baseUnit} in (${literals(BUILT_IN_UNITS)})`),
    check('units_default_size_check', sql`${t.defaultSize} > 0`),
  ],
);

// Module 01 #1–3: one catalogue and one price list per business (owner's answer 4); stock and
// low-stock levels per branch. Prices are paise per stock unit (ADR 0008).
export const items = pgTable(
  'items',
  {
    id: id(),
    businessId: ownBusinessId(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    hindiName: text('hindi_name'),
    code: text('code'),
    categoryId: uuid('category_id'),
    brand: text('brand'),
    stockUnit: text('stock_unit').notNull(),
    sellingPrice: money('selling_price').notNull(),
    wholesalePrice: money('wholesale_price'),
    purchasePrice: money('purchase_price'),
    mrp: money('mrp'),
    priceIncludesTax: boolean('price_includes_tax').notNull().default(true),
    /** Basis points, one of GST_RATES; null until the owner sets it. */
    gstRate: integer('gst_rate'),
    hsn: text('hsn'),
    archivedAt: archivedAt(),
    /** +1 on every save: a save made from an older copy answers 409 (design §6). */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('items_business_id_id_unique').on(t.businessId, t.id),
    foreignKey({
      name: 'items_category_fk',
      columns: [t.businessId, t.categoryId],
      foreignColumns: [categories.businessId, categories.id],
    }),
    liveName('items_live_name_unique', t),
    uniqueIndex('items_live_code_unique')
      .on(t.businessId, sql`lower(${t.code})`)
      .where(sql`${t.archivedAt} is null`),
    // P1.13 copies the catalogue into the browser and asks what changed since.
    index('items_updated_at_idx').on(t.businessId, t.updatedAt),
    check('items_kind_check', sql`${t.kind} in (${literals(ITEM_KINDS)})`),
    check('items_name_check', sql`char_length(${t.name}) between 1 and 100`),
    check('items_code_check', sql`${t.code} ~ '^[!-~]{1,20}$'`),
    check('items_stock_unit_check', sql`${t.stockUnit} in (${literals(BUILT_IN_UNITS)})`),
    check(
      'items_prices_check',
      sql`${t.sellingPrice} >= 0 and ${t.wholesalePrice} >= 0 and ${t.purchasePrice} >= 0 and ${t.mrp} > 0`,
    ),
    // Module 01 #3: never above MRP. MRP includes every tax, so the price must too (answer 2).
    check(
      'items_mrp_check',
      sql`${t.mrp} is null or (${t.priceIncludesTax} and ${t.sellingPrice} <= ${t.mrp} and coalesce(${t.wholesalePrice}, 0) <= ${t.mrp})`,
    ),
    check('items_service_check', sql`${t.kind} = 'goods' or ${t.mrp} is null`),
    check('items_gst_rate_check', sql`${t.gstRate} in (${sql.raw(GST_RATES.join(', '))})`),
    // Goods: HSN 4, 6 or 8 digits. Services: SAC, 6 digits from 99.
    check(
      'items_hsn_check',
      sql`case ${t.kind} when 'goods' then ${t.hsn} ~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$' else ${t.hsn} ~ '^99[0-9]{4}$' end`,
    ),
    check('items_version_check', sql`${t.version} >= 1`),
  ],
);

// Module 01 #2: other units an item is bought or sold in, each with its size in stock units.
export const itemUnits = pgTable(
  'item_units',
  {
    id: id(),
    businessId: ownBusinessId(),
    itemId: uuid('item_id').notNull(),
    /** A built-in unit, or else one of the owner's units (`unit_id`); exactly one is set. */
    unitCode: text('unit_code'),
    unitId: uuid('unit_id'),
    /** Thousandths of the item's stock unit in one pack. */
    size: bigint('size', { mode: 'number' }).notNull(),
    /** Null: size × the item's price. */
    sellingPrice: money('selling_price'),
    mrp: money('mrp'),
    soldAsPack: boolean('sold_as_pack').notNull(),
    boughtAsPack: boolean('bought_as_pack').notNull(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('item_units_business_id_id_unique').on(t.businessId, t.id),
    // Barcodes check that their pack belongs to their item.
    unique('item_units_business_id_item_id_id_unique').on(t.businessId, t.itemId, t.id),
    foreignKey({
      name: 'item_units_item_fk',
      columns: [t.businessId, t.itemId],
      foreignColumns: [items.businessId, items.id],
    }),
    foreignKey({
      name: 'item_units_unit_fk',
      columns: [t.businessId, t.unitId],
      foreignColumns: [units.businessId, units.id],
    }),
    uniqueIndex('item_units_live_unit_unique')
      .on(t.businessId, t.itemId, sql`coalesce(${t.unitCode}, ${t.unitId}::text)`)
      .where(sql`${t.archivedAt} is null`),
    check('item_units_one_unit_check', sql`num_nonnulls(${t.unitCode}, ${t.unitId}) = 1`),
    check('item_units_unit_code_check', sql`${t.unitCode} in (${literals(BUILT_IN_UNITS)})`),
    check(
      'item_units_numbers_check',
      sql`${t.size} > 0 and ${t.sellingPrice} >= 0 and ${t.mrp} > 0`,
    ),
    check(
      'item_units_mrp_check',
      sql`${t.mrp} is null or ${t.sellingPrice} is null or ${t.sellingPrice} <= ${t.mrp}`,
    ),
  ],
);

// Module 01 #8. A code belongs to one live item or pack per business; removing it from an item
// (`removed_at`) frees it. An archived item keeps its codes, so a scan can offer a restore.
export const itemBarcodes = pgTable(
  'item_barcodes',
  {
    id: id(),
    businessId: ownBusinessId(),
    itemId: uuid('item_id').notNull(),
    /** The pack the code is printed on; null for the stock unit. */
    itemUnitId: uuid('item_unit_id'),
    code: text('code').notNull(),
    /** Made by the app (EAN-13 from 2), for loose and unbranded items. */
    inStore: boolean('in_store').notNull().default(false),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    foreignKey({
      name: 'item_barcodes_item_fk',
      columns: [t.businessId, t.itemId],
      foreignColumns: [items.businessId, items.id],
    }),
    // The pack must be one of this item's (MATCH SIMPLE: skipped when item_unit_id is null).
    foreignKey({
      name: 'item_barcodes_pack_fk',
      columns: [t.businessId, t.itemId, t.itemUnitId],
      foreignColumns: [itemUnits.businessId, itemUnits.itemId, itemUnits.id],
    }),
    uniqueIndex('item_barcodes_live_code_unique')
      .on(t.businessId, t.code)
      .where(sql`${t.removedAt} is null`),
    check('item_barcodes_code_check', sql`${t.code} ~ '^[!-~]{4,48}$'`),
  ],
);

// Module 01 #1: an item's low-stock level at one branch, in thousandths of its stock unit.
export const itemBranchLevels = pgTable(
  'item_branch_levels',
  {
    id: id(),
    businessId: ownBusinessId(),
    itemId: uuid('item_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    lowStockLevel: bigint('low_stock_level', { mode: 'number' }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    foreignKey({
      name: 'item_branch_levels_item_fk',
      columns: [t.businessId, t.itemId],
      foreignColumns: [items.businessId, items.id],
    }),
    foreignKey({
      name: 'item_branch_levels_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    unique('item_branch_levels_item_branch_unique').on(t.businessId, t.itemId, t.branchId),
    check('item_branch_levels_level_check', sql`${t.lowStockLevel} >= 0`),
  ],
);

// ---- Customers (P1.13 design §7; `02` #2, #7). P1.18 adds credit limit, due days, the ledger ----
// Archived, never deleted. A live phone or GSTIN belongs to one customer per business.
export const customers = pgTable(
  'customers',
  {
    id: id(),
    businessId: ownBusinessId(),
    name: text('name').notNull(),
    /** 10 digits (normalizePhone). */
    phone: text('phone'),
    gstin: text('gstin'),
    legalName: text('legal_name'),
    address: text('address'),
    pinCode: text('pin_code'),
    /** From the GSTIN's first two digits when there is one. */
    stateCode: text('state_code'),
    /** `03` #8, #17: the most udhaar they may owe; null means no limit set. */
    creditLimitPaise: money('credit_limit_paise'),
    /** `03` #5: days from a bill to its due date. */
    dueDays: integer('due_days').notNull().default(DEFAULT_DUE_DAYS),
    archivedAt: archivedAt(),
    /** +1 on every save: a save made from an older copy answers 409 stale. */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('customers_business_id_id_unique').on(t.businessId, t.id),
    uniqueIndex('customers_live_phone_unique')
      .on(t.businessId, t.phone)
      .where(sql`${t.phone} is not null and ${t.archivedAt} is null`),
    uniqueIndex('customers_live_gstin_unique')
      .on(t.businessId, t.gstin)
      .where(sql`${t.gstin} is not null and ${t.archivedAt} is null`),
    check('customers_name_check', sql`char_length(${t.name}) between 1 and 100`),
    check('customers_phone_check', sql`${t.phone} ~ '^[1-9][0-9]{9}$'`),
    // A GSTIN brings its state, legal name and address (design §7).
    check(
      'customers_gstin_check',
      sql`${t.gstin} is null or (${t.gstin} ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' and ${t.stateCode} is not distinct from left(${t.gstin}, 2) and ${t.legalName} is not null and ${t.address} is not null)`,
    ),
    check('customers_legal_name_check', sql`char_length(${t.legalName}) between 1 and 100`),
    check('customers_address_check', sql`char_length(${t.address}) between 1 and 200`),
    check('customers_pin_code_check', sql`${t.pinCode} ~ '^[1-9][0-9]{5}$'`),
    check(
      'customers_state_code_check',
      sql`${t.stateCode} in (${literals(INDIAN_STATES.map((s) => s.code))})`,
    ),
    check('customers_version_check', sql`${t.version} >= 1`),
    check('customers_credit_limit_check', sql`${t.creditLimitPaise} >= 0`),
    check(
      'customers_due_days_check',
      sql`${t.dueDays} between 0 and ${sql.raw(String(MAX_DUE_DAYS))}`,
    ),
  ],
);

// ---- Held bills (P1.13 design §9; `02` #8) ----
// A bill put aside to serve the next customer. It never touches stock. Closed by resuming or
// discarding it, never deleted: a discarded bill stays visible (question 7).
export const heldBills = pgTable(
  'held_bills',
  {
    id: id(),
    businessId: ownBusinessId(),
    branchId: uuid('branch_id').notNull(),
    /** The bill's idempotency key (ADR 0007); it stays with the bill when resumed. */
    billKey: uuid('bill_key').notNull(),
    label: text('label'),
    /** The cart as billCartSchema, checked before it's stored. */
    draft: jsonb('draft').notNull(),
    /** As shown when held, for the list; the save re-prices everything. */
    totalPaise: money('total_paise').notNull(),
    lineCount: integer('line_count').notNull(),
    heldBy: uuid('held_by').notNull(),
    closedBy: uuid('closed_by'),
    resumedAt: timestamp('resumed_at', { withTimezone: true }),
    discardedAt: timestamp('discarded_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('held_bills_business_id_id_unique').on(t.businessId, t.id),
    foreignKey({
      name: 'held_bills_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'held_bills_held_by_fk',
      columns: [t.businessId, t.heldBy],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'held_bills_closed_by_fk',
      columns: [t.businessId, t.closedBy],
      foreignColumns: [users.businessId, users.id],
    }),
    // One open copy of a bill: holding it again (a retry) finds the first.
    uniqueIndex('held_bills_open_bill_key_unique')
      .on(t.businessId, t.billKey)
      .where(sql`${t.resumedAt} is null and ${t.discardedAt} is null`),
    // The branch's open held bills, newest first.
    index('held_bills_open_idx')
      .on(t.businessId, t.branchId, t.id)
      .where(sql`${t.resumedAt} is null and ${t.discardedAt} is null`),
    check('held_bills_label_check', sql`char_length(${t.label}) between 1 and 40`),
    check('held_bills_numbers_check', sql`${t.totalPaise} >= 0 and ${t.lineCount} >= 1`),
    // Closed at most one way, and closed exactly when someone closed it.
    check(
      'held_bills_closed_check',
      sql`num_nonnulls(${t.resumedAt}, ${t.discardedAt}) <= 1 and (${t.closedBy} is null) = (num_nonnulls(${t.resumedAt}, ${t.discardedAt}) = 0)`,
    ),
  ],
);

// ---- Owner approvals (P1.13 design §6; `02` #12) ----
// The owner's OK, given with their password at the counter, for discounts above a cashier's
// limit on one bill. One use, 30 minutes; the save (P1.14) sets used_at.
export const ownerApprovals = pgTable(
  'owner_approvals',
  {
    id: id(),
    businessId: ownBusinessId(),
    branchId: uuid('branch_id').notNull(),
    billKey: uuid('bill_key').notNull(),
    kind: text('kind').notNull(),
    /** A discount OK: the biggest line share and the bill's share it allows (null for the others). */
    lineBasisPoints: integer('line_basis_points'),
    billBasisPoints: integer('bill_basis_points'),
    /** A credit limit OK: the most udhaar it allows on the bill (null for the others). */
    amountPaise: money('amount_paise'),
    requestedBy: uuid('requested_by').notNull(),
    approvedBy: uuid('approved_by').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('owner_approvals_business_id_id_unique').on(t.businessId, t.id),
    foreignKey({
      name: 'owner_approvals_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'owner_approvals_requested_by_fk',
      columns: [t.businessId, t.requestedBy],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'owner_approvals_approved_by_fk',
      columns: [t.businessId, t.approvedBy],
      foreignColumns: [users.businessId, users.id],
    }),
    check('owner_approvals_kind_check', sql`${t.kind} in (${literals(APPROVAL_KINDS)})`),
    check(
      'owner_approvals_shares_check',
      sql`${t.lineBasisPoints} between 0 and 10000 and ${t.billBasisPoints} between 0 and 10000`,
    ),
    // Each kind carries its own numbers and none of the other's (`03` #9).
    check(
      'owner_approvals_kind_shape_check',
      sql`(${t.kind} = 'discount' and ${t.lineBasisPoints} is not null and ${t.billBasisPoints} is not null and ${t.amountPaise} is null)
        or (${t.kind} = 'credit_limit' and ${t.lineBasisPoints} is null and ${t.billBasisPoints} is null and ${t.amountPaise} is not null and ${t.amountPaise} > 0)`,
    ),
    check('owner_approvals_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

// ---- Bills (P1.14, design `docs/plans/2026-11-22-p1.14-save-bill-design.md`; ADR 0047) ----
// A saved bill is never edited (`02` #14): bills, their lines and payments are append-only (the
// migration revokes UPDATE; DELETE was never granted). Cancelling (P1.16) adds its own rows.

// The last invoice number per branch per financial year (ADR 0007 rule 5): a row locked by the
// bill's own transaction, so a rolled-back save gives its number back and there are no gaps.
export const invoiceCounters = pgTable(
  'invoice_counters',
  {
    id: id(),
    businessId: ownBusinessId(),
    branchId: uuid('branch_id').notNull(),
    /** `2026-27`. */
    financialYear: text('financial_year').notNull(),
    lastNumber: integer('last_number').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('invoice_counters_business_id_id_unique').on(t.businessId, t.id),
    unique('invoice_counters_branch_year_unique').on(t.businessId, t.branchId, t.financialYear),
    foreignKey({
      name: 'invoice_counters_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    check('invoice_counters_year_check', sql`${t.financialYear} ~ '^[0-9]{4}-[0-9]{2}$'`),
    check('invoice_counters_last_number_check', sql`${t.lastNumber} >= 1`),
  ],
);

export const bills = pgTable(
  'bills',
  {
    id: id(),
    businessId: ownBusinessId(),
    branchId: uuid('branch_id').notNull(),
    /** The idempotency key made when the bill was started (ADR 0007 rule 7). */
    billKey: uuid('bill_key').notNull(),
    /** A hash of the request: a retry must be the same request to get this bill back. */
    requestHash: text('request_hash').notNull(),
    financialYear: text('financial_year').notNull(),
    sequence: integer('sequence').notNull(),
    /** As printed, built at saving (`00` #61); never changes. */
    number: text('number').notNull(),
    document: text('document').notNull(),
    /** The IST day the bill belongs to (`06` #7). */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    priceList: text('price_list').notNull(),
    supplierStateCode: text('supplier_state_code').notNull(),
    placeOfSupplyStateCode: text('place_of_supply_state_code').notNull(),
    tax: text('tax').notNull(),
    customerId: uuid('customer_id'),
    /** The customer's details at saving: a bill never changes with its customer. */
    buyer: jsonb('buyer'),
    /** The branch's name, address, GSTIN and licences at saving, for printing (P1.15). */
    seller: jsonb('seller').notNull(),
    grossPaise: money('gross_paise').notNull(),
    subtotalPaise: money('subtotal_paise').notNull(),
    billDiscountPaise: money('bill_discount_paise').notNull(),
    taxablePaise: money('taxable_paise').notNull(),
    cgstPaise: money('cgst_paise').notNull(),
    sgstPaise: money('sgst_paise').notNull(),
    igstPaise: money('igst_paise').notNull(),
    totalPaise: money('total_paise').notNull(),
    roundOffPaise: money('round_off_paise').notNull(),
    grandTotalPaise: money('grand_total_paise').notNull(),
    billDiscount: jsonb('bill_discount'),
    approvalId: uuid('approval_id'),
    /** The owner's OK for udhaar over the credit limit (P1.18); its own, as a bill may need both. */
    creditApprovalId: uuid('credit_approval_id'),
    heldBillId: uuid('held_bill_id'),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('bills_business_id_id_unique').on(t.businessId, t.id),
    unique('bills_bill_key_unique').on(t.businessId, t.billKey),
    unique('bills_sequence_unique').on(t.businessId, t.branchId, t.financialYear, t.sequence),
    unique('bills_number_unique').on(t.businessId, t.financialYear, t.number),
    // An owner's OK is used by one bill only (P1.13 design §6).
    uniqueIndex('bills_approval_unique')
      .on(t.businessId, t.approvalId)
      .where(sql`${t.approvalId} is not null`),
    foreignKey({
      name: 'bills_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'bills_customer_fk',
      columns: [t.businessId, t.customerId],
      foreignColumns: [customers.businessId, customers.id],
    }),
    foreignKey({
      name: 'bills_approval_fk',
      columns: [t.businessId, t.approvalId],
      foreignColumns: [ownerApprovals.businessId, ownerApprovals.id],
    }),
    uniqueIndex('bills_credit_approval_unique')
      .on(t.businessId, t.creditApprovalId)
      .where(sql`${t.creditApprovalId} is not null`),
    foreignKey({
      name: 'bills_credit_approval_fk',
      columns: [t.businessId, t.creditApprovalId],
      foreignColumns: [ownerApprovals.businessId, ownerApprovals.id],
    }),
    foreignKey({
      name: 'bills_held_bill_fk',
      columns: [t.businessId, t.heldBillId],
      foreignColumns: [heldBills.businessId, heldBills.id],
    }),
    foreignKey({
      name: 'bills_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    // A branch's bills, newest first (P1.15's list, P2.9's dashboard).
    index('bills_branch_idx').on(t.businessId, t.branchId, t.id),
    check('bills_year_check', sql`${t.financialYear} ~ '^[0-9]{4}-[0-9]{2}$'`),
    check('bills_sequence_check', sql`${t.sequence} >= 1`),
    // CGST Rule 46(b): at most 16 characters of letters, digits, hyphen and slash.
    check('bills_number_check', sql`${t.number} ~ '^[A-Z0-9/-]{1,16}$'`),
    check('bills_document_check', sql`${t.document} in (${literals(BILL_DOCUMENTS)})`),
    check('bills_price_list_check', sql`${t.priceList} in (${literals(PRICE_LISTS)})`),
    check('bills_tax_check', sql`${t.tax} in ('cgst-sgst', 'igst', 'none')`),
    check(
      'bills_states_check',
      sql`${t.supplierStateCode} ~ '^[0-9]{2}$' and ${t.placeOfSupplyStateCode} ~ '^[0-9]{2}$'`,
    ),
    // The engine's sums, held by the database too, so a stored bill always adds up.
    check(
      'bills_amounts_check',
      sql`${t.grossPaise} >= 0 and ${t.subtotalPaise} >= 0 and ${t.billDiscountPaise} >= 0 and ${t.taxablePaise} >= 0 and ${t.cgstPaise} >= 0 and ${t.sgstPaise} >= 0 and ${t.igstPaise} >= 0`,
    ),
    check(
      'bills_total_check',
      sql`${t.totalPaise} = ${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise}`,
    ),
    check(
      'bills_grand_total_check',
      sql`${t.roundOffPaise} between -49 and 50 and ${t.grandTotalPaise} = ${t.totalPaise} + ${t.roundOffPaise} and ${t.grandTotalPaise} % 100 = 0`,
    ),
  ],
);

export const billLines = pgTable(
  'bill_lines',
  {
    id: id(),
    businessId: ownBusinessId(),
    billId: uuid('bill_id').notNull(),
    lineNo: smallint('line_no').notNull(),
    itemId: uuid('item_id').notNull(),
    packId: uuid('pack_id'),
    /** Copies at saving, so the printed bill never changes with the item. */
    itemName: text('item_name').notNull(),
    itemHindiName: text('item_hindi_name'),
    /** A built-in unit's code or the owner's own unit's name: what one of the quantity is. */
    unit: text('unit').notNull(),
    hsn: text('hsn').notNull(),
    rateBasisPoints: integer('rate_basis_points').notNull(),
    priceIncludesTax: boolean('price_includes_tax').notNull(),
    /** Of the pack, or of the stock unit. */
    quantityThousandths: bigint('quantity_thousandths', { mode: 'number' }).notNull(),
    /** Thousandths of the stock unit taken out; null for a service. */
    stockQuantity: bigint('stock_quantity', { mode: 'number' }),
    unitPricePaise: money('unit_price_paise').notNull(),
    discount: jsonb('discount'),
    amountPaise: money('amount_paise').notNull(),
    itemDiscountPaise: money('item_discount_paise').notNull(),
    grossPaise: money('gross_paise').notNull(),
    subtotalPaise: money('subtotal_paise').notNull(),
    billDiscountPaise: money('bill_discount_paise').notNull(),
    taxableBeforeDiscountsPaise: money('taxable_before_discounts_paise').notNull(),
    discountOffTaxablePaise: money('discount_off_taxable_paise').notNull(),
    taxablePaise: money('taxable_paise').notNull(),
    cgstPaise: money('cgst_paise').notNull(),
    sgstPaise: money('sgst_paise').notNull(),
    igstPaise: money('igst_paise').notNull(),
    totalPaise: money('total_paise').notNull(),
    /** Paise per stock unit at the sale (the branch's average cost): profit reads it. */
    unitCost: money('unit_cost'),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('bill_lines_business_id_id_unique').on(t.businessId, t.id),
    unique('bill_lines_line_unique').on(t.businessId, t.billId, t.lineNo),
    foreignKey({
      name: 'bill_lines_bill_fk',
      columns: [t.businessId, t.billId],
      foreignColumns: [bills.businessId, bills.id],
    }),
    foreignKey({
      name: 'bill_lines_item_fk',
      columns: [t.businessId, t.itemId],
      foreignColumns: [items.businessId, items.id],
    }),
    index('bill_lines_item_idx').on(t.businessId, t.itemId),
    check('bill_lines_line_no_check', sql`${t.lineNo} >= 1`),
    check('bill_lines_quantity_check', sql`${t.quantityThousandths} > 0`),
    check('bill_lines_stock_quantity_check', sql`${t.stockQuantity} > 0`),
    check('bill_lines_rate_check', sql`${t.rateBasisPoints} between 0 and 10000`),
    check(
      'bill_lines_total_check',
      sql`${t.totalPaise} = ${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise}`,
    ),
  ],
);

export const billPayments = pgTable(
  'bill_payments',
  {
    id: id(),
    businessId: ownBusinessId(),
    billId: uuid('bill_id').notNull(),
    mode: text('mode').notNull(),
    amountPaise: money('amount_paise').notNull(),
    /** Cash only: what the customer handed over. */
    tenderedPaise: money('tendered_paise'),
    reference: text('reference'),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('bill_payments_business_id_id_unique').on(t.businessId, t.id),
    foreignKey({
      name: 'bill_payments_bill_fk',
      columns: [t.businessId, t.billId],
      foreignColumns: [bills.businessId, bills.id],
    }),
    index('bill_payments_bill_idx').on(t.businessId, t.billId),
    check('bill_payments_mode_check', sql`${t.mode} in (${literals(PAYMENT_MODES)})`),
    check('bill_payments_amount_check', sql`${t.amountPaise} > 0`),
    check(
      'bill_payments_tendered_check',
      sql`${t.tenderedPaise} is null or (${t.mode} = 'cash' and ${t.tenderedPaise} >= ${t.amountPaise})`,
    ),
    check('bill_payments_reference_check', sql`char_length(${t.reference}) between 1 and 40`),
    // Udhaar and advance settle a bill without money: no reference (`03` #6).
    check(
      'bill_payments_ledger_check',
      sql`${t.reference} is null or ${t.mode} in (${literals(MONEY_PAYMENT_MODES)})`,
    ),
  ],
);

// A cancelled bill (P1.16; `02` #13, #35; ADR 0051): the bill itself never changes, this row says
// it doesn't count. Append-only (the migration revokes UPDATE), and at most one per bill.
export const billCancellations = pgTable(
  'bill_cancellations',
  {
    id: id(),
    businessId: ownBusinessId(),
    billId: uuid('bill_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    /** The IST day it was cancelled (`06` #7): the bill's own day (`02` #35). */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    /** Idempotency (ADR 0007 rule 7): a retried request finds its first cancellation. */
    requestKey: uuid('request_key').notNull(),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('bill_cancellations_business_id_id_unique').on(t.businessId, t.id),
    unique('bill_cancellations_bill_unique').on(t.businessId, t.billId),
    unique('bill_cancellations_request_key_unique').on(t.businessId, t.requestKey),
    foreignKey({
      name: 'bill_cancellations_bill_fk',
      columns: [t.businessId, t.billId],
      foreignColumns: [bills.businessId, bills.id],
    }),
    foreignKey({
      name: 'bill_cancellations_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'bill_cancellations_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    check('bill_cancellations_reason_check', sql`char_length(${t.reason}) between 1 and 200`),
  ],
);

// ---- Credit notes (P1.16 PR 2, design section 6; `02` #15, #37-#42; ADR 0051) ----
// Goods that came back from a saved bill: append-only like the bill (the migration revokes
// UPDATE; DELETE was never granted). The amounts are a share of the bill's own.

// The last credit note number per branch per financial year, as `invoice_counters` is for bills.
export const creditNoteCounters = pgTable(
  'credit_note_counters',
  {
    id: id(),
    businessId: ownBusinessId(),
    branchId: uuid('branch_id').notNull(),
    /** `2026-27`: the year the credit note is made in, not the bill's. */
    financialYear: text('financial_year').notNull(),
    lastNumber: integer('last_number').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('credit_note_counters_business_id_id_unique').on(t.businessId, t.id),
    unique('credit_note_counters_branch_year_unique').on(t.businessId, t.branchId, t.financialYear),
    foreignKey({
      name: 'credit_note_counters_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    check('credit_note_counters_year_check', sql`${t.financialYear} ~ '^[0-9]{4}-[0-9]{2}$'`),
    check('credit_note_counters_last_number_check', sql`${t.lastNumber} >= 1`),
  ],
);

export const creditNotes = pgTable(
  'credit_notes',
  {
    id: id(),
    businessId: ownBusinessId(),
    billId: uuid('bill_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    /** Idempotency (ADR 0007 rule 7): a retry with the same request finds its credit note. */
    requestKey: uuid('request_key').notNull(),
    requestHash: text('request_hash').notNull(),
    financialYear: text('financial_year').notNull(),
    sequence: integer('sequence').notNull(),
    /** As printed: `ABC/26-27/C1`. */
    number: text('number').notNull(),
    /** The IST day the goods came back (`06` #7): the reports count it on this day (`08` #6). */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    reason: text('reason').notNull(),
    note: text('note'),
    taxablePaise: money('taxable_paise').notNull(),
    cgstPaise: money('cgst_paise').notNull(),
    sgstPaise: money('sgst_paise').notNull(),
    igstPaise: money('igst_paise').notNull(),
    totalPaise: money('total_paise').notNull(),
    roundOffPaise: money('round_off_paise').notNull(),
    refundPaise: money('refund_paise').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('credit_notes_business_id_id_unique').on(t.businessId, t.id),
    // What `udhaar_entries` points at, so an entry can't name a credit note of another bill.
    unique('credit_notes_id_bill_unique').on(t.businessId, t.id, t.billId),
    unique('credit_notes_request_key_unique').on(t.businessId, t.requestKey),
    unique('credit_notes_sequence_unique').on(
      t.businessId,
      t.branchId,
      t.financialYear,
      t.sequence,
    ),
    unique('credit_notes_number_unique').on(t.businessId, t.financialYear, t.number),
    foreignKey({
      name: 'credit_notes_bill_fk',
      columns: [t.businessId, t.billId],
      foreignColumns: [bills.businessId, bills.id],
    }),
    foreignKey({
      name: 'credit_notes_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'credit_notes_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    // A bill's credit notes, oldest first.
    index('credit_notes_bill_idx').on(t.businessId, t.billId, t.id),
    check('credit_notes_year_check', sql`${t.financialYear} ~ '^[0-9]{4}-[0-9]{2}$'`),
    check('credit_notes_sequence_check', sql`${t.sequence} >= 1`),
    check('credit_notes_number_check', sql`${t.number} ~ '^[A-Z0-9/-]{1,16}$'`),
    check('credit_notes_reason_check', sql`${t.reason} in (${literals(RETURN_REASONS)})`),
    check(
      'credit_notes_note_check',
      sql`char_length(${t.note}) between 1 and 200
        and (${t.reason} <> 'other' or ${t.note} is not null)`,
    ),
    check(
      'credit_notes_amounts_check',
      sql`${t.taxablePaise} >= 0 and ${t.cgstPaise} >= 0 and ${t.sgstPaise} >= 0 and ${t.igstPaise} >= 0 and ${t.refundPaise} >= 0`,
    ),
    check(
      'credit_notes_total_check',
      sql`${t.totalPaise} = ${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise}`,
    ),
    // Wider than a bill's -49 to 50: this round-off is the difference of two roundings.
    check(
      'credit_notes_refund_check',
      sql`${t.roundOffPaise} between -99 and 99 and ${t.refundPaise} = ${t.totalPaise} + ${t.roundOffPaise} and ${t.refundPaise} % 100 = 0`,
    ),
  ],
);

// What the bill's line was is read from the line itself, which never changes.
export const creditNoteLines = pgTable(
  'credit_note_lines',
  {
    id: id(),
    businessId: ownBusinessId(),
    creditNoteId: uuid('credit_note_id').notNull(),
    billLineId: uuid('bill_line_id').notNull(),
    /** In the bill line's own unit. */
    quantityThousandths: bigint('quantity_thousandths', { mode: 'number' }).notNull(),
    /** Thousandths of the stock unit that came back, 0 if too little to count; null for a service. */
    stockQuantity: bigint('stock_quantity', { mode: 'number' }),
    /** False: damaged, written off as soon as it was back. Null for a service. */
    toShelf: boolean('to_shelf'),
    taxablePaise: money('taxable_paise').notNull(),
    cgstPaise: money('cgst_paise').notNull(),
    sgstPaise: money('sgst_paise').notNull(),
    igstPaise: money('igst_paise').notNull(),
    totalPaise: money('total_paise').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('credit_note_lines_business_id_id_unique').on(t.businessId, t.id),
    unique('credit_note_lines_line_unique').on(t.businessId, t.creditNoteId, t.billLineId),
    foreignKey({
      name: 'credit_note_lines_credit_note_fk',
      columns: [t.businessId, t.creditNoteId],
      foreignColumns: [creditNotes.businessId, creditNotes.id],
    }),
    foreignKey({
      name: 'credit_note_lines_bill_line_fk',
      columns: [t.businessId, t.billLineId],
      foreignColumns: [billLines.businessId, billLines.id],
    }),
    // How much of a bill line has come back.
    index('credit_note_lines_bill_line_idx').on(t.businessId, t.billLineId),
    check('credit_note_lines_quantity_check', sql`${t.quantityThousandths} > 0`),
    check(
      'credit_note_lines_stock_check',
      sql`${t.stockQuantity} >= 0 and (${t.stockQuantity} is null) = (${t.toShelf} is null)`,
    ),
    check(
      'credit_note_lines_amounts_check',
      sql`${t.taxablePaise} >= 0 and ${t.cgstPaise} >= 0 and ${t.sgstPaise} >= 0 and ${t.igstPaise} >= 0`,
    ),
    check(
      'credit_note_lines_total_check',
      sql`${t.totalPaise} = ${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise}`,
    ),
  ],
);

// How the refund was given (`02` #38). A refund of ₹0 has no rows.
export const creditNoteRefunds = pgTable(
  'credit_note_refunds',
  {
    id: id(),
    businessId: ownBusinessId(),
    creditNoteId: uuid('credit_note_id').notNull(),
    mode: text('mode').notNull(),
    amountPaise: money('amount_paise').notNull(),
    /** The UPI or card refund's own number. */
    reference: text('reference'),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('credit_note_refunds_business_id_id_unique').on(t.businessId, t.id),
    unique('credit_note_refunds_mode_unique').on(t.businessId, t.creditNoteId, t.mode),
    foreignKey({
      name: 'credit_note_refunds_credit_note_fk',
      columns: [t.businessId, t.creditNoteId],
      foreignColumns: [creditNotes.businessId, creditNotes.id],
    }),
    check('credit_note_refunds_mode_check', sql`${t.mode} in (${literals(REFUND_MODES)})`),
    check('credit_note_refunds_amount_check', sql`${t.amountPaise} > 0`),
    check(
      'credit_note_refunds_reference_check',
      sql`char_length(${t.reference}) between 1 and 40
        and (${t.reference} is null or ${t.mode} in ('upi', 'card'))`,
    ),
  ],
);

// ---- Suppliers and purchase entries (P2.1, `04` #1-#15; ADR 0052) ----
// Archived, never deleted. Saving or cancelling a supplier's bill locks their row first, which is
// what keeps one bill from being entered twice at the same moment (`04` #7).
export const suppliers = pgTable(
  'suppliers',
  {
    id: id(),
    businessId: ownBusinessId(),
    name: text('name').notNull(),
    /** 10 digits (normalizePhone). */
    phone: text('phone'),
    /** Without one they can't charge GST. */
    gstin: text('gstin'),
    /** With the branch's it decides CGST + SGST or IGST. */
    stateCode: text('state_code').notNull(),
    /** `04` #1: days from a bill to its due date. */
    creditDays: integer('credit_days').notNull().default(DEFAULT_DUE_DAYS),
    archivedAt: archivedAt(),
    /** +1 on every save: a save made from an older copy answers 409 stale. */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('suppliers_business_id_id_unique').on(t.businessId, t.id),
    // The same supplier twice would let the same bill in twice.
    uniqueIndex('suppliers_live_gstin_unique')
      .on(t.businessId, t.gstin)
      .where(sql`${t.gstin} is not null and ${t.archivedAt} is null`),
    check('suppliers_name_check', sql`char_length(${t.name}) between 1 and 100`),
    check('suppliers_phone_check', sql`${t.phone} ~ '^[1-9][0-9]{9}$'`),
    check(
      'suppliers_gstin_check',
      sql`${t.gstin} ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' and ${t.stateCode} = left(${t.gstin}, 2)`,
    ),
    check(
      'suppliers_state_code_check',
      sql`${t.stateCode} in (${literals(INDIAN_STATES.map((s) => s.code))})`,
    ),
    check(
      'suppliers_credit_days_check',
      sql`${t.creditDays} between 0 and ${sql.raw(String(MAX_DUE_DAYS))}`,
    ),
    check('suppliers_version_check', sql`${t.version} >= 1`),
  ],
);

// One supplier bill, as they printed it: append-only like the shop's own bills (the migration
// revokes UPDATE; DELETE was never granted). A mistake is cancelled, never edited (`04` #11).
export const purchases = pgTable(
  'purchases',
  {
    id: id(),
    businessId: ownBusinessId(),
    branchId: uuid('branch_id').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    /** Idempotency (ADR 0007 rule 7): a retry must be the same request to get this entry back. */
    requestKey: uuid('request_key').notNull(),
    requestHash: text('request_hash').notNull(),
    /** Copies at saving: the CA's register never changes with the supplier (`04` #12). */
    supplierName: text('supplier_name').notNull(),
    supplierGstin: text('supplier_gstin'),
    supplierStateCode: text('supplier_state_code').notNull(),
    billNumber: text('bill_number').notNull(),
    billDate: date('bill_date', { mode: 'string' }).notNull(),
    /** The bill date's: suppliers start their numbers again every April (`04` #7). */
    financialYear: text('financial_year').notNull(),
    /** The IST day the stock came in (`06` #7). */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    /** The shop's own GST status that day: only a regular one's costs leave GST out (`04` #13). */
    gstStatus: text('gst_status').notNull(),
    tax: text('tax').notNull(),
    pricesIncludeTax: boolean('prices_include_tax').notNull(),
    /** Freight and similar (`04` #5), with its own GST; all six are null without any. */
    chargesRateBasisPoints: integer('charges_rate_basis_points'),
    chargesTaxablePaise: money('charges_taxable_paise'),
    chargesCgstPaise: money('charges_cgst_paise'),
    chargesSgstPaise: money('charges_sgst_paise'),
    chargesIgstPaise: money('charges_igst_paise'),
    chargesTotalPaise: money('charges_total_paise'),
    /** The lines and the other charges together. */
    taxablePaise: money('taxable_paise').notNull(),
    cgstPaise: money('cgst_paise').notNull(),
    sgstPaise: money('sgst_paise').notNull(),
    igstPaise: money('igst_paise').notNull(),
    totalPaise: money('total_paise').notNull(),
    /** The printed total minus the calculated one (`04` #6). */
    roundOffPaise: money('round_off_paise').notNull(),
    billTotalPaise: money('bill_total_paise').notNull(),
    /** Fixed at saving (`04` #8); null when it was paid in full. */
    dueDate: date('due_date', { mode: 'string' }),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('purchases_business_id_id_unique').on(t.businessId, t.id),
    unique('purchases_request_key_unique').on(t.businessId, t.requestKey),
    foreignKey({
      name: 'purchases_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'purchases_supplier_fk',
      columns: [t.businessId, t.supplierId],
      foreignColumns: [suppliers.businessId, suppliers.id],
    }),
    foreignKey({
      name: 'purchases_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    // "Was this bill entered already?", and one supplier's bills. Not unique: a cancelled bill
    // may be entered again, and that is written in another table (ADR 0052).
    index('purchases_bill_number_idx').on(
      t.businessId,
      t.supplierId,
      t.financialYear,
      sql`lower(${t.billNumber})`,
    ),
    index('purchases_branch_idx').on(t.businessId, t.branchId, t.id),
    check('purchases_bill_number_check', sql`char_length(${t.billNumber}) between 1 and 30`),
    check('purchases_year_check', sql`${t.financialYear} ~ '^[0-9]{4}-[0-9]{2}$'`),
    check('purchases_dates_check', sql`${t.billDate} <= ${t.businessDate}`),
    check('purchases_gst_status_check', sql`${t.gstStatus} in (${literals(GST_STATUSES)})`),
    check('purchases_tax_check', sql`${t.tax} in ('cgst-sgst', 'igst', 'none')`),
    // A supplier without a GSTIN can't charge GST.
    check('purchases_supplier_tax_check', sql`(${t.supplierGstin} is null) = (${t.tax} = 'none')`),
    check(
      'purchases_charges_check',
      sql`num_nulls(${t.chargesRateBasisPoints}, ${t.chargesTaxablePaise}, ${t.chargesCgstPaise}, ${t.chargesSgstPaise}, ${t.chargesIgstPaise}, ${t.chargesTotalPaise}) in (0, 6)
        and ${t.chargesTotalPaise} = ${t.chargesTaxablePaise} + ${t.chargesCgstPaise} + ${t.chargesSgstPaise} + ${t.chargesIgstPaise}`,
    ),
    check(
      'purchases_amounts_check',
      sql`${t.taxablePaise} >= 0 and ${t.cgstPaise} >= 0 and ${t.sgstPaise} >= 0 and ${t.igstPaise} >= 0 and ${t.billTotalPaise} >= 0`,
    ),
    check(
      'purchases_total_check',
      sql`${t.totalPaise} = ${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise}`,
    ),
    check(
      'purchases_bill_total_check',
      sql`${t.billTotalPaise} = ${t.totalPaise} + ${t.roundOffPaise} and abs(${t.roundOffPaise}) <= ${sql.raw(String(MAX_PURCHASE_ROUND_OFF_PAISE))}`,
    ),
  ],
);

export const purchaseLines = pgTable(
  'purchase_lines',
  {
    id: id(),
    businessId: ownBusinessId(),
    purchaseId: uuid('purchase_id').notNull(),
    lineNo: smallint('line_no').notNull(),
    itemId: uuid('item_id').notNull(),
    packId: uuid('pack_id'),
    /** Copies at saving. */
    itemName: text('item_name').notNull(),
    itemHindiName: text('item_hindi_name'),
    /** A built-in unit's code or the owner's own unit's name: what one of the quantity is. */
    unit: text('unit').notNull(),
    hsn: text('hsn').notNull(),
    /** Of the pack, or of the stock unit: what was paid for, and what came free with it. */
    quantityThousandths: bigint('quantity_thousandths', { mode: 'number' }).notNull(),
    freeThousandths: bigint('free_thousandths', { mode: 'number' }).notNull(),
    unitCostPaise: money('unit_cost_paise').notNull(),
    discountPaise: money('discount_paise').notNull(),
    rateBasisPoints: integer('rate_basis_points').notNull(),
    taxablePaise: money('taxable_paise').notNull(),
    cgstPaise: money('cgst_paise').notNull(),
    sgstPaise: money('sgst_paise').notNull(),
    igstPaise: money('igst_paise').notNull(),
    totalPaise: money('total_paise').notNull(),
    /** Thousandths of the stock unit that came in, free goods too. */
    stockQuantity: bigint('stock_quantity', { mode: 'number' }).notNull(),
    /** Paise per stock unit, spread over the free goods (`04` #4): the item's new purchase price. */
    costPerStockUnitPaise: money('cost_per_stock_unit_paise').notNull(),
    /** The item's purchase price before this line; cancelling puts it back (`04` #9). */
    previousPurchasePrice: money('previous_purchase_price'),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('purchase_lines_business_id_id_unique').on(t.businessId, t.id),
    unique('purchase_lines_line_unique').on(t.businessId, t.purchaseId, t.lineNo),
    foreignKey({
      name: 'purchase_lines_purchase_fk',
      columns: [t.businessId, t.purchaseId],
      foreignColumns: [purchases.businessId, purchases.id],
    }),
    foreignKey({
      name: 'purchase_lines_item_fk',
      columns: [t.businessId, t.itemId],
      foreignColumns: [items.businessId, items.id],
    }),
    index('purchase_lines_item_idx').on(t.businessId, t.itemId),
    check('purchase_lines_line_no_check', sql`${t.lineNo} >= 1`),
    check(
      'purchase_lines_quantity_check',
      sql`${t.quantityThousandths} > 0 and ${t.freeThousandths} >= 0 and ${t.stockQuantity} > 0`,
    ),
    check('purchase_lines_rate_check', sql`${t.rateBasisPoints} between 0 and 10000`),
    check(
      'purchase_lines_amounts_check',
      sql`${t.unitCostPaise} >= 0 and ${t.discountPaise} >= 0 and ${t.taxablePaise} >= 0 and ${t.cgstPaise} >= 0 and ${t.sgstPaise} >= 0 and ${t.igstPaise} >= 0 and ${t.costPerStockUnitPaise} >= 0`,
    ),
    check(
      'purchase_lines_total_check',
      sql`${t.totalPaise} = ${t.taxablePaise} + ${t.cgstPaise} + ${t.sgstPaise} + ${t.igstPaise}`,
    ),
  ],
);

// What was paid when the entry was saved (`04` #8). Later payments come with P2.2.
export const purchasePayments = pgTable(
  'purchase_payments',
  {
    id: id(),
    businessId: ownBusinessId(),
    purchaseId: uuid('purchase_id').notNull(),
    mode: text('mode').notNull(),
    amountPaise: money('amount_paise').notNull(),
    /** A UPI or bank reference, a cheque number. */
    reference: text('reference'),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('purchase_payments_business_id_id_unique').on(t.businessId, t.id),
    unique('purchase_payments_mode_unique').on(t.businessId, t.purchaseId, t.mode),
    foreignKey({
      name: 'purchase_payments_purchase_fk',
      columns: [t.businessId, t.purchaseId],
      foreignColumns: [purchases.businessId, purchases.id],
    }),
    check('purchase_payments_mode_check', sql`${t.mode} in (${literals(PURCHASE_PAYMENT_MODES)})`),
    check('purchase_payments_amount_check', sql`${t.amountPaise} > 0`),
    check('purchase_payments_reference_check', sql`char_length(${t.reference}) between 1 and 40`),
  ],
);

// A cancelled entry (`04` #11): the entry never changes, this row says it doesn't count.
export const purchaseCancellations = pgTable(
  'purchase_cancellations',
  {
    id: id(),
    businessId: ownBusinessId(),
    purchaseId: uuid('purchase_id').notNull(),
    /** The IST day the stock went back out (`06` #7). */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    /** Idempotency (ADR 0007 rule 7): a retried request finds its first cancellation. */
    requestKey: uuid('request_key').notNull(),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('purchase_cancellations_business_id_id_unique').on(t.businessId, t.id),
    unique('purchase_cancellations_purchase_unique').on(t.businessId, t.purchaseId),
    unique('purchase_cancellations_request_key_unique').on(t.businessId, t.requestKey),
    foreignKey({
      name: 'purchase_cancellations_purchase_fk',
      columns: [t.businessId, t.purchaseId],
      foreignColumns: [purchases.businessId, purchases.id],
    }),
    foreignKey({
      name: 'purchase_cancellations_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    check('purchase_cancellations_reason_check', sql`char_length(${t.reason}) between 1 and 200`),
  ],
);

// ---- Stock (P1.8, design `docs/plans/2026-11-20-p1.8-stock-ledger-design.md`; ADR 0007 rule 4) ----
// Both tables are written only by moveStock (src/stock.ts), in the action's own transaction.

// The running total per item per branch: the row two counters lock (ADR 0007 rules 4 and 6).
export const itemStock = pgTable(
  'item_stock',
  {
    id: id(),
    businessId: ownBusinessId(),
    branchId: uuid('branch_id').notNull(),
    itemId: uuid('item_id').notNull(),
    /** Thousandths of the item's stock unit; below zero when sold past it (Module 01 #12). */
    quantity: bigint('quantity', { mode: 'number' }).notNull().default(0),
    /** Paise per stock unit (Module 01 #4); null until stock arrives at a known cost. */
    averageCost: money('average_cost'),
    /** The movement that last changed this row; null means nothing has moved yet (answer 4A). */
    lastMovementId: uuid('last_movement_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('item_stock_business_id_id_unique').on(t.businessId, t.id),
    unique('item_stock_item_branch_unique').on(t.businessId, t.branchId, t.itemId),
    foreignKey({
      name: 'item_stock_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'item_stock_item_fk',
      columns: [t.businessId, t.itemId],
      foreignColumns: [items.businessId, items.id],
    }),
    check('item_stock_average_cost_check', sql`${t.averageCost} >= 0`),
  ],
);

// The ledger: append-only (the migration revokes UPDATE; DELETE was never granted). A mistake
// is fixed by a new movement. Each source document (bill, credit note, purchase) has its key.
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: id(),
    businessId: ownBusinessId(),
    branchId: uuid('branch_id').notNull(),
    itemId: uuid('item_id').notNull(),
    kind: text('kind').notNull(),
    /** Signed thousandths of the item's stock unit. */
    quantity: bigint('quantity', { mode: 'number' }).notNull(),
    /** Paise per stock unit at that moment; null when the item's cost is unknown. */
    unitCost: money('unit_cost'),
    /** Paise, signed: quantity × unit cost. */
    value: money('value'),
    balanceAfter: bigint('balance_after', { mode: 'number' }).notNull(),
    /** The IST day the action belongs to (06 #7); created_at stays the database's own time. */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    reason: text('reason'),
    note: text('note'),
    actorId: uuid('actor_id').notNull(),
    /** Idempotency (ADR 0007 rule 7): a retried request finds its first movement. */
    requestKey: uuid('request_key'),
    /** The bill a sale, or its cancellation, belongs to (P1.14, P1.16). */
    billId: uuid('bill_id'),
    /** The credit note a `sale_return` belongs to (P1.16). */
    creditNoteId: uuid('credit_note_id'),
    /** The supplier's bill the goods came in on, or went back out with when it was cancelled (P2.1). */
    purchaseId: uuid('purchase_id'),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('stock_movements_business_id_id_unique').on(t.businessId, t.id),
    unique('stock_movements_request_key_unique').on(t.businessId, t.requestKey),
    foreignKey({
      name: 'stock_movements_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'stock_movements_item_fk',
      columns: [t.businessId, t.itemId],
      foreignColumns: [items.businessId, items.id],
    }),
    foreignKey({
      name: 'stock_movements_bill_fk',
      columns: [t.businessId, t.billId],
      foreignColumns: [bills.businessId, bills.id],
    }),
    foreignKey({
      name: 'stock_movements_credit_note_fk',
      columns: [t.businessId, t.creditNoteId],
      foreignColumns: [creditNotes.businessId, creditNotes.id],
    }),
    foreignKey({
      name: 'stock_movements_purchase_fk',
      columns: [t.businessId, t.purchaseId],
      foreignColumns: [purchases.businessId, purchases.id],
    }),
    foreignKey({
      name: 'stock_movements_actor_fk',
      columns: [t.businessId, t.actorId],
      foreignColumns: [users.businessId, users.id],
    }),
    // The history of one item at one branch, newest first, and the audit's sum.
    index('stock_movements_item_idx').on(t.businessId, t.branchId, t.itemId, t.id),
    check('stock_movements_kind_check', sql`${t.kind} in (${literals(STOCK_MOVEMENT_KINDS)})`),
    check('stock_movements_quantity_check', sql`${t.quantity} <> 0`),
    // Exactly the sales and their cancellations carry their bill; a sale only takes stock out,
    // and a cancelled one only brings it back.
    check(
      'stock_movements_bill_check',
      sql`(${t.kind} in ('sale', 'sale_cancelled')) = (${t.billId} is not null)
        and (${t.kind} <> 'sale' or ${t.quantity} < 0)
        and (${t.kind} <> 'sale_cancelled' or ${t.quantity} > 0)`,
    ),
    // Goods returned carry their credit note, which knows the bill; they only come back.
    check(
      'stock_movements_credit_note_check',
      sql`(${t.kind} = 'sale_return') = (${t.creditNoteId} is not null)
        and (${t.kind} <> 'sale_return' or ${t.quantity} > 0)`,
    ),
    // A purchase only brings stock in, and its cancellation only takes it out again.
    check(
      'stock_movements_purchase_check',
      sql`(${t.kind} in ('purchase', 'purchase_cancelled')) = (${t.purchaseId} is not null)
        and (${t.kind} <> 'purchase' or ${t.quantity} > 0)
        and (${t.kind} <> 'purchase_cancelled' or ${t.quantity} < 0)`,
    ),
    check('stock_movements_unit_cost_check', sql`${t.unitCost} >= 0`),
    // Only adjustments carry a reason, and every adjustment has one (Module 01 #11).
    check(
      'stock_movements_reason_check',
      sql`(${t.kind} = 'adjustment') = (${t.reason} is not null) and ${t.reason} in (${literals(ADJUSTMENT_REASONS)})`,
    ),
    check('stock_movements_note_check', sql`char_length(${t.note}) between 1 and 200`),
  ],
);

// ---- Alerts (P2.7 design `docs/plans/2026-11-22-p2.7-alerts-design.md`; Module 07; ADR 0046) ----
// Raised and cleared by the code that changes what they are about, in the same transaction
// (src/alerts.ts). A cleared alert stays as history: nothing here is ever deleted.

const ALERT_TYPE_FAMILY_PAIRS = sql.raw(
  Object.entries(ALERT_FAMILIES)
    .map(([type, family]) => `('${type}', '${family}')`)
    .join(', '),
);

export const alerts = pgTable(
  'alerts',
  {
    id: id(),
    businessId: ownBusinessId(),
    branchId: uuid('branch_id').notNull(),
    type: text('type').notNull(),
    /**
     * The type's family (`ALERT_FAMILIES`), stored so a partial unique index can say "one open
     * alert per subject and family": low and out of stock are one alert that changes type.
     */
    family: text('family').notNull(),
    subjectType: text('subject_type').notNull(),
    /** The item, batch, customer or entry the alert is about; no foreign key, as its table varies. */
    subjectId: uuid('subject_id').notNull(),
    /** What the bell shows (stock and level for stock alerts), fixed when raised or changed. */
    details: jsonb('details').$type<StockAlertDetails>().notNull(),
    raisedAt: timestamp('raised_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: updatedAt(),
    /** Set when the condition ends. A cleared alert is history. */
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('alerts_business_id_id_unique').on(t.businessId, t.id),
    foreignKey({
      name: 'alerts_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    // One OPEN alert per subject per branch per family; any number of cleared ones.
    uniqueIndex('alerts_open_unique')
      .on(t.businessId, t.branchId, t.subjectType, t.subjectId, t.family)
      .where(sql`${t.clearedAt} is null`),
    check(
      'alerts_type_family_check',
      sql`(${t.type}, ${t.family}) in (${ALERT_TYPE_FAMILY_PAIRS})`,
    ),
    check('alerts_subject_type_check', sql`${t.subjectType} in (${literals(ALERT_SUBJECT_TYPES)})`),
    check('alerts_details_check', sql`jsonb_typeof(${t.details}) = 'object'`),
    check('alerts_cleared_check', sql`${t.clearedAt} is null or ${t.clearedAt} >= ${t.raisedAt}`),
  ],
);

// A dismissal belongs to one alert row and one person: when the alert clears and a new one is
// raised later, the new one shows again (question 2A). It remembers the type the alert had
// when dismissed, so an alert that gets worse (low to out of stock) shows again but one that
// gets better doesn't (`07` #19). Never deleted; dismissing again updates it.
export const alertDismissals = pgTable(
  'alert_dismissals',
  {
    id: id(),
    businessId: ownBusinessId(),
    alertId: uuid('alert_id').notNull(),
    userId: uuid('user_id').notNull(),
    /** The alert's type when it was dismissed (`ALERT_SEVERITY` says what is worse than it). */
    dismissedType: text('dismissed_type').notNull(),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('alert_dismissals_alert_user_unique').on(t.businessId, t.alertId, t.userId),
    check('alert_dismissals_type_check', sql`${t.dismissedType} in (${literals(ALERT_TYPES)})`),
    foreignKey({
      name: 'alert_dismissals_alert_fk',
      columns: [t.businessId, t.alertId],
      foreignColumns: [alerts.businessId, alerts.id],
    }),
    foreignKey({
      name: 'alert_dismissals_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
  ],
);

// ---- Staff records and attendance (P2.3, design `docs/plans/2026-11-22-p2.3-staff-attendance-
// design.md`; ADR 0048). Only the marks people make are stored: a day with no row takes its
// default (`dayStatus` in packages/shared). ----

// A person's pay, one row per change, never edited (`05` #3): the migration revokes UPDATE, so an
// old slip can always be worked out again. The rate for a month is the row with the latest
// `from_month` on or before it; two rows for one month: the later wins.
export const salaryRates = pgTable(
  'salary_rates',
  {
    id: id(),
    businessId: ownBusinessId(),
    userId: uuid('user_id').notNull(),
    /** Always the 1st of a month. */
    fromMonth: date('from_month', { mode: 'string' }).notNull(),
    kind: text('kind').notNull(),
    amountPaise: money('amount_paise').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('salary_rates_business_id_id_unique').on(t.businessId, t.id),
    foreignKey({
      name: 'salary_rates_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'salary_rates_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    index('salary_rates_user_idx').on(t.businessId, t.userId, t.fromMonth),
    check('salary_rates_kind_check', sql`${t.kind} in (${literals(SALARY_KINDS)})`),
    check('salary_rates_amount_check', sql`${t.amountPaise} > 0`),
    check('salary_rates_month_check', sql`extract(day from ${t.fromMonth}) = 1`),
  ],
);

// One row per person per day, saved in place with a version: whoever saves second sees `409`.
// The entry log keeps every before and after (ADR 0028).
export const attendanceMarks = pgTable(
  'attendance_marks',
  {
    id: id(),
    businessId: ownBusinessId(),
    userId: uuid('user_id').notNull(),
    /** The person's home branch when the day was marked. */
    branchId: uuid('branch_id').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    status: text('status').notNull(),
    late: boolean('late').notNull().default(false),
    overtimeMinutes: integer('overtime_minutes').notNull().default(0),
    version: integer('version').notNull().default(1),
    updatedBy: uuid('updated_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('attendance_marks_business_id_id_unique').on(t.businessId, t.id),
    unique('attendance_marks_day_unique').on(t.businessId, t.userId, t.date),
    foreignKey({
      name: 'attendance_marks_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'attendance_marks_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'attendance_marks_updated_by_fk',
      columns: [t.businessId, t.updatedBy],
      foreignColumns: [users.businessId, users.id],
    }),
    // A branch's register for a day, and a person's month, both read by date.
    index('attendance_marks_branch_idx').on(t.businessId, t.branchId, t.date),
    check('attendance_marks_status_check', sql`${t.status} in (${literals(ATTENDANCE_STATUSES)})`),
    check(
      'attendance_marks_present_check',
      sql`${t.status} = 'present' or (not ${t.late} and ${t.overtimeMinutes} = 0)`,
    ),
    check(
      'attendance_marks_overtime_check',
      sql`${t.overtimeMinutes} between 0 and 720 and ${t.overtimeMinutes} % 30 = 0`,
    ),
    check('attendance_marks_version_check', sql`${t.version} >= 1`),
  ],
);

// The shop's closed days (`05` #7, #31). Removing one archives it (ADR 0007); `branch_id` null
// closes every branch.
export const shopHolidays = pgTable(
  'shop_holidays',
  {
    id: id(),
    businessId: ownBusinessId(),
    date: date('date', { mode: 'string' }).notNull(),
    name: text('name').notNull(),
    branchId: uuid('branch_id'),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('shop_holidays_business_id_id_unique').on(t.businessId, t.id),
    foreignKey({
      name: 'shop_holidays_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    // One live holiday per scope per date: every branch, or one branch.
    uniqueIndex('shop_holidays_live_all_unique')
      .on(t.businessId, t.date)
      .where(sql`${t.branchId} is null and ${t.archivedAt} is null`),
    uniqueIndex('shop_holidays_live_branch_unique')
      .on(t.businessId, t.branchId, t.date)
      .where(sql`${t.branchId} is not null and ${t.archivedAt} is null`),
    check('shop_holidays_name_check', sql`char_length(${t.name}) between 1 and 100`),
  ],
);

// ---- Salary and advances (P2.4, design `docs/plans/2026-12-25-p2.4-salary-design.md`; Module 05
// #10-#23; ADR 0054). Everything but the account is append-only: the migration revokes UPDATE. ----

// The days between leaving and coming back, both ends included: without them, every day away would
// count as present (`dayStatus`).
export const staffBreaks = pgTable(
  'staff_breaks',
  {
    id: id(),
    businessId: ownBusinessId(),
    userId: uuid('user_id').notNull(),
    fromDate: date('from_date', { mode: 'string' }).notNull(),
    toDate: date('to_date', { mode: 'string' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('staff_breaks_business_id_id_unique').on(t.businessId, t.id),
    unique('staff_breaks_from_unique').on(t.businessId, t.userId, t.fromDate),
    foreignKey({
      name: 'staff_breaks_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    check('staff_breaks_dates_check', sql`${t.fromDate} <= ${t.toDate}`),
  ],
);

// A one-off addition, deduction or fine on a month (`05` #16). One added by mistake is taken off
// by a row that points at it, before the month is finalized.
export const salaryAdjustments = pgTable(
  'salary_adjustments',
  {
    id: id(),
    businessId: ownBusinessId(),
    userId: uuid('user_id').notNull(),
    /** Always the 1st of a month. */
    month: date('month', { mode: 'string' }).notNull(),
    kind: text('kind').notNull(),
    amountPaise: money('amount_paise').notNull(),
    /** Null only on a row that takes another off. */
    reason: text('reason'),
    /** The adjustment this row takes off (once). */
    removesId: uuid('removes_id'),
    /** Idempotency (ADR 0007 rule 7); null on a row that takes another off, which is unique anyway. */
    requestKey: uuid('request_key'),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('salary_adjustments_business_id_id_unique').on(t.businessId, t.id),
    unique('salary_adjustments_request_key_unique').on(t.businessId, t.requestKey),
    unique('salary_adjustments_removes_unique').on(t.businessId, t.removesId),
    foreignKey({
      name: 'salary_adjustments_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'salary_adjustments_removes_fk',
      columns: [t.businessId, t.removesId],
      foreignColumns: [t.businessId, t.id],
    }),
    foreignKey({
      name: 'salary_adjustments_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    index('salary_adjustments_month_idx').on(t.businessId, t.month, t.userId),
    check('salary_adjustments_month_check', sql`extract(day from ${t.month}) = 1`),
    check('salary_adjustments_kind_check', sql`${t.kind} in (${literals(ADJUSTMENT_KINDS)})`),
    check('salary_adjustments_amount_check', sql`${t.amountPaise} > 0`),
    check(
      'salary_adjustments_removes_check',
      sql`(${t.removesId} is null) = (${t.reason} is not null)
        and (${t.removesId} is null) = (${t.requestKey} is not null)
        and char_length(${t.reason}) between 1 and 200`,
    ),
  ],
);

// One person's finalized month (`05` #19): everything it was worked out from and every line of the
// result, so the slip never changes, whatever is edited later. Its days are what the register and
// the month view show from then on.
export const salaryMonths = pgTable(
  'salary_months',
  {
    id: id(),
    businessId: ownBusinessId(),
    userId: uuid('user_id').notNull(),
    /** The person's home branch when the month was finalized (`00` #35). */
    branchId: uuid('branch_id').notNull(),
    /** Always the 1st of a month. */
    month: date('month', { mode: 'string' }).notNull(),
    personName: text('person_name').notNull(),
    rateKind: text('rate_kind').notNull(),
    ratePaise: money('rate_paise').notNull(),
    /** Null: overtime was off. */
    overtimeRatePaise: money('overtime_rate_paise'),
    paidLeavesPerMonth: smallint('paid_leaves_per_month').notNull(),
    /** Each day on the register, as it was paid. */
    days: jsonb('days').$type<SalaryDay[]>().notNull(),
    /** The person had left: the whole advance came off (`05` #4). */
    settlement: boolean('settlement').notNull(),
    basicPaise: money('basic_paise').notNull(),
    absentPaise: money('absent_paise').notNull(),
    offDayWorkPaise: money('off_day_work_paise').notNull(),
    overtimePaise: money('overtime_paise').notNull(),
    additionsPaise: money('additions_paise').notNull(),
    deductionsPaise: money('deductions_paise').notNull(),
    finesPaise: money('fines_paise').notNull(),
    recoveryPaise: money('recovery_paise').notNull(),
    roundOffPaise: money('round_off_paise').notNull(),
    payablePaise: money('payable_paise').notNull(),
    /** What was left to return after this month (`05` #22). */
    advanceAfterPaise: money('advance_after_paise').notNull(),
    requestKey: uuid('request_key').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('salary_months_business_id_id_unique').on(t.businessId, t.id),
    // With the person in the key, so a ledger entry's month is always their own.
    unique('salary_months_id_user_unique').on(t.businessId, t.id, t.userId),
    unique('salary_months_month_unique').on(t.businessId, t.userId, t.month),
    unique('salary_months_request_key_unique').on(t.businessId, t.requestKey),
    foreignKey({
      name: 'salary_months_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'salary_months_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'salary_months_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    check('salary_months_month_check', sql`extract(day from ${t.month}) = 1`),
    check('salary_months_rate_kind_check', sql`${t.rateKind} in (${literals(SALARY_KINDS)})`),
    check('salary_months_rate_check', sql`${t.ratePaise} > 0 and ${t.overtimeRatePaise} > 0`),
    check('salary_months_days_check', sql`jsonb_typeof(${t.days}) = 'array'`),
    check(
      'salary_months_amounts_check',
      sql`${t.basicPaise} >= 0 and ${t.absentPaise} >= 0 and ${t.offDayWorkPaise} >= 0 and ${t.overtimePaise} >= 0 and ${t.additionsPaise} >= 0 and ${t.deductionsPaise} >= 0 and ${t.finesPaise} >= 0 and ${t.recoveryPaise} >= 0 and ${t.payablePaise} >= 0 and ${t.advanceAfterPaise} >= 0`,
    ),
    check(
      'salary_months_total_check',
      sql`${t.payablePaise} = ${t.basicPaise} - ${t.absentPaise} + ${t.offDayWorkPaise} + ${t.overtimePaise} + ${t.additionsPaise} - ${t.deductionsPaise} - ${t.finesPaise} - ${t.recoveryPaise} + ${t.roundOffPaise}
        and ${t.payablePaise} % 100 = 0 and abs(${t.roundOffPaise}) <= 50`,
    ),
  ],
);

// A person's two running balances and how their advance comes back (`05` #20, #21, #23): the row
// every salary action locks. Written only by moveSalary (src/salary.ts) and the recovery plan.
export const salaryAccounts = pgTable(
  'salary_accounts',
  {
    id: id(),
    businessId: ownBusinessId(),
    userId: uuid('user_id').notNull(),
    /** What the person still has to return. */
    advancePaise: money('advance_paise').notNull().default(0),
    /** What the shop still has to pay them. */
    duePaise: money('due_paise').notNull().default(0),
    /** The recovery per month; null = all at once, 0 = paused. */
    recoveryPaise: money('recovery_paise'),
    /** The most of a month's pay a recovery may take. */
    recoveryCapPercent: smallint('recovery_cap_percent')
      .notNull()
      .default(DEFAULT_RECOVERY_CAP_PERCENT),
    /** The entry that last changed a balance; null means nothing has moved yet. */
    lastEntryId: uuid('last_entry_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('salary_accounts_business_id_id_unique').on(t.businessId, t.id),
    unique('salary_accounts_user_unique').on(t.businessId, t.userId),
    foreignKey({
      name: 'salary_accounts_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'salary_accounts_last_entry_fk',
      columns: [t.businessId, t.lastEntryId],
      foreignColumns: [salaryEntries.businessId, salaryEntries.id],
    }),
    check('salary_accounts_balances_check', sql`${t.advancePaise} >= 0 and ${t.duePaise} >= 0`),
    check('salary_accounts_recovery_check', sql`${t.recoveryPaise} >= 0`),
    check('salary_accounts_cap_check', sql`${t.recoveryCapPercent} between 1 and 100`),
  ],
);

// The ledger. Each entry changes one balance, by a signed amount, and keeps both balances after
// it. A mistake is taken back by a `reversal`, never edited.
export const salaryEntries = pgTable(
  'salary_entries',
  {
    id: id(),
    businessId: ownBusinessId(),
    userId: uuid('user_id').notNull(),
    /** The person's home branch at the time (`00` #35). */
    branchId: uuid('branch_id').notNull(),
    kind: text('kind').notNull(),
    advancePaise: money('advance_paise').notNull(),
    duePaise: money('due_paise').notNull(),
    advanceAfterPaise: money('advance_after_paise').notNull(),
    dueAfterPaise: money('due_after_paise').notNull(),
    /** For a `salary_earned` and an `advance_recovered`. */
    salaryMonthId: uuid('salary_month_id'),
    /** For money that changed hands: cash or UPI. */
    mode: text('mode'),
    /** For a `reversal`: the entry it takes back (once). */
    reversesEntryId: uuid('reverses_entry_id'),
    /** The IST day the entry belongs to (`06` #7). */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    /** Idempotency (ADR 0007 rule 7); a finalized month's entries go by the month's own key. */
    requestKey: uuid('request_key'),
    /** Required for an `advance_written_off` and a `reversal`. */
    reason: text('reason'),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('salary_entries_business_id_id_unique').on(t.businessId, t.id),
    unique('salary_entries_request_key_unique').on(t.businessId, t.requestKey),
    // A month is earned once and recovers once; an entry is taken back once.
    unique('salary_entries_month_unique').on(t.businessId, t.salaryMonthId, t.kind),
    unique('salary_entries_reverses_unique').on(t.businessId, t.reversesEntryId),
    unique('salary_entries_id_user_unique').on(t.businessId, t.id, t.userId),
    foreignKey({
      name: 'salary_entries_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    foreignKey({
      name: 'salary_entries_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'salary_entries_month_fk',
      columns: [t.businessId, t.salaryMonthId, t.userId],
      foreignColumns: [salaryMonths.businessId, salaryMonths.id, salaryMonths.userId],
    }),
    // With the person in the key, so a reversal is always of the same person's entry.
    foreignKey({
      name: 'salary_entries_reverses_fk',
      columns: [t.businessId, t.reversesEntryId, t.userId],
      foreignColumns: [t.businessId, t.id, t.userId],
    }),
    foreignKey({
      name: 'salary_entries_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    index('salary_entries_user_idx').on(t.businessId, t.userId, t.id),
    check('salary_entries_kind_check', sql`${t.kind} in (${literals(SALARY_ENTRY_KINDS)})`),
    check(
      'salary_entries_amount_check',
      sql`(${t.kind} = 'advance_given' and ${t.advancePaise} > 0 and ${t.duePaise} = 0)
        or (${t.kind} in ('advance_repaid', 'advance_recovered', 'advance_written_off') and ${t.advancePaise} < 0 and ${t.duePaise} = 0)
        or (${t.kind} = 'salary_earned' and ${t.duePaise} > 0 and ${t.advancePaise} = 0)
        or (${t.kind} = 'salary_paid' and ${t.duePaise} < 0 and ${t.advancePaise} = 0)
        or (${t.kind} = 'reversal' and (${t.advancePaise} = 0) <> (${t.duePaise} = 0))`,
    ),
    check(
      'salary_entries_after_check',
      sql`${t.advanceAfterPaise} >= 0 and ${t.dueAfterPaise} >= 0`,
    ),
    check(
      'salary_entries_month_check',
      sql`(${t.kind} in ('salary_earned', 'advance_recovered')) = (${t.salaryMonthId} is not null)
        and (${t.salaryMonthId} is null) = (${t.requestKey} is not null)`,
    ),
    check(
      'salary_entries_mode_check',
      sql`(${t.kind} in ('advance_given', 'advance_repaid', 'salary_paid')) = (${t.mode} is not null)
        and (${t.mode} is null or ${t.mode} in (${literals(SALARY_PAYMENT_MODES)}))`,
    ),
    check(
      'salary_entries_reverses_check',
      sql`(${t.kind} = 'reversal') = (${t.reversesEntryId} is not null)`,
    ),
    check(
      'salary_entries_reason_check',
      sql`(${t.kind} in ('advance_written_off', 'reversal')) = (${t.reason} is not null)
        and char_length(${t.reason}) between 1 and 200`,
    ),
  ],
);

// ---- Udhaar (P1.18, design `docs/plans/2026-11-23-p1.18-udhaar-design.md`; Module 03; ADR 0050) ----
// Both tables are written only by moveUdhaar (src/udhaar.ts), in the action's own transaction.

// The running balance per customer: the row two counters lock (ADR 0007 rules 4 and 6). Above 0
// the customer owes; below 0 they have an advance.
export const udhaarAccounts = pgTable(
  'udhaar_accounts',
  {
    id: id(),
    businessId: ownBusinessId(),
    customerId: uuid('customer_id').notNull(),
    balancePaise: money('balance_paise').notNull().default(0),
    /** The entry that last changed this row; null means nothing has moved yet. */
    lastEntryId: uuid('last_entry_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('udhaar_accounts_business_id_id_unique').on(t.businessId, t.id),
    unique('udhaar_accounts_customer_unique').on(t.businessId, t.customerId),
    foreignKey({
      name: 'udhaar_accounts_customer_fk',
      columns: [t.businessId, t.customerId],
      foreignColumns: [customers.businessId, customers.id],
    }),
    foreignKey({
      name: 'udhaar_accounts_last_entry_fk',
      columns: [t.businessId, t.lastEntryId],
      foreignColumns: [udhaarEntries.businessId, udhaarEntries.id],
    }),
  ],
);

// The ledger: append-only (the migration revokes UPDATE; DELETE was never granted). A mistake is
// fixed by a new entry. Which bill a payment cleared is not stored: it is worked out from these
// rows (`unpaidEntries` in shared).
export const udhaarEntries = pgTable(
  'udhaar_entries',
  {
    id: id(),
    businessId: ownBusinessId(),
    customerId: uuid('customer_id').notNull(),
    /** The branch where it happened; the balance is business-wide. */
    branchId: uuid('branch_id').notNull(),
    kind: text('kind').notNull(),
    /** Signed: above 0 the customer owes more, below 0 they paid. */
    amountPaise: money('amount_paise').notNull(),
    /** The customer's balance once this entry counts, so the ledger page needs no window function. */
    balanceAfterPaise: money('balance_after_paise').notNull(),
    /** For a `bill`, an `advance_used`, a `bill_cancelled` and a `credit_note`. */
    billId: uuid('bill_id'),
    /** For a `credit_note`. */
    creditNoteId: uuid('credit_note_id'),
    /** For a `payment`: how the money came; a cheque carries its number. */
    mode: text('mode'),
    reference: text('reference'),
    /** For a `payment_reversal`: the payment it takes back (once). */
    reversesEntryId: uuid('reverses_entry_id'),
    /** For every entry above 0: the day it falls due, fixed when it was made (`03` #22). */
    dueDate: date('due_date', { mode: 'string' }),
    /** The IST day the entry belongs to (`06` #7). */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    /** Idempotency (ADR 0007 rule 7): a retried request finds its first entry. */
    requestKey: uuid('request_key'),
    /** Required for a `payment_reversal` and an `opening`. */
    reason: text('reason'),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('udhaar_entries_business_id_id_unique').on(t.businessId, t.id),
    unique('udhaar_entries_request_key_unique').on(t.businessId, t.requestKey),
    foreignKey({
      name: 'udhaar_entries_customer_fk',
      columns: [t.businessId, t.customerId],
      foreignColumns: [customers.businessId, customers.id],
    }),
    foreignKey({
      name: 'udhaar_entries_branch_fk',
      columns: [t.businessId, t.branchId],
      foreignColumns: [branches.businessId, branches.id],
    }),
    foreignKey({
      name: 'udhaar_entries_bill_fk',
      columns: [t.businessId, t.billId],
      foreignColumns: [bills.businessId, bills.id],
    }),
    // With the bill in the key, so the entry's bill is always its credit note's own.
    foreignKey({
      name: 'udhaar_entries_credit_note_fk',
      columns: [t.businessId, t.creditNoteId, t.billId],
      foreignColumns: [creditNotes.businessId, creditNotes.id, creditNotes.billId],
    }),
    foreignKey({
      name: 'udhaar_entries_reverses_fk',
      columns: [t.businessId, t.reversesEntryId],
      foreignColumns: [t.businessId, t.id],
    }),
    foreignKey({
      name: 'udhaar_entries_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    // A customer's ledger, newest first, and the audit's sum.
    index('udhaar_entries_customer_idx').on(t.businessId, t.customerId, t.id),
    // A payment is reversed once; a customer has one opening balance; a bill makes at most one
    // `bill`, one `advance_used` and one `bill_cancelled` entry, so a retry can't count twice. A
    // bill can have several credit notes, so those are held to one entry each instead.
    uniqueIndex('udhaar_entries_reverses_unique')
      .on(t.businessId, t.reversesEntryId)
      .where(sql`${t.reversesEntryId} is not null`),
    uniqueIndex('udhaar_entries_opening_unique')
      .on(t.businessId, t.customerId)
      .where(sql`${t.kind} = 'opening'`),
    uniqueIndex('udhaar_entries_bill_unique')
      .on(t.businessId, t.billId, t.kind)
      .where(sql`${t.billId} is not null and ${t.kind} <> 'credit_note'`),
    uniqueIndex('udhaar_entries_credit_note_unique')
      .on(t.businessId, t.creditNoteId)
      .where(sql`${t.creditNoteId} is not null`),
    check('udhaar_entries_kind_check', sql`${t.kind} in (${literals(UDHAAR_ENTRY_KINDS)})`),
    check(
      'udhaar_entries_amount_check',
      sql`(${t.kind} in ('bill', 'advance_used', 'payment_reversal') and ${t.amountPaise} > 0)
        or (${t.kind} in ('payment', 'bill_cancelled', 'credit_note') and ${t.amountPaise} < 0)
        or (${t.kind} = 'opening' and ${t.amountPaise} <> 0)`,
    ),
    check(
      'udhaar_entries_bill_check',
      sql`(${t.kind} in ('bill', 'advance_used', 'bill_cancelled', 'credit_note')) = (${t.billId} is not null)`,
    ),
    check(
      'udhaar_entries_credit_note_check',
      sql`(${t.kind} = 'credit_note') = (${t.creditNoteId} is not null)`,
    ),
    check(
      'udhaar_entries_reverses_check',
      sql`(${t.kind} = 'payment_reversal') = (${t.reversesEntryId} is not null)`,
    ),
    // Only a payment has a mode, and a cheque has its number; only a payment has a reference.
    check(
      'udhaar_entries_mode_check',
      sql`(${t.kind} = 'payment') = (${t.mode} is not null)
        and (${t.mode} is null or ${t.mode} in (${literals(MONEY_PAYMENT_MODES)}))
        and (${t.mode} is distinct from 'cheque' or ${t.reference} is not null)
        and (${t.reference} is null or ${t.kind} = 'payment')`,
    ),
    check('udhaar_entries_reference_check', sql`char_length(${t.reference}) between 1 and 40`),
    check(
      'udhaar_entries_due_date_check',
      sql`(${t.amountPaise} > 0) = (${t.dueDate} is not null)`,
    ),
    // The owner's note on a reversal and on an opening balance; no other entry has one.
    check(
      'udhaar_entries_reason_check',
      sql`(${t.kind} in ('payment_reversal', 'opening')) = (${t.reason} is not null)
        and char_length(${t.reason}) between 1 and 200`,
    ),
  ],
);

// ---- PDFs (P1.15 PR 2, design `docs/plans/2026-11-23-p1.15-printing-design.md` section 5; ADR 0055) ----

const bytes = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

// A PDF somebody asked for: first the request (`waiting`, with everything the paper prints), then
// the file the worker made of it. Not a business record: all of it can be made again from the bill
// or the ledger, so the nightly backup leaves the rows out (deploy/demo/dump.sh).
export const documents = pgTable(
  'documents',
  {
    id: id(),
    businessId: ownBusinessId(),
    kind: text('kind').notNull(),
    /** The bill, credit note or customer it is about; the route checks who may see that. */
    subjectId: uuid('subject_id').notNull(),
    /** SHA-256 of what it prints: the same paper is made once, a changed one again. */
    contentHash: text('content_hash').notNull(),
    /** What the template draws (`DocumentData` in packages/print). */
    data: jsonb('data').notNull(),
    fileName: text('file_name').notNull(),
    status: text('status').notNull().default('waiting'),
    pdf: bytes('pdf'),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    // A finished row never changes: a PDF that was sent to a customer stays the one kept here. The
    // migration also leaves app_runtime UPDATE on only the three columns the worker fills.
    pgPolicy('finished_once', {
      as: 'restrictive',
      for: 'update',
      to: 'public',
      using: sql`${t.status} = 'waiting'`,
      withCheck: sql`${t.status} <> 'waiting'`,
    }),
    unique('documents_business_id_id_unique').on(t.businessId, t.id),
    // Two counters asking at once get one row, so one render. A failed one makes room for a new try.
    uniqueIndex('documents_content_unique')
      .on(t.businessId, t.kind, t.subjectId, t.contentHash)
      .where(sql`${t.status} <> 'failed'`),
    foreignKey({
      name: 'documents_created_by_fk',
      columns: [t.businessId, t.createdBy],
      foreignColumns: [users.businessId, users.id],
    }),
    check('documents_kind_check', sql`${t.kind} in (${literals(DOCUMENT_KINDS)})`),
    check('documents_status_check', sql`${t.status} in (${literals(DOCUMENT_STATUSES)})`),
    check('documents_hash_check', sql`${t.contentHash} ~ '^[0-9a-f]{64}$'`),
    // Goes into a response header as it is.
    check('documents_file_name_check', sql`${t.fileName} ~ '^[A-Za-z0-9._-]{1,100}$'`),
    check(
      'documents_finished_check',
      sql`(${t.status} = 'ready') = (${t.pdf} is not null)
        and (${t.status} = 'waiting') = (${t.finishedAt} is null)`,
    ),
  ],
);

// ---- The AI assistant (P3.3, P3.5; Module 09; ADR 0056). Both tables are append-only (the
// migration revokes UPDATE; DELETE was never granted). The month's money is not here: it crosses
// businesses, so it lives in schema auth behind app_assistant_spend. ----

/** One question and its answer, saved together when the answer is finished. */
export const assistantQuestions = pgTable(
  'assistant_questions',
  {
    id: id(),
    businessId: ownBusinessId(),
    userId: uuid('user_id').notNull(),
    /** The demo's visitors share a login, so there a chat belongs to a session (`09` #18). */
    sessionId: uuid('session_id').notNull(),
    /** Questions of one conversation share this. */
    chatId: uuid('chat_id').notNull(),
    requestKey: uuid('request_key').notNull(),
    question: text('question').notNull(),
    answer: text('answer').notNull(),
    /** `AssistantLookup[]`: what was looked at, never what came back. */
    lookups: jsonb('lookups').notNull(),
    uncheckedNumbers: text('unchecked_numbers').array().notNull(),
    outcome: text('outcome').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('assistant_questions_business_id_id_unique').on(t.businessId, t.id),
    // Per person, so one person's key can never answer with another's question.
    unique('assistant_questions_request_key_unique').on(t.businessId, t.userId, t.requestKey),
    index('assistant_questions_user_idx').on(t.businessId, t.userId, t.createdAt),
    index('assistant_questions_chat_idx').on(t.businessId, t.chatId, t.createdAt),
    foreignKey({
      name: 'assistant_questions_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    check(
      'assistant_questions_question_check',
      sql`char_length(${t.question}) between 1 and ${sql.raw(String(MAX_QUESTION_LENGTH))}`,
    ),
    check(
      'assistant_questions_outcome_check',
      sql`${t.outcome} in (${literals(QUESTION_OUTCOMES)})`,
    ),
  ],
);

/** One call to Claude: what `09` #19 adds up, and how to see where the money goes. */
export const assistantCalls = pgTable(
  'assistant_calls',
  {
    id: id(),
    businessId: ownBusinessId(),
    userId: uuid('user_id').notNull(),
    /** The question it was for. Not a foreign key: the question is saved after its last call. */
    requestKey: uuid('request_key').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    cacheWriteTokens: integer('cache_write_tokens').notNull(),
    cacheReadTokens: integer('cache_read_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    /** Millionths of a US dollar. */
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...tenantPolicies(t.businessId),
    unique('assistant_calls_business_id_id_unique').on(t.businessId, t.id),
    foreignKey({
      name: 'assistant_calls_user_fk',
      columns: [t.businessId, t.userId],
      foreignColumns: [users.businessId, users.id],
    }),
    check(
      'assistant_calls_amounts_check',
      sql`least(${t.inputTokens}, ${t.cacheWriteTokens}, ${t.cacheReadTokens}, ${t.outputTokens}, ${t.costMicroUsd}) >= 0`,
    ),
  ],
);
