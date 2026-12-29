-- Up Migration
-- The projects someone has asked to delete, each hidden from then on, and erased 5 days after: docs/specs/cloud.md ->
-- Deleting a project. Deleting a row here in that time brings its project back.
CREATE TABLE deletions (
  project bigint PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  -- The GitHub account that asked, by its numeric ID.
  asked_by bigint NOT NULL,
  asked_at timestamptz NOT NULL DEFAULT now()
);
-- What takes a project out of the registry, and only 5 days after it was asked for, whoever calls it. The Worker's role
-- can delete no row itself, and can't say when anything was asked for.
CREATE FUNCTION forget_project(project_id bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM public.projects USING public.deletions
  WHERE projects.id = project_id AND deletions.project = project_id AND deletions.asked_at <= now() - interval '5 days'
$$;
REVOKE EXECUTE ON FUNCTION forget_project(bigint) FROM PUBLIC;
-- Where the role is made after this, `scripts/runtime-role.mjs` does the same.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'selfie_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON deletions FROM selfie_app;
    GRANT INSERT (project, asked_by) ON deletions TO selfie_app;
    GRANT EXECUTE ON FUNCTION forget_project(bigint) TO selfie_app;
  END IF;
END
$$;
