-- Up Migration
-- Deletes all that's kept of a GitHub account, by its numeric ID: sign-in's user, whose accounts and sessions go with it,
-- and its invitation, which the Worker's role can't delete itself: docs/specs/access.md -> Deleting an account.
CREATE FUNCTION forget_account(github_id bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM public."user" USING public."account"
  WHERE "account"."userId" = "user"."id" AND "account"."providerId" = 'github' AND "account"."accountId" = github_id::text;
  DELETE FROM public.invitations WHERE account_id = github_id;
$$;
REVOKE EXECUTE ON FUNCTION forget_account(bigint) FROM PUBLIC;
-- Where the role is made after this, `scripts/runtime-role.mjs` does the same.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'selfie_app') THEN
    GRANT EXECUTE ON FUNCTION forget_account(bigint) TO selfie_app;
  END IF;
END
$$;
