CREATE TABLE "bill_cancellations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"bill_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"request_key" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_cancellations_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "bill_cancellations_bill_unique" UNIQUE("business_id","bill_id"),
	CONSTRAINT "bill_cancellations_request_key_unique" UNIQUE("business_id","request_key"),
	CONSTRAINT "bill_cancellations_reason_check" CHECK (char_length("bill_cancellations"."reason") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "bill_cancellations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bill_cancellations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_check";--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_bill_check";--> statement-breakpoint
ALTER TABLE "udhaar_entries" DROP CONSTRAINT "udhaar_entries_kind_check";--> statement-breakpoint
ALTER TABLE "udhaar_entries" DROP CONSTRAINT "udhaar_entries_amount_check";--> statement-breakpoint
ALTER TABLE "udhaar_entries" DROP CONSTRAINT "udhaar_entries_bill_check";--> statement-breakpoint
ALTER TABLE "bill_cancellations" ADD CONSTRAINT "bill_cancellations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_cancellations" ADD CONSTRAINT "bill_cancellations_bill_fk" FOREIGN KEY ("business_id","bill_id") REFERENCES "public"."bills"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_cancellations" ADD CONSTRAINT "bill_cancellations_branch_fk" FOREIGN KEY ("business_id","branch_id") REFERENCES "public"."branches"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_cancellations" ADD CONSTRAINT "bill_cancellations_created_by_fk" FOREIGN KEY ("business_id","created_by") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_check" CHECK ("stock_movements"."kind" in ('opening', 'adjustment', 'sale', 'sale_cancelled'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_bill_check" CHECK (("stock_movements"."kind" in ('sale', 'sale_cancelled')) = ("stock_movements"."bill_id" is not null)
        and ("stock_movements"."kind" <> 'sale' or "stock_movements"."quantity" < 0)
        and ("stock_movements"."kind" <> 'sale_cancelled' or "stock_movements"."quantity" > 0));--> statement-breakpoint
ALTER TABLE "udhaar_entries" ADD CONSTRAINT "udhaar_entries_kind_check" CHECK ("udhaar_entries"."kind" in ('opening', 'bill', 'advance_used', 'payment', 'payment_reversal', 'bill_cancelled'));--> statement-breakpoint
ALTER TABLE "udhaar_entries" ADD CONSTRAINT "udhaar_entries_amount_check" CHECK (("udhaar_entries"."kind" in ('bill', 'advance_used', 'payment_reversal') and "udhaar_entries"."amount_paise" > 0)
        or ("udhaar_entries"."kind" in ('payment', 'bill_cancelled') and "udhaar_entries"."amount_paise" < 0)
        or ("udhaar_entries"."kind" = 'opening' and "udhaar_entries"."amount_paise" <> 0));--> statement-breakpoint
ALTER TABLE "udhaar_entries" ADD CONSTRAINT "udhaar_entries_bill_check" CHECK (("udhaar_entries"."kind" in ('bill', 'advance_used', 'bill_cancelled')) = ("udhaar_entries"."bill_id" is not null));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bill_cancellations" AS PERMISSIVE FOR ALL TO public USING ("bill_cancellations"."business_id" = (select app_current_business_id())) WITH CHECK ("bill_cancellations"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "bill_cancellations" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
-- Hand-written (ADRs 0047, 0051): a cancellation is never edited. app_runtime keeps INSERT and
-- SELECT from the default privileges (0000); DELETE was never granted.
REVOKE UPDATE ON "bill_cancellations" FROM app_runtime;
