-- Up Migration
-- The repositories hosted that the Worker's code and PRIVATE_PROJECTS don't list: docs/specs/cloud.md -> The registry.
CREATE TABLE projects (
  -- GitHub's, which a rename or a transfer keeps.
  id bigint PRIMARY KEY CHECK (id > 0),
  owner text NOT NULL CHECK (owner <> ''),
  name text NOT NULL CHECK (name <> ''),
  former_names text[] NOT NULL DEFAULT '{}',
  default_branch text NOT NULL CHECK (default_branch <> ''),
  -- Private whatever GitHub says, which is then never asked, since the wait would say that it's here.
  listed_private boolean NOT NULL,
  -- The GitHub account that added it, by its numeric ID.
  added_by bigint NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now()
);
-- GitHub finds a repository whatever its capitals.
CREATE UNIQUE INDEX projects_by_name ON projects (lower(owner), lower(name));
-- The Worker only reads it, but its role is given every new table's DML by default. Where the role is made after this,
-- `scripts/runtime-role.mjs` takes it away.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'selfie_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON projects FROM selfie_app;
  END IF;
END
$$;
