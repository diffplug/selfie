-- Up Migration
-- How each night's copies went, which `/api/health/copies` answers from: docs/specs/cloud.md -> Nightly copies.
CREATE TABLE nightly_copies (
  day date PRIMARY KEY,
  finished_at timestamptz NOT NULL DEFAULT now(),
  projects integer NOT NULL CHECK (projects >= 0),
  failed integer NOT NULL CHECK (failed >= 0)
);
