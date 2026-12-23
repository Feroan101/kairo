ALTER TYPE "public"."execution_status" ADD VALUE 'analysing' BEFORE 'starting';--> statement-breakpoint
ALTER TYPE "public"."execution_status" ADD VALUE 'routing' BEFORE 'starting';--> statement-breakpoint
ALTER TYPE "public"."execution_status" ADD VALUE 'waiting_for_tool' BEFORE 'recovering';--> statement-breakpoint
ALTER TYPE "public"."execution_status" ADD VALUE 'waiting_for_user' BEFORE 'recovering';--> statement-breakpoint
ALTER TYPE "public"."execution_status" ADD VALUE 'cancelling' BEFORE 'recovering';--> statement-breakpoint
ALTER TABLE "executions" ADD COLUMN "execution_plan" jsonb;