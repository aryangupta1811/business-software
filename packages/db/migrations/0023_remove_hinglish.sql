-- The owner removed Hinglish on 2026-12-23. A shop that printed its bills in Hinglish (`hi-Latn`)
-- now prints them in English, the same Latin letters. Only this setting changes: a bill doesn't
-- store its language, so old bills simply reprint in the shop's language.
--
-- FORCE ROW LEVEL SECURITY filters the migration role too, so the UPDATE would change 0 rows with
-- no error (ADR 0027). It runs between NO FORCE and FORCE inside this transaction, as in 0014. If a
-- `hi-Latn` row were somehow left, ADD CONSTRAINT would fail and roll the whole migration back.
ALTER TABLE "businesses" DROP CONSTRAINT "businesses_bill_language_check";--> statement-breakpoint
ALTER TABLE "businesses" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "businesses" SET "bill_language" = 'en' WHERE "bill_language" = 'hi-Latn';--> statement-breakpoint
ALTER TABLE "businesses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_bill_language_check" CHECK ("businesses"."bill_language" in ('en', 'hi'));
