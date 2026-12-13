CREATE TABLE "execution_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"execution_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"worker_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"schema_version" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"correlation_id" uuid,
	"causation_id" uuid,
	"source_component" text NOT NULL,
	"source_instance_id" text,
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "execution_events_type_format" CHECK ("execution_events"."type" ~ '^[a-z][a-z0-9]*(\.[a-z0-9]+)+$'),
	CONSTRAINT "execution_events_schema_version_not_empty" CHECK (length("execution_events"."schema_version") > 0),
	CONSTRAINT "execution_events_source_not_empty" CHECK (length("execution_events"."source_component") > 0)
);
--> statement-breakpoint
ALTER TABLE "execution_events" ADD CONSTRAINT "execution_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_events" ADD CONSTRAINT "execution_events_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_events" ADD CONSTRAINT "execution_events_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_events" ADD CONSTRAINT "execution_events_worker_id_workers_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."workers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "execution_events_execution_event_unique" ON "execution_events" USING btree ("execution_id","event_id");--> statement-breakpoint
CREATE INDEX "execution_events_execution_occurred_idx" ON "execution_events" USING btree ("execution_id","occurred_at");--> statement-breakpoint
CREATE INDEX "execution_events_job_idx" ON "execution_events" USING btree ("job_id");