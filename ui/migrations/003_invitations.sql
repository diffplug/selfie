-- Up Migration
-- Who may add a repository while Selfie is by invitation, and who has asked to: docs/specs/cloud.md -> Adding a project.
CREATE TABLE invitations (
  -- The GitHub account, by its numeric ID.
  account_id bigint PRIMARY KEY CHECK (account_id > 0),
  asked_at timestamptz NOT NULL DEFAULT now(),
  -- Null until the operator invites them.
  invited_at timestamptz
);
-- The operator.
INSERT INTO invitations (account_id, invited_at) VALUES (2924992, now());
-- The Worker may record that someone asked, and never that they're invited, and may add a project, and never change or
-- delete one. Where the role is made after this, `scripts/runtime-role.mjs` does the same.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'selfie_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON invitations FROM selfie_app;
    GRANT INSERT (account_id) ON invitations TO selfie_app;
    GRANT INSERT (id, owner, name, default_branch, listed_private, added_by) ON projects TO selfie_app;
  END IF;
END
$$;
