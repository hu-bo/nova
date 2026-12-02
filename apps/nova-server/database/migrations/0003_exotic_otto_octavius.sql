ALTER TABLE "model_configs" ADD COLUMN "parameters" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "model_configs" ADD COLUMN "variants" jsonb;--> statement-breakpoint
ALTER TABLE "model_configs" ADD COLUMN "supports_tools" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "model_providers" ADD COLUMN "connection_type" text;--> statement-breakpoint
ALTER TABLE "model_providers" ADD COLUMN "parameters" jsonb DEFAULT '{}'::jsonb NOT NULL;