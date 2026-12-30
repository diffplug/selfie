-- Up Migration
-- What the operator says of one project's uploads, each read within a minute: docs/specs/cloud.md -> Limits. The Worker's
-- role can't write any of them, since it may add only the columns `003_invitations.sql` names.
ALTER TABLE projects
  ADD COLUMN uploads_paused boolean NOT NULL DEFAULT false,
  -- Null for every project's own, which `ui/src/worker/limits.ts` says.
  ADD COLUMN renders_per_month bigint CHECK (renders_per_month >= 0),
  ADD COLUMN files_per_month bigint CHECK (files_per_month >= 0),
  ADD COLUMN stored_bytes bigint CHECK (stored_bytes >= 0),
  ADD COLUMN file_bytes bigint CHECK (file_bytes > 0);
