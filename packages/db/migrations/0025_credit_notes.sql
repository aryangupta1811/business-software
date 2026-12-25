CREATE TABLE "credit_note_counters" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"branch_id" uuid NOT NULL,
	"financial_year" text NOT NULL,
	"last_number" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_note_counters_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "credit_note_counters_branch_year_unique" UNIQUE("business_id","branch_id","financial_year"),
	CONSTRAINT "credit_note_counters_year_check" CHECK ("credit_note_counters"."financial_year" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "credit_note_counters_last_number_check" CHECK ("credit_note_counters"."last_number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "credit_note_counters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_note_counters" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "credit_note_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"credit_note_id" uuid NOT NULL,
	"bill_line_id" uuid NOT NULL,
	"quantity_thousandths" bigint NOT NULL,
	"stock_quantity" bigint,
	"to_shelf" boolean,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_note_lines_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "credit_note_lines_line_unique" UNIQUE("business_id","credit_note_id","bill_line_id"),
	CONSTRAINT "credit_note_lines_quantity_check" CHECK ("credit_note_lines"."quantity_thousandths" > 0),
	CONSTRAINT "credit_note_lines_stock_check" CHECK ("credit_note_lines"."stock_quantity" >= 0 and ("credit_note_lines"."stock_quantity" is null) = ("credit_note_lines"."to_shelf" is null)),
	CONSTRAINT "credit_note_lines_amounts_check" CHECK ("credit_note_lines"."taxable_paise" >= 0 and "credit_note_lines"."cgst_paise" >= 0 and "credit_note_lines"."sgst_paise" >= 0 and "credit_note_lines"."igst_paise" >= 0),
	CONSTRAINT "credit_note_lines_total_check" CHECK ("credit_note_lines"."total_paise" = "credit_note_lines"."taxable_paise" + "credit_note_lines"."cgst_paise" + "credit_note_lines"."sgst_paise" + "credit_note_lines"."igst_paise")
);
--> statement-breakpoint
ALTER TABLE "credit_note_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_note_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "credit_note_refunds" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"credit_note_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_note_refunds_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "credit_note_refunds_mode_unique" UNIQUE("business_id","credit_note_id","mode"),
	CONSTRAINT "credit_note_refunds_mode_check" CHECK ("credit_note_refunds"."mode" in ('cash', 'upi', 'card', 'udhaar', 'advance')),
	CONSTRAINT "credit_note_refunds_amount_check" CHECK ("credit_note_refunds"."amount_paise" > 0),
	CONSTRAINT "credit_note_refunds_reference_check" CHECK (char_length("credit_note_refunds"."reference") between 1 and 40
        and ("credit_note_refunds"."reference" is null or "credit_note_refunds"."mode" in ('upi', 'card')))
);
--> statement-breakpoint
ALTER TABLE "credit_note_refunds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_note_refunds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "credit_notes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"bill_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"financial_year" text NOT NULL,
	"sequence" integer NOT NULL,
	"number" text NOT NULL,
	"business_date" date NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"refund_paise" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_notes_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "credit_notes_id_bill_unique" UNIQUE("business_id","id","bill_id"),
	CONSTRAINT "credit_notes_request_key_unique" UNIQUE("business_id","request_key"),
	CONSTRAINT "credit_notes_sequence_unique" UNIQUE("business_id","branch_id","financial_year","sequence"),
	CONSTRAINT "credit_notes_number_unique" UNIQUE("business_id","financial_year","number"),
	CONSTRAINT "credit_notes_year_check" CHECK ("credit_notes"."financial_year" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "credit_notes_sequence_check" CHECK ("credit_notes"."sequence" >= 1),
	CONSTRAINT "credit_notes_number_check" CHECK ("credit_notes"."number" ~ '^[A-Z0-9/-]{1,16}$'),
	CONSTRAINT "credit_notes_reason_check" CHECK ("credit_notes"."reason" in ('changed_mind', 'faulty', 'wrong_item', 'other')),
	CONSTRAINT "credit_notes_note_check" CHECK (char_length("credit_notes"."note") between 1 and 200
        and ("credit_notes"."reason" <> 'other' or "credit_notes"."note" is not null)),
	CONSTRAINT "credit_notes_amounts_check" CHECK ("credit_notes"."taxable_paise" >= 0 and "credit_notes"."cgst_paise" >= 0 and "credit_notes"."sgst_paise" >= 0 and "credit_notes"."igst_paise" >= 0 and "credit_notes"."refund_paise" >= 0),
	CONSTRAINT "credit_notes_total_check" CHECK ("credit_notes"."total_paise" = "credit_notes"."taxable_paise" + "credit_notes"."cgst_paise" + "credit_notes"."sgst_paise" + "credit_notes"."igst_paise"),
	CONSTRAINT "credit_notes_refund_check" CHECK ("credit_notes"."round_off_paise" between -99 and 99 and "credit_notes"."refund_paise" = "credit_notes"."total_paise" + "credit_notes"."round_off_paise" and "credit_notes"."refund_paise" % 100 = 0)
);
--> statement-breakpoint
ALTER TABLE "credit_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_notes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_check";--> statement-breakpoint
ALTER TABLE "udhaar_entries" DROP CONSTRAINT "udhaar_entries_kind_check";--> statement-breakpoint
ALTER TABLE "udhaar_entries" DROP CONSTRAINT "udhaar_entries_amount_check";--> statement-breakpoint
ALTER TABLE "udhaar_entries" DROP CONSTRAINT "udhaar_entries_bill_check";--> statement-breakpoint
-- Hand-written comment: a bill can be returned in parts, so it can have several `credit_note`
-- entries, each kept to one by its own unique index below. The index comes back below without that
-- kind; `bill`, `advance_used` and `bill_cancelled` stay once per bill. Nobody writes in between:
-- this migration is one transaction, and the ALTERs above have already locked the table.
DROP INDEX "udhaar_entries_bill_unique";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "credit_note_id" uuid;--> statement-breakpoint
ALTER TABLE "udhaar_entries" ADD COLUMN "credit_note_id" uuid;--> statement-breakpoint
ALTER TABLE "credit_note_counters" ADD CONSTRAINT "credit_note_counters_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_counters" ADD CONSTRAINT "credit_note_counters_branch_fk" FOREIGN KEY ("business_id","branch_id") REFERENCES "public"."branches"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_lines" ADD CONSTRAINT "credit_note_lines_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_lines" ADD CONSTRAINT "credit_note_lines_credit_note_fk" FOREIGN KEY ("business_id","credit_note_id") REFERENCES "public"."credit_notes"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_lines" ADD CONSTRAINT "credit_note_lines_bill_line_fk" FOREIGN KEY ("business_id","bill_line_id") REFERENCES "public"."bill_lines"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_refunds" ADD CONSTRAINT "credit_note_refunds_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_refunds" ADD CONSTRAINT "credit_note_refunds_credit_note_fk" FOREIGN KEY ("business_id","credit_note_id") REFERENCES "public"."credit_notes"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_bill_fk" FOREIGN KEY ("business_id","bill_id") REFERENCES "public"."bills"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_branch_fk" FOREIGN KEY ("business_id","branch_id") REFERENCES "public"."branches"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_created_by_fk" FOREIGN KEY ("business_id","created_by") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_note_lines_bill_line_idx" ON "credit_note_lines" USING btree ("business_id","bill_line_id");--> statement-breakpoint
CREATE INDEX "credit_notes_bill_idx" ON "credit_notes" USING btree ("business_id","bill_id","id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_credit_note_fk" FOREIGN KEY ("business_id","credit_note_id") REFERENCES "public"."credit_notes"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "udhaar_entries" ADD CONSTRAINT "udhaar_entries_credit_note_fk" FOREIGN KEY ("business_id","credit_note_id","bill_id") REFERENCES "public"."credit_notes"("business_id","id","bill_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "udhaar_entries_credit_note_unique" ON "udhaar_entries" USING btree ("business_id","credit_note_id") WHERE "udhaar_entries"."credit_note_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "udhaar_entries_bill_unique" ON "udhaar_entries" USING btree ("business_id","bill_id","kind") WHERE "udhaar_entries"."bill_id" is not null and "udhaar_entries"."kind" <> 'credit_note';--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_credit_note_check" CHECK (("stock_movements"."kind" = 'sale_return') = ("stock_movements"."credit_note_id" is not null)
        and ("stock_movements"."kind" <> 'sale_return' or "stock_movements"."quantity" > 0));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_check" CHECK ("stock_movements"."kind" in ('opening', 'adjustment', 'sale', 'sale_cancelled', 'sale_return'));--> statement-breakpoint
ALTER TABLE "udhaar_entries" ADD CONSTRAINT "udhaar_entries_credit_note_check" CHECK (("udhaar_entries"."kind" = 'credit_note') = ("udhaar_entries"."credit_note_id" is not null));--> statement-breakpoint
ALTER TABLE "udhaar_entries" ADD CONSTRAINT "udhaar_entries_kind_check" CHECK ("udhaar_entries"."kind" in ('opening', 'bill', 'advance_used', 'payment', 'payment_reversal', 'bill_cancelled', 'credit_note'));--> statement-breakpoint
ALTER TABLE "udhaar_entries" ADD CONSTRAINT "udhaar_entries_amount_check" CHECK (("udhaar_entries"."kind" in ('bill', 'advance_used', 'payment_reversal') and "udhaar_entries"."amount_paise" > 0)
        or ("udhaar_entries"."kind" in ('payment', 'bill_cancelled', 'credit_note') and "udhaar_entries"."amount_paise" < 0)
        or ("udhaar_entries"."kind" = 'opening' and "udhaar_entries"."amount_paise" <> 0));--> statement-breakpoint
ALTER TABLE "udhaar_entries" ADD CONSTRAINT "udhaar_entries_bill_check" CHECK (("udhaar_entries"."kind" in ('bill', 'advance_used', 'bill_cancelled', 'credit_note')) = ("udhaar_entries"."bill_id" is not null));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "credit_note_counters" AS PERMISSIVE FOR ALL TO public USING ("credit_note_counters"."business_id" = (select app_current_business_id())) WITH CHECK ("credit_note_counters"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "credit_note_counters" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "credit_note_lines" AS PERMISSIVE FOR ALL TO public USING ("credit_note_lines"."business_id" = (select app_current_business_id())) WITH CHECK ("credit_note_lines"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "credit_note_lines" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "credit_note_refunds" AS PERMISSIVE FOR ALL TO public USING ("credit_note_refunds"."business_id" = (select app_current_business_id())) WITH CHECK ("credit_note_refunds"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "credit_note_refunds" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "credit_notes" AS PERMISSIVE FOR ALL TO public USING ("credit_notes"."business_id" = (select app_current_business_id())) WITH CHECK ("credit_notes"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "credit_notes" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
-- Hand-written (ADRs 0047, 0051): a credit note is never edited. app_runtime keeps INSERT and
-- SELECT from the default privileges (0000); DELETE was never granted. The counter keeps UPDATE.
REVOKE UPDATE ON "credit_notes" FROM app_runtime;--> statement-breakpoint
REVOKE UPDATE ON "credit_note_lines" FROM app_runtime;--> statement-breakpoint
REVOKE UPDATE ON "credit_note_refunds" FROM app_runtime;
