CREATE TYPE "public"."provider_connection_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."provider_connection_type" AS ENUM('anthropic', 'gemini', 'ollama', 'openai');--> statement-breakpoint
CREATE TYPE "public"."provider_validation_status" AS ENUM('unknown', 'valid', 'invalid');--> statement-breakpoint
CREATE TABLE "provider_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"type" "provider_connection_type" NOT NULL,
	"name" text NOT NULL,
	"status" "provider_connection_status" DEFAULT 'active' NOT NULL,
	"base_url" text,
	"credential_ciphertext" text,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"validation_status" "provider_validation_status" DEFAULT 'unknown' NOT NULL,
	"validation_code" text,
	"last_validated_at" timestamp with time zone,
	"credential_updated_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_connections_name_not_empty" CHECK (length(btrim("provider_connections"."name")) > 0),
	CONSTRAINT "provider_connections_base_url_format" CHECK ("provider_connections"."base_url" is null or "provider_connections"."base_url" ~ '^https?://'),
	CONSTRAINT "provider_connections_credential_matches_type" CHECK (("provider_connections"."type" = 'ollama' and "provider_connections"."credential_ciphertext" is null) or ("provider_connections"."type" <> 'ollama' and "provider_connections"."credential_ciphertext" is not null)),
	CONSTRAINT "provider_connections_settings_no_secrets" CHECK (not ("provider_connections"."settings" ?| array['apiKey', 'api_key', 'credentials', 'credential', 'secret', 'password', 'accessToken', 'access_token', 'refreshToken', 'refresh_token', 'authorization', 'token'])),
	CONSTRAINT "provider_connections_validation_code_format" CHECK ("provider_connections"."validation_code" is null or "provider_connections"."validation_code" ~ '^[A-Z][A-Z0-9_]{1,63}$')
);
--> statement-breakpoint
CREATE TABLE "provider_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider_connection_id" uuid NOT NULL,
	"provider_type" "provider_connection_type" NOT NULL,
	"model_id" text NOT NULL,
	"display_name" text NOT NULL,
	"capabilities" jsonb DEFAULT '{"streaming":true,"toolCalls":true,"structuredOutput":false}'::jsonb NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	"discovered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_models_model_id_not_empty" CHECK (length(btrim("provider_models"."model_id")) > 0),
	CONSTRAINT "provider_models_display_name_not_empty" CHECK (length(btrim("provider_models"."display_name")) > 0),
	CONSTRAINT "provider_models_model_id_format" CHECK ("provider_models"."model_id" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$')
);
--> statement-breakpoint
ALTER TABLE "provider_connections" ADD CONSTRAINT "provider_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_connections" ADD CONSTRAINT "provider_connections_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_connections" ADD CONSTRAINT "provider_connections_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_models" ADD CONSTRAINT "provider_models_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_models" ADD CONSTRAINT "provider_models_provider_connection_id_provider_connections_id_fk" FOREIGN KEY ("provider_connection_id") REFERENCES "public"."provider_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_connections_organization_name_unique" ON "provider_connections" USING btree ("organization_id","name");--> statement-breakpoint
CREATE INDEX "provider_connections_organization_type_idx" ON "provider_connections" USING btree ("organization_id","type");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_models_connection_model_unique" ON "provider_models" USING btree ("provider_connection_id","model_id");--> statement-breakpoint
CREATE INDEX "provider_models_organization_type_idx" ON "provider_models" USING btree ("organization_id","provider_type");--> statement-breakpoint
CREATE INDEX "provider_models_connection_available_idx" ON "provider_models" USING btree ("provider_connection_id","available");