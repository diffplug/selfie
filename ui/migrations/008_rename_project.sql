-- Up Migration

-- Following a repository that's renamed or transferred: docs/specs/cloud.md -> Following a rename.

-- When each took the name it has, since the last to take one is who GitHub gave it to, whichever was added last.
ALTER TABLE projects ADD COLUMN named_at timestamptz NOT NULL DEFAULT now();
UPDATE projects SET named_at = added_at;

-- The only change the Worker's role can make to a project's row: what its repository is called, keeping what it was called
-- before as `owner/name`. A former name with no owner was under the owner it had until now.
CREATE FUNCTION rename_project(project_id bigint, new_owner text, new_name text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE public.projects SET
    owner = new_owner,
    name = new_name,
    named_at = now(),
    former_names = ARRAY(
      SELECT min(address) FROM (
        SELECT CASE WHEN strpos(former, '/') > 0 THEN former ELSE owner || '/' || former END AS address
        FROM unnest(former_names || name) AS former
      ) AS addresses
      WHERE lower(address) <> lower(new_owner || '/' || new_name)
      GROUP BY lower(address) ORDER BY lower(address)
    )
  WHERE id = project_id
$$;
REVOKE EXECUTE ON FUNCTION rename_project(bigint, text, text) FROM PUBLIC;

-- Where the role is made after this, `scripts/runtime-role.mjs` does the same.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'selfie_app') THEN
    GRANT EXECUTE ON FUNCTION rename_project(bigint, text, text) TO selfie_app;
  END IF;
END
$$;
