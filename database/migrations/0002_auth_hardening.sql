-- Sign-in support and function hardening.
--
-- * Pin search_path on every Dwello function that did not already set one
--   (Supabase security advisor 0011). The SECURITY DEFINER functions in
--   0001 already pin it; these run with the caller's rights, but a fixed
--   search_path means an object planted in another schema can never be
--   picked up by name.
-- * identity.record_sign_in(): stamps last_sign_in_at for an active user
--   after the identity provider has verified the credentials. It runs before
--   any user context exists, so like resolve_auth_subject it is SECURITY
--   DEFINER, touches one row matched by provider and subject, and returns
--   nothing to the caller.

ALTER FUNCTION app.current_user_id() SET search_path = pg_catalog, pg_temp;
--> statement-breakpoint
ALTER FUNCTION app.current_organization_id() SET search_path = pg_catalog, pg_temp;
--> statement-breakpoint
ALTER FUNCTION app.current_organization_accessible() SET search_path = pg_catalog, pg_temp;
--> statement-breakpoint
ALTER FUNCTION app.touch_row() SET search_path = pg_catalog, pg_temp;
--> statement-breakpoint
ALTER FUNCTION portfolio.check_unit_hierarchy() SET search_path = pg_catalog, pg_temp;
--> statement-breakpoint
ALTER FUNCTION audit.reject_mutation() SET search_path = pg_catalog, pg_temp;
--> statement-breakpoint
ALTER FUNCTION reference.next_reference(uuid, text) SET search_path = pg_catalog, pg_temp;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION identity.record_sign_in(p_provider text, p_subject text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE identity.users
  SET last_sign_in_at = now()
  WHERE auth_provider = p_provider AND auth_subject = p_subject AND status = 'active'
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION identity.record_sign_in(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity.record_sign_in(text, text) TO dwello_app;
