CREATE TABLE "assistant_calls" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"user_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"cache_write_tokens" integer NOT NULL,
	"cache_read_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"cost_micro_usd" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_calls_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "assistant_calls_amounts_check" CHECK (least("assistant_calls"."input_tokens", "assistant_calls"."cache_write_tokens", "assistant_calls"."cache_read_tokens", "assistant_calls"."output_tokens", "assistant_calls"."cost_micro_usd") >= 0)
);
--> statement-breakpoint
ALTER TABLE "assistant_calls" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assistant_calls" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "assistant_questions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"chat_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"question" text NOT NULL,
	"answer" text NOT NULL,
	"lookups" jsonb NOT NULL,
	"unchecked_numbers" text[] NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_questions_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "assistant_questions_request_key_unique" UNIQUE("business_id","user_id","request_key"),
	CONSTRAINT "assistant_questions_question_check" CHECK (char_length("assistant_questions"."question") between 1 and 500),
	CONSTRAINT "assistant_questions_outcome_check" CHECK ("assistant_questions"."outcome" in ('answered', 'refused', 'limit', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "assistant_questions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assistant_questions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "assistant_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_calls" ADD CONSTRAINT "assistant_calls_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_calls" ADD CONSTRAINT "assistant_calls_user_fk" FOREIGN KEY ("business_id","user_id") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_questions" ADD CONSTRAINT "assistant_questions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_questions" ADD CONSTRAINT "assistant_questions_user_fk" FOREIGN KEY ("business_id","user_id") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_questions_user_idx" ON "assistant_questions" USING btree ("business_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "assistant_questions_chat_idx" ON "assistant_questions" USING btree ("business_id","chat_id","created_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "assistant_calls" AS PERMISSIVE FOR ALL TO public USING ("assistant_calls"."business_id" = (select app_current_business_id())) WITH CHECK ("assistant_calls"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "assistant_calls" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "assistant_questions" AS PERMISSIVE FOR ALL TO public USING ("assistant_questions"."business_id" = (select app_current_business_id())) WITH CHECK ("assistant_questions"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "assistant_questions" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
-- Hand-written (ADR 0056): what was asked, answered and paid is never edited. app_runtime keeps
-- INSERT and SELECT from the default privileges (0000); DELETE was never granted.
REVOKE UPDATE ON "assistant_questions" FROM app_runtime;--> statement-breakpoint
REVOKE UPDATE ON "assistant_calls" FROM app_runtime;--> statement-breakpoint
-- The month's AI money (`09` #19): $15 for the whole app, $5 for each business. The first figure
-- crosses businesses, which Row-Level Security forbids, so both live in schema auth, which
-- app_runtime can't use at all, behind the one function below.
CREATE TABLE "auth"."assistant_months" (
	"month" date PRIMARY KEY NOT NULL,
	"micro_usd" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "assistant_months_check" CHECK ("micro_usd" >= 0 and extract(day from "month") = 1)
);--> statement-breakpoint
CREATE TABLE "auth"."assistant_spend" (
	"month" date NOT NULL,
	"business_id" uuid NOT NULL,
	"micro_usd" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "assistant_spend_pk" PRIMARY KEY ("month", "business_id"),
	CONSTRAINT "assistant_spend_month_fk" FOREIGN KEY ("month") REFERENCES "auth"."assistant_months"("month"),
	CONSTRAINT "assistant_spend_business_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id"),
	CONSTRAINT "assistant_spend_check" CHECK ("micro_usd" >= 0)
);--> statement-breakpoint
-- Adds p_amount to the current business's month and the app's, if neither goes over its cap. A
-- null cap always adds: for the difference between what was set aside and what a call really cost
-- (which may be negative). An amount of 0 only reads. `used` is the current business's total,
-- `left_over` what may still be spent. A demo reset makes a new business each week, so all demo
-- businesses share one $5. The month's row is locked first, so calls are counted one at a time.
CREATE FUNCTION "public"."app_assistant_spend"(p_month date, p_amount bigint, p_business_cap bigint, p_app_cap bigint)
	RETURNS TABLE (allowed boolean, used bigint, left_over bigint)
	LANGUAGE plpgsql VOLATILE SECURITY DEFINER
	SET search_path = pg_catalog, pg_temp
AS $$
declare
	own uuid := public.app_current_business_id();
	app_used bigint;
	own_used bigint;
	ok boolean;
begin
	if own is null then
		raise exception 'app_assistant_spend needs a business' using errcode = 'P0002';
	end if;
	insert into auth.assistant_months (month) values (p_month) on conflict do nothing;
	select m.micro_usd into app_used from auth.assistant_months m where m.month = p_month for update;
	if exists (select 1 from auth.demo_businesses d where d.business_id = own) then
		select coalesce(sum(s.micro_usd), 0) into own_used
		  from auth.assistant_spend s join auth.demo_businesses d on d.business_id = s.business_id
		 where s.month = p_month;
	else
		select coalesce(sum(s.micro_usd), 0) into own_used
		  from auth.assistant_spend s where s.month = p_month and s.business_id = own;
	end if;
	ok := (p_business_cap is null or own_used + p_amount <= p_business_cap)
	  and (p_app_cap is null or app_used + p_amount <= p_app_cap);
	if ok and p_amount <> 0 then
		update auth.assistant_months m set micro_usd = m.micro_usd + p_amount where m.month = p_month;
		insert into auth.assistant_spend (month, business_id) values (p_month, own) on conflict do nothing;
		update auth.assistant_spend s set micro_usd = s.micro_usd + p_amount
		 where s.month = p_month and s.business_id = own;
		own_used := own_used + p_amount;
		app_used := app_used + p_amount;
	end if;
	return query select ok, own_used,
		greatest(0, least(coalesce(p_business_cap, own_used) - own_used, coalesce(p_app_cap, app_used) - app_used));
end
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "public"."app_assistant_spend"(date, bigint, bigint, bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "public"."app_assistant_spend"(date, bigint, bigint, bigint) TO app_runtime;
