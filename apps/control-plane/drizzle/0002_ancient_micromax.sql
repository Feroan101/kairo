CREATE TYPE "public"."execution_status" AS ENUM('queued', 'starting', 'running', 'recovering', 'completed', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "executions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"requested_by_user_id" uuid,
	"status" "execution_status" DEFAULT 'queued' NOT NULL,
	"task" text NOT NULL,
	"correlation_id" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"cancellation_requested_at" timestamp with time zone,
	"cancellation_reason" text,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "executions_task_not_empty" CHECK (length(btrim("executions"."task")) > 0),
	CONSTRAINT "executions_failure_code_format" CHECK ("executions"."failure_code" is null or "executions"."failure_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "executions_cancellation_reason_not_empty" CHECK ("executions"."cancellation_reason" is null or length(btrim("executions"."cancellation_reason")) > 0),
	CONSTRAINT "executions_started_after_created" CHECK ("executions"."started_at" is null or "executions"."started_at" >= "executions"."created_at"),
	CONSTRAINT "executions_finished_after_created" CHECK ("executions"."finished_at" is null or "executions"."finished_at" >= "executions"."created_at")
);
--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "executions_organization_created_idx" ON "executions" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "executions_agent_idx" ON "executions" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "executions_status_idx" ON "executions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "executions_requester_idx" ON "executions" USING btree ("requested_by_user_id");--> statement-breakpoint
CREATE INDEX "executions_correlation_idx" ON "executions" USING btree ("correlation_id");