CREATE TABLE "skill_users" (
	"skill_id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" bigint NOT NULL,
	"project_id" uuid,
	"runner_id" uuid,
	"workspace_id" text,
	"relative_cwd" text
);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM skills
    WHERE source <> 'builtin'
      AND owner_user_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot migrate user-owned skills with a null owner_user_id';
  END IF;
END $$;
--> statement-breakpoint
INSERT INTO "skill_users" ("skill_id", "owner_user_id", "project_id", "runner_id", "workspace_id", "relative_cwd")
SELECT "id", "owner_user_id", "project_id", "runner_id", "workspace_id", "relative_cwd"
FROM "skills"
WHERE "owner_user_id" IS NOT NULL;
--> statement-breakpoint
DROP INDEX "skills_local_identity_uidx";--> statement-breakpoint
DROP INDEX "skills_local_project_identity_uidx";--> statement-breakpoint
ALTER TABLE "skill_users" ADD CONSTRAINT "skill_users_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "skill_users_owner_project_idx" ON "skill_users" USING btree ("owner_user_id","project_id");--> statement-breakpoint
CREATE INDEX "skill_users_owner_runner_idx" ON "skill_users" USING btree ("owner_user_id","runner_id");--> statement-breakpoint
ALTER TABLE "skills" DROP COLUMN "owner_user_id";--> statement-breakpoint
ALTER TABLE "skills" DROP COLUMN "project_id";--> statement-breakpoint
ALTER TABLE "skills" DROP COLUMN "runner_id";--> statement-breakpoint
ALTER TABLE "skills" DROP COLUMN "workspace_id";--> statement-breakpoint
ALTER TABLE "skills" DROP COLUMN "relative_cwd";
