ALTER TABLE "jobs" ADD COLUMN "generation_interrupt_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "generation_interrupt_reason" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_generation_interrupt_reason_not_empty" CHECK ("jobs"."generation_interrupt_reason" is null or length(btrim("jobs"."generation_interrupt_reason")) > 0);