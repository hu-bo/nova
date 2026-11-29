WITH candidate_projects AS (
  SELECT skill.id, MIN(binding.project_id::text)::uuid AS project_id
  FROM skills AS skill
  INNER JOIN project_bindings AS binding
    ON binding.runner_id = skill.runner_id
    AND binding.workspace_id = skill.workspace_id
    AND binding.canonical_cwd = skill.relative_cwd
    AND binding.invalidated_at IS NULL
  INNER JOIN projects AS project
    ON project.id = binding.project_id
    AND project.owner_user_id = skill.owner_user_id
    AND project.deleted_at IS NULL
  WHERE skill.source = 'runner-project'
    AND skill.project_id IS NULL
  GROUP BY skill.id
  HAVING COUNT(DISTINCT binding.project_id) = 1
), safe_projects AS (
  SELECT candidate.id, candidate.project_id
  FROM candidate_projects AS candidate
  INNER JOIN skills AS skill ON skill.id = candidate.id
  WHERE NOT EXISTS (
    SELECT 1
    FROM skills AS existing
    WHERE existing.id <> skill.id
      AND existing.owner_user_id = skill.owner_user_id
      AND existing.source = 'runner-project'
      AND existing.project_id = candidate.project_id
      AND existing.slug = skill.slug
  )
    AND NOT EXISTS (
      SELECT 1
      FROM candidate_projects AS other_candidate
      INNER JOIN skills AS other_skill ON other_skill.id = other_candidate.id
      WHERE other_candidate.id <> skill.id
        AND other_candidate.project_id = candidate.project_id
        AND other_skill.owner_user_id = skill.owner_user_id
        AND other_skill.source = 'runner-project'
        AND other_skill.slug = skill.slug
    )
)
UPDATE skills AS skill
SET project_id = safe.project_id
FROM safe_projects AS safe
WHERE skill.id = safe.id;

--> statement-breakpoint
WITH latest_local_versions AS (
  SELECT DISTINCT ON (version.skill_id) version.skill_id, version.id
  FROM skill_versions AS version
  INNER JOIN skills AS skill ON skill.id = version.skill_id
  WHERE skill.source IN ('runner-global', 'runner-project')
  ORDER BY version.skill_id, version.created_at DESC, version.id DESC
)
UPDATE skills AS skill
SET current_published_version_id = latest.id
FROM latest_local_versions AS latest
WHERE skill.id = latest.skill_id
  AND skill.current_published_version_id IS NULL;

--> statement-breakpoint
CREATE UNIQUE INDEX "skills_local_project_identity_uidx" ON "skills" USING btree ("owner_user_id","project_id","slug") WHERE source = 'runner-project' and project_id is not null and owner_user_id is not null;
