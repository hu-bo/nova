CREATE TABLE "conversations" (
	"id" "bytea" PRIMARY KEY DEFAULT substring(uuid_send(gen_random_uuid()) from 1 for 6)
  || substring(uuid_send(gen_random_uuid()) from 10 for 6) NOT NULL,
	"owner_user_id" bigint NOT NULL,
	"mode" text NOT NULL,
	"project_id" uuid,
	"creation_key" text,
	"creation_fingerprint" text,
	"title" text,
	"context_epoch" bigint DEFAULT 1 NOT NULL,
	"active_run_id" "bytea",
	"latest_run_id" "bytea",
	"last_event_sequence" bigint DEFAULT 0 NOT NULL,
	"event_floor_sequence" bigint DEFAULT 0 NOT NULL,
	"last_message_sequence" bigint DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"aggregate_id" text,
	"dedupe_key" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"lease_until" timestamp with time zone,
	"status" text DEFAULT 'queued' NOT NULL,
	"safe_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" "bytea" NOT NULL,
	"run_id" "bytea",
	"sequence" bigint NOT NULL,
	"role" text NOT NULL,
	"state" text DEFAULT 'completed' NOT NULL,
	"blocks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" jsonb,
	"skill" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"public_name" text NOT NULL,
	"provider_id" uuid NOT NULL,
	"upstream_name" text NOT NULL,
	"context_window" integer NOT NULL,
	"max_output" integer NOT NULL,
	"thinking_levels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"parallel_tool_calls" boolean DEFAULT true NOT NULL,
	"reasoning_format" text DEFAULT 'none' NOT NULL,
	"supports_images" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"price_in" numeric(20, 8) DEFAULT '0' NOT NULL,
	"price_out" numeric(20, 8) DEFAULT '0' NOT NULL,
	"price_cache_read" numeric(20, 8) DEFAULT '0' NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_configs_context_window_range" CHECK ("model_configs"."context_window" between 1 and 10000000),
	CONSTRAINT "model_configs_max_output_range" CHECK ("model_configs"."max_output" between 1 and 10000000)
);
--> statement-breakpoint
CREATE TABLE "model_providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"protocol" text NOT NULL,
	"adapter_id" text,
	"name" text NOT NULL,
	"base_url" text NOT NULL,
	"credential_ciphertext" text,
	"credential_masked" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"owner_id" bigint,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_usages" (
	"run_id" "bytea" PRIMARY KEY NOT NULL,
	"conversation_id" "bytea" NOT NULL,
	"conversation_title" text NOT NULL,
	"model_id" uuid NOT NULL,
	"model_name" text NOT NULL,
	"model_config_version" integer NOT NULL,
	"status" text NOT NULL,
	"input_tokens" bigint NOT NULL,
	"output_tokens" bigint NOT NULL,
	"cache_read_tokens" bigint NOT NULL,
	"reasoning_tokens" bigint NOT NULL,
	"cost" numeric(38, 8) NOT NULL,
	"estimated" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pending_inputs" (
	"id" "bytea" PRIMARY KEY DEFAULT substring(uuid_send(gen_random_uuid()) from 1 for 6)
  || substring(uuid_send(gen_random_uuid()) from 10 for 6) NOT NULL,
	"conversation_id" "bytea" NOT NULL,
	"sequence" bigint NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"payload" jsonb NOT NULL,
	"idempotency_key" text,
	"fingerprint" text NOT NULL,
	"run_id" "bytea",
	"message_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"runner_id" uuid,
	"remote_connection_id" uuid,
	"workspace_id" text NOT NULL,
	"canonical_cwd" text NOT NULL,
	"instructions" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invalidated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" bigint NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "remote_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" bigint NOT NULL,
	"name" text NOT NULL,
	"hostname" text NOT NULL,
	"port" integer DEFAULT 22 NOT NULL,
	"username" text NOT NULL,
	"root_path" text NOT NULL,
	"auth_method" text NOT NULL,
	"credential_ciphertext" text NOT NULL,
	"passphrase_ciphertext" text,
	"host_fingerprint" text,
	"last_checked_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "run_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" "bytea" NOT NULL,
	"tool_execution_id" text NOT NULL,
	"skill_version_id" uuid,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" bigint DEFAULT 0 NOT NULL,
	"sha256" text,
	"object_key" text,
	"state" text DEFAULT 'publishing' NOT NULL,
	"preview" text DEFAULT 'download' NOT NULL,
	"upload_started_at" timestamp with time zone,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" "bytea" PRIMARY KEY DEFAULT substring(uuid_send(gen_random_uuid()) from 1 for 6)
  || substring(uuid_send(gen_random_uuid()) from 10 for 6) NOT NULL,
	"conversation_id" "bytea" NOT NULL,
	"state" text NOT NULL,
	"deadline_at" timestamp with time zone,
	"failure_reason" text,
	"checkpoint" jsonb,
	"checkpoint_metadata" jsonb,
	"checkpoint_revision" bigint DEFAULT 1 NOT NULL,
	"effect_state" text DEFAULT 'known' NOT NULL,
	"projection" jsonb,
	"stream_state" jsonb,
	"fence" bigint DEFAULT 1 NOT NULL,
	"worker_id" text,
	"lease_until" timestamp with time zone,
	"revision" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runner_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" bigint NOT NULL,
	"token_hash" text NOT NULL,
	"token_ciphertext" text,
	"prev_token_hash" text,
	"label" text,
	"capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rotated_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" bigint NOT NULL,
	"runner_id" text NOT NULL,
	"boot_id" text,
	"workspace_id" text,
	"capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session_commits" (
	"run_id" "bytea" NOT NULL,
	"revision" bigint NOT NULL,
	"batch" jsonb NOT NULL,
	CONSTRAINT "session_commits_run_id_revision_pk" PRIMARY KEY("run_id","revision")
);
--> statement-breakpoint
CREATE TABLE "skill_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"skill_id" uuid NOT NULL,
	"version" text NOT NULL,
	"body" text NOT NULL,
	"slug" text NOT NULL,
	"description" text NOT NULL,
	"display_name" text,
	"requirements" jsonb NOT NULL,
	"sha256" text NOT NULL,
	"source_sha256" text,
	"resources" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"owner_user_id" bigint,
	"project_id" uuid,
	"runner_id" uuid,
	"workspace_id" text,
	"relative_cwd" text,
	"slug" text NOT NULL,
	"display_name" text,
	"description" text DEFAULT '' NOT NULL,
	"draft_body" text,
	"draft_requirements" jsonb,
	"draft_revision" integer DEFAULT 1 NOT NULL,
	"current_published_version_id" uuid,
	"disabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spec_revisions" (
	"spec_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"requirements_md" text DEFAULT '' NOT NULL,
	"design_md" text,
	"task_plan" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviews" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"acceptance" jsonb,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spec_revisions_spec_id_revision_pk" PRIMARY KEY("spec_id","revision")
);
--> statement-breakpoint
CREATE TABLE "spec_task_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"spec_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"task_key" text NOT NULL,
	"pending_input_id" "bytea" NOT NULL,
	"request_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "spec_task_attempts_pending_input_id_unique" UNIQUE("pending_input_id")
);
--> statement-breakpoint
CREATE TABLE "specs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"conversation_id" "bytea" NOT NULL,
	"title" text NOT NULL,
	"current_revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "specs_conversation_id_unique" UNIQUE("conversation_id")
);
--> statement-breakpoint
CREATE TABLE "ui_events" (
	"conversation_id" "bytea" NOT NULL,
	"sequence" bigint NOT NULL,
	"run_id" "bytea",
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	CONSTRAINT "ui_events_pkey" PRIMARY KEY("conversation_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"identity_id" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "model_usages" ADD CONSTRAINT "model_usages_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_usages" ADD CONSTRAINT "model_usages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_artifacts" ADD CONSTRAINT "run_artifacts_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_artifacts" ADD CONSTRAINT "run_artifacts_skill_version_id_skill_versions_id_fk" FOREIGN KEY ("skill_version_id") REFERENCES "public"."skill_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_commits" ADD CONSTRAINT "session_commits_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_versions" ADD CONSTRAINT "skill_versions_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spec_revisions" ADD CONSTRAINT "spec_revisions_spec_id_specs_id_fk" FOREIGN KEY ("spec_id") REFERENCES "public"."specs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spec_task_attempts" ADD CONSTRAINT "spec_task_attempts_revision_fk" FOREIGN KEY ("spec_id","revision") REFERENCES "public"."spec_revisions"("spec_id","revision") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_creation_key_unique" ON "conversations" USING btree ("owner_user_id","creation_key") WHERE "conversations"."creation_key" is not null;--> statement-breakpoint
CREATE INDEX "jobs_status_available_idx" ON "jobs" USING btree ("status","available_at");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_kind_aggregate_dedupe_idx" ON "jobs" USING btree ("kind","aggregate_id","dedupe_key");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_conversation_sequence_unique" ON "messages" USING btree ("conversation_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "model_configs_public_name_unique" ON "model_configs" USING btree ("public_name");--> statement-breakpoint
CREATE INDEX "model_configs_provider_id_idx" ON "model_configs" USING btree ("provider_id");--> statement-breakpoint
CREATE INDEX "model_configs_deleted_at_idx" ON "model_configs" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "model_providers_deleted_at_idx" ON "model_providers" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "model_usages_created_at_idx" ON "model_usages" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "model_usages_model_created_at_idx" ON "model_usages" USING btree ("model_id","created_at");--> statement-breakpoint
CREATE INDEX "model_usages_status_created_at_idx" ON "model_usages" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "pending_inputs_conversation_status_sequence_idx" ON "pending_inputs" USING btree ("conversation_id","status","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "project_bindings_project_revision_idx" ON "project_bindings" USING btree ("project_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "project_bindings_project_current_idx" ON "project_bindings" USING btree ("project_id") WHERE "project_bindings"."invalidated_at" is null;--> statement-breakpoint
CREATE INDEX "projects_owner_created_idx" ON "projects" USING btree ("owner_user_id","created_at","id");--> statement-breakpoint
CREATE INDEX "projects_deleted_at_idx" ON "projects" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "remote_connections_owner_idx" ON "remote_connections" USING btree ("owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "run_artifacts_run_execution_uidx" ON "run_artifacts" USING btree ("run_id","tool_execution_id");--> statement-breakpoint
CREATE INDEX "run_artifacts_state_idx" ON "run_artifacts" USING btree ("state","updated_at");--> statement-breakpoint
CREATE INDEX "runs_conversation_state_idx" ON "runs" USING btree ("conversation_id","state");--> statement-breakpoint
CREATE INDEX "runs_worker_lease_idx" ON "runs" USING btree ("worker_id","lease_until");--> statement-breakpoint
CREATE INDEX "runner_tokens_owner_hash_idx" ON "runner_tokens" USING btree ("owner_user_id","token_hash");--> statement-breakpoint
CREATE INDEX "runner_tokens_status_idx" ON "runner_tokens" USING btree ("status","status_changed_at");--> statement-breakpoint
CREATE INDEX "runners_owner_runner_idx" ON "runners" USING btree ("owner_user_id","runner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_versions_skill_version_uidx" ON "skill_versions" USING btree ("skill_id","version");--> statement-breakpoint
CREATE INDEX "skill_versions_skill_sha_idx" ON "skill_versions" USING btree ("skill_id","sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "skills_local_identity_uidx" ON "skills" USING btree ("owner_user_id","runner_id","source","workspace_id","relative_cwd","slug") NULLS NOT DISTINCT WHERE source in ('runner-global', 'runner-project') and owner_user_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "skills_builtin_slug_uidx" ON "skills" USING btree ("slug") WHERE source = 'builtin';--> statement-breakpoint
CREATE UNIQUE INDEX "spec_task_attempts_request_unique" ON "spec_task_attempts" USING btree ("spec_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "spec_task_attempts_active_unique" ON "spec_task_attempts" USING btree ("spec_id") WHERE "spec_task_attempts"."released_at" is null;--> statement-breakpoint
CREATE INDEX "spec_task_attempts_history_idx" ON "spec_task_attempts" USING btree ("spec_id","revision","task_key","created_at","id");--> statement-breakpoint
CREATE INDEX "specs_project_updated_idx" ON "specs" USING btree ("project_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "ui_events_occurred_at_idx" ON "ui_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "users_identity_id_idx" ON "users" USING btree ("identity_id");