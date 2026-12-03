CREATE TABLE "tool_approvals" (
	"owner_user_id" bigint NOT NULL,
	"workspace" text NOT NULL,
	"names" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tool_approvals_pkey" PRIMARY KEY("owner_user_id","workspace")
);
