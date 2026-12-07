CREATE TYPE "public"."job_status" AS ENUM('queued', 'claimed', 'accepted', 'running', 'completed', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"execution_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"status" "job_status" DEFAULT 'queued' NOT NULL,
	"required_capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"worker_id" uuid,
	"lease_id" uuid,
	"attempt" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"last_lease_renewed_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"cancellation_requested_at" timestamp with time zone,
	"cancellation_reason" text,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_attempt_non_negative" CHECK ("jobs"."attempt" >= 0),
	CONSTRAINT "jobs_max_attempts_positive" CHECK ("jobs"."max_attempts" > 0),
	CONSTRAINT "jobs_attempt_within_limit" CHECK ("jobs"."attempt" <= "jobs"."max_attempts"),
	CONSTRAINT "jobs_failure_code_format" CHECK ("jobs"."failure_code" is null or "jobs"."failure_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "jobs_cancellation_reason_not_empty" CHECK ("jobs"."cancellation_reason" is null or length(btrim("jobs"."cancellation_reason")) > 0),
	CONSTRAINT "jobs_active_lease_present" CHECK ("jobs"."status" not in ('claimed', 'accepted', 'running') or ("jobs"."worker_id" is not null and "jobs"."lease_id" is not null and "jobs"."lease_expires_at" is not null)),
	CONSTRAINT "jobs_queued_has_no_lease" CHECK ("jobs"."status" <> 'queued' or ("jobs"."worker_id" is null and "jobs"."lease_id" is null and "jobs"."lease_expires_at" is null)),
	CONSTRAINT "jobs_lease_expiry_after_claim" CHECK ("jobs"."lease_expires_at" is null or "jobs"."claimed_at" is null or "jobs"."lease_expires_at" >= "jobs"."claimed_at"),
	CONSTRAINT "jobs_requirements_no_secrets" CHECK (not ("jobs"."required_capabilities" ?| array['apiKey', 'api_key', 'credentials', 'credential', 'secret', 'password', 'accessToken', 'access_token', 'refreshToken', 'refresh_token', 'authorization', 'token']))
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_execution_unique" ON "jobs" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "jobs_organization_status_created_idx" ON "jobs" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE INDEX "jobs_worker_status_idx" ON "jobs" USING btree ("worker_id","status");--> statement-breakpoint
CREATE INDEX "jobs_lease_expires_at_idx" ON "jobs" USING btree ("lease_expires_at");