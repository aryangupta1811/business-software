CREATE TABLE "purchase_cancellations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"purchase_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"request_key" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_cancellations_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "purchase_cancellations_purchase_unique" UNIQUE("business_id","purchase_id"),
	CONSTRAINT "purchase_cancellations_request_key_unique" UNIQUE("business_id","request_key"),
	CONSTRAINT "purchase_cancellations_reason_check" CHECK (char_length("purchase_cancellations"."reason") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "purchase_cancellations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "purchase_cancellations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "purchase_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"purchase_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"item_id" uuid NOT NULL,
	"pack_id" uuid,
	"item_name" text NOT NULL,
	"item_hindi_name" text,
	"unit" text NOT NULL,
	"hsn" text NOT NULL,
	"quantity_thousandths" bigint NOT NULL,
	"free_thousandths" bigint NOT NULL,
	"unit_cost_paise" bigint NOT NULL,
	"discount_paise" bigint NOT NULL,
	"rate_basis_points" integer NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"stock_quantity" bigint NOT NULL,
	"cost_per_stock_unit_paise" bigint NOT NULL,
	"previous_purchase_price" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_lines_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "purchase_lines_line_unique" UNIQUE("business_id","purchase_id","line_no"),
	CONSTRAINT "purchase_lines_line_no_check" CHECK ("purchase_lines"."line_no" >= 1),
	CONSTRAINT "purchase_lines_quantity_check" CHECK ("purchase_lines"."quantity_thousandths" > 0 and "purchase_lines"."free_thousandths" >= 0 and "purchase_lines"."stock_quantity" > 0),
	CONSTRAINT "purchase_lines_rate_check" CHECK ("purchase_lines"."rate_basis_points" between 0 and 10000),
	CONSTRAINT "purchase_lines_amounts_check" CHECK ("purchase_lines"."unit_cost_paise" >= 0 and "purchase_lines"."discount_paise" >= 0 and "purchase_lines"."taxable_paise" >= 0 and "purchase_lines"."cgst_paise" >= 0 and "purchase_lines"."sgst_paise" >= 0 and "purchase_lines"."igst_paise" >= 0 and "purchase_lines"."cost_per_stock_unit_paise" >= 0),
	CONSTRAINT "purchase_lines_total_check" CHECK ("purchase_lines"."total_paise" = "purchase_lines"."taxable_paise" + "purchase_lines"."cgst_paise" + "purchase_lines"."sgst_paise" + "purchase_lines"."igst_paise")
);
--> statement-breakpoint
ALTER TABLE "purchase_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "purchase_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "purchase_payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"purchase_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_payments_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "purchase_payments_mode_unique" UNIQUE("business_id","purchase_id","mode"),
	CONSTRAINT "purchase_payments_mode_check" CHECK ("purchase_payments"."mode" in ('cash', 'upi', 'bank', 'cheque')),
	CONSTRAINT "purchase_payments_amount_check" CHECK ("purchase_payments"."amount_paise" > 0),
	CONSTRAINT "purchase_payments_reference_check" CHECK (char_length("purchase_payments"."reference") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "purchase_payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "purchase_payments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "purchases" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"branch_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"supplier_name" text NOT NULL,
	"supplier_gstin" text,
	"supplier_state_code" text NOT NULL,
	"bill_number" text NOT NULL,
	"bill_date" date NOT NULL,
	"financial_year" text NOT NULL,
	"business_date" date NOT NULL,
	"gst_status" text NOT NULL,
	"tax" text NOT NULL,
	"prices_include_tax" boolean NOT NULL,
	"charges_rate_basis_points" integer,
	"charges_taxable_paise" bigint,
	"charges_cgst_paise" bigint,
	"charges_sgst_paise" bigint,
	"charges_igst_paise" bigint,
	"charges_total_paise" bigint,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"igst_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"bill_total_paise" bigint NOT NULL,
	"due_date" date,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchases_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "purchases_request_key_unique" UNIQUE("business_id","request_key"),
	CONSTRAINT "purchases_bill_number_check" CHECK (char_length("purchases"."bill_number") between 1 and 30),
	CONSTRAINT "purchases_year_check" CHECK ("purchases"."financial_year" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "purchases_dates_check" CHECK ("purchases"."bill_date" <= "purchases"."business_date"),
	CONSTRAINT "purchases_gst_status_check" CHECK ("purchases"."gst_status" in ('unregistered', 'regular', 'composition')),
	CONSTRAINT "purchases_tax_check" CHECK ("purchases"."tax" in ('cgst-sgst', 'igst', 'none')),
	CONSTRAINT "purchases_supplier_tax_check" CHECK (("purchases"."supplier_gstin" is null) = ("purchases"."tax" = 'none')),
	CONSTRAINT "purchases_charges_check" CHECK (num_nulls("purchases"."charges_rate_basis_points", "purchases"."charges_taxable_paise", "purchases"."charges_cgst_paise", "purchases"."charges_sgst_paise", "purchases"."charges_igst_paise", "purchases"."charges_total_paise") in (0, 6)
        and "purchases"."charges_total_paise" = "purchases"."charges_taxable_paise" + "purchases"."charges_cgst_paise" + "purchases"."charges_sgst_paise" + "purchases"."charges_igst_paise"),
	CONSTRAINT "purchases_amounts_check" CHECK ("purchases"."taxable_paise" >= 0 and "purchases"."cgst_paise" >= 0 and "purchases"."sgst_paise" >= 0 and "purchases"."igst_paise" >= 0 and "purchases"."bill_total_paise" >= 0),
	CONSTRAINT "purchases_total_check" CHECK ("purchases"."total_paise" = "purchases"."taxable_paise" + "purchases"."cgst_paise" + "purchases"."sgst_paise" + "purchases"."igst_paise"),
	CONSTRAINT "purchases_bill_total_check" CHECK ("purchases"."bill_total_paise" = "purchases"."total_paise" + "purchases"."round_off_paise" and abs("purchases"."round_off_paise") <= 100)
);
--> statement-breakpoint
ALTER TABLE "purchases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "purchases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"gstin" text,
	"state_code" text NOT NULL,
	"credit_days" integer DEFAULT 30 NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "suppliers_name_check" CHECK (char_length("suppliers"."name") between 1 and 100),
	CONSTRAINT "suppliers_phone_check" CHECK ("suppliers"."phone" ~ '^[1-9][0-9]{9}$'),
	CONSTRAINT "suppliers_gstin_check" CHECK ("suppliers"."gstin" ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' and "suppliers"."state_code" = left("suppliers"."gstin", 2)),
	CONSTRAINT "suppliers_state_code_check" CHECK ("suppliers"."state_code" in ('01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '26', '27', '29', '30', '31', '32', '33', '34', '35', '36', '37', '38', '97')),
	CONSTRAINT "suppliers_credit_days_check" CHECK ("suppliers"."credit_days" between 0 and 365),
	CONSTRAINT "suppliers_version_check" CHECK ("suppliers"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "suppliers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "suppliers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_check";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "purchase_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_cancellations" ADD CONSTRAINT "purchase_cancellations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_cancellations" ADD CONSTRAINT "purchase_cancellations_purchase_fk" FOREIGN KEY ("business_id","purchase_id") REFERENCES "public"."purchases"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_cancellations" ADD CONSTRAINT "purchase_cancellations_created_by_fk" FOREIGN KEY ("business_id","created_by") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_purchase_fk" FOREIGN KEY ("business_id","purchase_id") REFERENCES "public"."purchases"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_item_fk" FOREIGN KEY ("business_id","item_id") REFERENCES "public"."items"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_payments" ADD CONSTRAINT "purchase_payments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_payments" ADD CONSTRAINT "purchase_payments_purchase_fk" FOREIGN KEY ("business_id","purchase_id") REFERENCES "public"."purchases"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_branch_fk" FOREIGN KEY ("business_id","branch_id") REFERENCES "public"."branches"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_supplier_fk" FOREIGN KEY ("business_id","supplier_id") REFERENCES "public"."suppliers"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_created_by_fk" FOREIGN KEY ("business_id","created_by") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_lines_item_idx" ON "purchase_lines" USING btree ("business_id","item_id");--> statement-breakpoint
CREATE INDEX "purchases_bill_number_idx" ON "purchases" USING btree ("business_id","supplier_id","financial_year",lower("bill_number"));--> statement-breakpoint
CREATE INDEX "purchases_branch_idx" ON "purchases" USING btree ("business_id","branch_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_live_gstin_unique" ON "suppliers" USING btree ("business_id","gstin") WHERE "suppliers"."gstin" is not null and "suppliers"."archived_at" is null;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_purchase_fk" FOREIGN KEY ("business_id","purchase_id") REFERENCES "public"."purchases"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_purchase_check" CHECK (("stock_movements"."kind" in ('purchase', 'purchase_cancelled')) = ("stock_movements"."purchase_id" is not null)
        and ("stock_movements"."kind" <> 'purchase' or "stock_movements"."quantity" > 0)
        and ("stock_movements"."kind" <> 'purchase_cancelled' or "stock_movements"."quantity" < 0));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_check" CHECK ("stock_movements"."kind" in ('opening', 'adjustment', 'sale', 'sale_cancelled', 'sale_return', 'purchase', 'purchase_cancelled'));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "purchase_cancellations" AS PERMISSIVE FOR ALL TO public USING ("purchase_cancellations"."business_id" = (select app_current_business_id())) WITH CHECK ("purchase_cancellations"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "purchase_cancellations" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "purchase_lines" AS PERMISSIVE FOR ALL TO public USING ("purchase_lines"."business_id" = (select app_current_business_id())) WITH CHECK ("purchase_lines"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "purchase_lines" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "purchase_payments" AS PERMISSIVE FOR ALL TO public USING ("purchase_payments"."business_id" = (select app_current_business_id())) WITH CHECK ("purchase_payments"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "purchase_payments" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "purchases" AS PERMISSIVE FOR ALL TO public USING ("purchases"."business_id" = (select app_current_business_id())) WITH CHECK ("purchases"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "purchases" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "suppliers" AS PERMISSIVE FOR ALL TO public USING ("suppliers"."business_id" = (select app_current_business_id())) WITH CHECK ("suppliers"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "suppliers" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
-- Hand-written (ADRs 0047, 0052): a purchase and its cancellation are never edited. app_runtime
-- keeps INSERT and SELECT from the default privileges (0000); DELETE was never granted. A supplier
-- keeps UPDATE.
REVOKE UPDATE ON "purchases" FROM app_runtime;--> statement-breakpoint
REVOKE UPDATE ON "purchase_lines" FROM app_runtime;--> statement-breakpoint
REVOKE UPDATE ON "purchase_payments" FROM app_runtime;--> statement-breakpoint
REVOKE UPDATE ON "purchase_cancellations" FROM app_runtime;
