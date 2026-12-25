CREATE TABLE "salary_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"user_id" uuid NOT NULL,
	"advance_paise" bigint DEFAULT 0 NOT NULL,
	"due_paise" bigint DEFAULT 0 NOT NULL,
	"recovery_paise" bigint,
	"recovery_cap_percent" smallint DEFAULT 50 NOT NULL,
	"last_entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_accounts_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "salary_accounts_user_unique" UNIQUE("business_id","user_id"),
	CONSTRAINT "salary_accounts_balances_check" CHECK ("salary_accounts"."advance_paise" >= 0 and "salary_accounts"."due_paise" >= 0),
	CONSTRAINT "salary_accounts_recovery_check" CHECK ("salary_accounts"."recovery_paise" >= 0),
	CONSTRAINT "salary_accounts_cap_check" CHECK ("salary_accounts"."recovery_cap_percent" between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "salary_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "salary_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "salary_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"user_id" uuid NOT NULL,
	"month" date NOT NULL,
	"kind" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"reason" text,
	"removes_id" uuid,
	"request_key" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_adjustments_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "salary_adjustments_request_key_unique" UNIQUE("business_id","request_key"),
	CONSTRAINT "salary_adjustments_removes_unique" UNIQUE("business_id","removes_id"),
	CONSTRAINT "salary_adjustments_month_check" CHECK (extract(day from "salary_adjustments"."month") = 1),
	CONSTRAINT "salary_adjustments_kind_check" CHECK ("salary_adjustments"."kind" in ('addition', 'deduction', 'fine')),
	CONSTRAINT "salary_adjustments_amount_check" CHECK ("salary_adjustments"."amount_paise" > 0),
	CONSTRAINT "salary_adjustments_removes_check" CHECK (("salary_adjustments"."removes_id" is null) = ("salary_adjustments"."reason" is not null)
        and ("salary_adjustments"."removes_id" is null) = ("salary_adjustments"."request_key" is not null)
        and char_length("salary_adjustments"."reason") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "salary_adjustments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "salary_adjustments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "salary_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"user_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"advance_paise" bigint NOT NULL,
	"due_paise" bigint NOT NULL,
	"advance_after_paise" bigint NOT NULL,
	"due_after_paise" bigint NOT NULL,
	"salary_month_id" uuid,
	"mode" text,
	"reverses_entry_id" uuid,
	"business_date" date NOT NULL,
	"request_key" uuid,
	"reason" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_entries_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "salary_entries_request_key_unique" UNIQUE("business_id","request_key"),
	CONSTRAINT "salary_entries_month_unique" UNIQUE("business_id","salary_month_id","kind"),
	CONSTRAINT "salary_entries_reverses_unique" UNIQUE("business_id","reverses_entry_id"),
	CONSTRAINT "salary_entries_id_user_unique" UNIQUE("business_id","id","user_id"),
	CONSTRAINT "salary_entries_kind_check" CHECK ("salary_entries"."kind" in ('advance_given', 'advance_repaid', 'advance_recovered', 'advance_written_off', 'salary_earned', 'salary_paid', 'reversal')),
	CONSTRAINT "salary_entries_amount_check" CHECK (("salary_entries"."kind" = 'advance_given' and "salary_entries"."advance_paise" > 0 and "salary_entries"."due_paise" = 0)
        or ("salary_entries"."kind" in ('advance_repaid', 'advance_recovered', 'advance_written_off') and "salary_entries"."advance_paise" < 0 and "salary_entries"."due_paise" = 0)
        or ("salary_entries"."kind" = 'salary_earned' and "salary_entries"."due_paise" > 0 and "salary_entries"."advance_paise" = 0)
        or ("salary_entries"."kind" = 'salary_paid' and "salary_entries"."due_paise" < 0 and "salary_entries"."advance_paise" = 0)
        or ("salary_entries"."kind" = 'reversal' and ("salary_entries"."advance_paise" = 0) <> ("salary_entries"."due_paise" = 0))),
	CONSTRAINT "salary_entries_after_check" CHECK ("salary_entries"."advance_after_paise" >= 0 and "salary_entries"."due_after_paise" >= 0),
	CONSTRAINT "salary_entries_month_check" CHECK (("salary_entries"."kind" in ('salary_earned', 'advance_recovered')) = ("salary_entries"."salary_month_id" is not null)
        and ("salary_entries"."salary_month_id" is null) = ("salary_entries"."request_key" is not null)),
	CONSTRAINT "salary_entries_mode_check" CHECK (("salary_entries"."kind" in ('advance_given', 'advance_repaid', 'salary_paid')) = ("salary_entries"."mode" is not null)
        and ("salary_entries"."mode" is null or "salary_entries"."mode" in ('cash', 'upi'))),
	CONSTRAINT "salary_entries_reverses_check" CHECK (("salary_entries"."kind" = 'reversal') = ("salary_entries"."reverses_entry_id" is not null)),
	CONSTRAINT "salary_entries_reason_check" CHECK (("salary_entries"."kind" in ('advance_written_off', 'reversal')) = ("salary_entries"."reason" is not null)
        and char_length("salary_entries"."reason") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "salary_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "salary_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "salary_months" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"user_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"month" date NOT NULL,
	"person_name" text NOT NULL,
	"rate_kind" text NOT NULL,
	"rate_paise" bigint NOT NULL,
	"overtime_rate_paise" bigint,
	"paid_leaves_per_month" smallint NOT NULL,
	"days" jsonb NOT NULL,
	"settlement" boolean NOT NULL,
	"basic_paise" bigint NOT NULL,
	"absent_paise" bigint NOT NULL,
	"off_day_work_paise" bigint NOT NULL,
	"overtime_paise" bigint NOT NULL,
	"additions_paise" bigint NOT NULL,
	"deductions_paise" bigint NOT NULL,
	"fines_paise" bigint NOT NULL,
	"recovery_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"payable_paise" bigint NOT NULL,
	"advance_after_paise" bigint NOT NULL,
	"request_key" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_months_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "salary_months_id_user_unique" UNIQUE("business_id","id","user_id"),
	CONSTRAINT "salary_months_month_unique" UNIQUE("business_id","user_id","month"),
	CONSTRAINT "salary_months_request_key_unique" UNIQUE("business_id","request_key"),
	CONSTRAINT "salary_months_month_check" CHECK (extract(day from "salary_months"."month") = 1),
	CONSTRAINT "salary_months_rate_kind_check" CHECK ("salary_months"."rate_kind" in ('monthly', 'daily')),
	CONSTRAINT "salary_months_rate_check" CHECK ("salary_months"."rate_paise" > 0 and "salary_months"."overtime_rate_paise" > 0),
	CONSTRAINT "salary_months_days_check" CHECK (jsonb_typeof("salary_months"."days") = 'array'),
	CONSTRAINT "salary_months_amounts_check" CHECK ("salary_months"."basic_paise" >= 0 and "salary_months"."absent_paise" >= 0 and "salary_months"."off_day_work_paise" >= 0 and "salary_months"."overtime_paise" >= 0 and "salary_months"."additions_paise" >= 0 and "salary_months"."deductions_paise" >= 0 and "salary_months"."fines_paise" >= 0 and "salary_months"."recovery_paise" >= 0 and "salary_months"."payable_paise" >= 0 and "salary_months"."advance_after_paise" >= 0),
	CONSTRAINT "salary_months_total_check" CHECK ("salary_months"."payable_paise" = "salary_months"."basic_paise" - "salary_months"."absent_paise" + "salary_months"."off_day_work_paise" + "salary_months"."overtime_paise" + "salary_months"."additions_paise" - "salary_months"."deductions_paise" - "salary_months"."fines_paise" - "salary_months"."recovery_paise" + "salary_months"."round_off_paise"
        and "salary_months"."payable_paise" % 100 = 0 and abs("salary_months"."round_off_paise") <= 50)
);
--> statement-breakpoint
ALTER TABLE "salary_months" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "salary_months" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "staff_breaks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"user_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_breaks_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "staff_breaks_from_unique" UNIQUE("business_id","user_id","from_date"),
	CONSTRAINT "staff_breaks_dates_check" CHECK ("staff_breaks"."from_date" <= "staff_breaks"."to_date")
);
--> statement-breakpoint
ALTER TABLE "staff_breaks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_breaks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "salary_accounts" ADD CONSTRAINT "salary_accounts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_accounts" ADD CONSTRAINT "salary_accounts_user_fk" FOREIGN KEY ("business_id","user_id") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_accounts" ADD CONSTRAINT "salary_accounts_last_entry_fk" FOREIGN KEY ("business_id","last_entry_id") REFERENCES "public"."salary_entries"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_adjustments" ADD CONSTRAINT "salary_adjustments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_adjustments" ADD CONSTRAINT "salary_adjustments_user_fk" FOREIGN KEY ("business_id","user_id") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_adjustments" ADD CONSTRAINT "salary_adjustments_removes_fk" FOREIGN KEY ("business_id","removes_id") REFERENCES "public"."salary_adjustments"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_adjustments" ADD CONSTRAINT "salary_adjustments_created_by_fk" FOREIGN KEY ("business_id","created_by") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_entries" ADD CONSTRAINT "salary_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_entries" ADD CONSTRAINT "salary_entries_user_fk" FOREIGN KEY ("business_id","user_id") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_entries" ADD CONSTRAINT "salary_entries_branch_fk" FOREIGN KEY ("business_id","branch_id") REFERENCES "public"."branches"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_entries" ADD CONSTRAINT "salary_entries_month_fk" FOREIGN KEY ("business_id","salary_month_id","user_id") REFERENCES "public"."salary_months"("business_id","id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_entries" ADD CONSTRAINT "salary_entries_reverses_fk" FOREIGN KEY ("business_id","reverses_entry_id","user_id") REFERENCES "public"."salary_entries"("business_id","id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_entries" ADD CONSTRAINT "salary_entries_created_by_fk" FOREIGN KEY ("business_id","created_by") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_months" ADD CONSTRAINT "salary_months_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_months" ADD CONSTRAINT "salary_months_user_fk" FOREIGN KEY ("business_id","user_id") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_months" ADD CONSTRAINT "salary_months_branch_fk" FOREIGN KEY ("business_id","branch_id") REFERENCES "public"."branches"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_months" ADD CONSTRAINT "salary_months_created_by_fk" FOREIGN KEY ("business_id","created_by") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_breaks" ADD CONSTRAINT "staff_breaks_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_breaks" ADD CONSTRAINT "staff_breaks_user_fk" FOREIGN KEY ("business_id","user_id") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "salary_adjustments_month_idx" ON "salary_adjustments" USING btree ("business_id","month","user_id");--> statement-breakpoint
CREATE INDEX "salary_entries_user_idx" ON "salary_entries" USING btree ("business_id","user_id","id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "salary_accounts" AS PERMISSIVE FOR ALL TO public USING ("salary_accounts"."business_id" = (select app_current_business_id())) WITH CHECK ("salary_accounts"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "salary_accounts" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "salary_adjustments" AS PERMISSIVE FOR ALL TO public USING ("salary_adjustments"."business_id" = (select app_current_business_id())) WITH CHECK ("salary_adjustments"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "salary_adjustments" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "salary_entries" AS PERMISSIVE FOR ALL TO public USING ("salary_entries"."business_id" = (select app_current_business_id())) WITH CHECK ("salary_entries"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "salary_entries" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "salary_months" AS PERMISSIVE FOR ALL TO public USING ("salary_months"."business_id" = (select app_current_business_id())) WITH CHECK ("salary_months"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "salary_months" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "staff_breaks" AS PERMISSIVE FOR ALL TO public USING ("staff_breaks"."business_id" = (select app_current_business_id())) WITH CHECK ("staff_breaks"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "staff_breaks" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
-- Hand-written (ADRs 0047, 0054): a finalized month, its additions and deductions, the ledger and
-- the days someone was away are never edited. app_runtime keeps INSERT and SELECT from the default
-- privileges (0000); DELETE was never granted. An account keeps UPDATE.
REVOKE UPDATE ON "salary_months" FROM app_runtime;--> statement-breakpoint
REVOKE UPDATE ON "salary_adjustments" FROM app_runtime;--> statement-breakpoint
REVOKE UPDATE ON "salary_entries" FROM app_runtime;--> statement-breakpoint
REVOKE UPDATE ON "staff_breaks" FROM app_runtime;
