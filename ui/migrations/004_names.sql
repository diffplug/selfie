-- Up Migration
-- GitHub gives a name to another repository once the one that had it is renamed or deleted, and a row keeps the name it
-- was added under, so two may have the same one, and the newest answers to it: docs/specs/cloud.md -> The registry.
DROP INDEX projects_by_name;
