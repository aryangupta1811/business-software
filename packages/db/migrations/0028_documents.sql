CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"business_id" uuid DEFAULT app_current_business_id() NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"content_hash" text NOT NULL,
	"data" jsonb NOT NULL,
	"file_name" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"pdf" "bytea",
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "documents_business_id_id_unique" UNIQUE("business_id","id"),
	CONSTRAINT "documents_kind_check" CHECK ("documents"."kind" in ('bill', 'credit_note', 'udhaar_statement')),
	CONSTRAINT "documents_status_check" CHECK ("documents"."status" in ('waiting', 'ready', 'failed')),
	CONSTRAINT "documents_hash_check" CHECK ("documents"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "documents_file_name_check" CHECK ("documents"."file_name" ~ '^[A-Za-z0-9._-]{1,100}$'),
	CONSTRAINT "documents_finished_check" CHECK (("documents"."status" = 'ready') = ("documents"."pdf" is not null)
        and ("documents"."status" = 'waiting') = ("documents"."finished_at" is null))
);
--> statement-breakpoint
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_created_by_fk" FOREIGN KEY ("business_id","created_by") REFERENCES "public"."users"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "documents_content_unique" ON "documents" USING btree ("business_id","kind","subject_id","content_hash") WHERE "documents"."status" <> 'failed';--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "documents" AS PERMISSIVE FOR ALL TO public USING ("documents"."business_id" = (select app_current_business_id())) WITH CHECK ("documents"."business_id" = (select app_current_business_id()));--> statement-breakpoint
CREATE POLICY "backup_read" ON "documents" AS PERMISSIVE FOR SELECT TO "app_backup" USING (true);--> statement-breakpoint
CREATE POLICY "finished_once" ON "documents" AS RESTRICTIVE FOR UPDATE TO public USING ("documents"."status" = 'waiting') WITH CHECK ("documents"."status" <> 'waiting');--> statement-breakpoint
-- The worker fills these three columns once (the finished_once policy); what was asked for, by whom
-- and what it prints never change. INSERT and SELECT stay from the default privileges (0000).
REVOKE UPDATE ON "documents" FROM app_runtime;--> statement-breakpoint
GRANT UPDATE ("status", "pdf", "finished_at") ON "documents" TO app_runtime;
