CREATE TYPE "public"."worker_health" AS ENUM('unknown', 'healthy', 'degraded');--> statement-breakpoint
CREATE TYPE "public"."worker_status" AS ENUM('pending', 'online', 'offline', 'disabled');--> statement-breakpoint
CREATE TABLE "workers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"status" "worker_status" DEFAULT 'pending' NOT NULL,
	"health" "worker_health" DEFAULT 'unknown' NOT NULL,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"active_executions" integer DEFAULT 0 NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"connected_at" timestamp with time zone,
	"disconnected_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workers_name_not_empty" CHECK (length(btrim("workers"."name")) > 0),
	CONSTRAINT "workers_token_hash_format" CHECK ("workers"."token_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "workers_active_executions_non_negative" CHECK ("workers"."active_executions" >= 0),
	CONSTRAINT "workers_capabilities_no_secrets" CHECK (not ("workers"."capabilities" ?| array['apiKey', 'api_key', 'credentials', 'credential', 'secret', 'password', 'accessToken', 'access_token', 'refreshToken', 'refresh_token', 'authorization', 'token'])),
	CONSTRAINT "workers_disconnected_after_connected" CHECK ("workers"."disconnected_at" is null or "workers"."connected_at" is null or "workers"."disconnected_at" >= "workers"."connected_at")
);
--> statement-breakpoint
ALTER TABLE "workers" ADD CONSTRAINT "workers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workers" ADD CONSTRAINT "workers_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workers_organization_name_unique" ON "workers" USING btree ("organization_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "workers_token_hash_unique" ON "workers" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "workers_organization_status_idx" ON "workers" USING btree ("organization_id","status");