-- Changing a person's email address and name.
--
-- identity.email_changes: members of the workspace where a change was asked
-- for may see it and cancel it (organization isolation). The link's token is
-- never stored, only its SHA-256 hash. The person opening the link may not be
-- signed in, so the two steps on their side are SECURITY DEFINER functions
-- that check everything themselves:
--
-- * identity.lookup_email_change(token_hash): the new address and whether the
--   link still works. Read only.
-- * identity.confirm_email_change(token_hash): with the change and the user
--   locked, switches identity.users.email, marks the change confirmed, cancels
--   any other open change for that person and writes the audit entry. The
--   application then changes the sign-in address with the identity provider
--   in the same transaction, so a refusal there rolls this back.
--
-- identity.user_profiles is self-only for writes. Managers change a member's
-- name through identity.set_member_display_name, which only reaches people who
-- belong to the current workspace and to no other one (a name and an email are
-- shared by every workspace a person belongs to). The application checks the
-- manager's permission and scope before calling it.
--
-- Errors are raised with SQLSTATE P0001 and a short code as the message.

ALTER TABLE identity.email_changes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE identity.email_changes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON identity.email_changes FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
--> statement-breakpoint
GRANT SELECT, INSERT ON identity.email_changes TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (cancelled_at) ON identity.email_changes TO dwello_app;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION identity.lookup_email_change(p_token_hash text)
RETURNS TABLE (new_email text, state text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT
    c.new_email,
    CASE
      WHEN c.confirmed_at IS NOT NULL THEN 'confirmed'
      WHEN c.cancelled_at IS NOT NULL THEN 'cancelled'
      WHEN c.expires_at <= now() THEN 'expired'
      ELSE 'open'
    END
  FROM identity.email_changes c
  WHERE p_token_hash ~ '^[0-9a-f]{64}$' AND c.token_hash = p_token_hash
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION identity.confirm_email_change(p_token_hash text)
RETURNS TABLE (user_id uuid, auth_provider text, auth_subject text, new_email text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_change identity.email_changes%ROWTYPE;
  v_user identity.users%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'email_change_not_found';
  END IF;

  -- Lock the change so its link works once.
  SELECT * INTO v_change FROM identity.email_changes c WHERE c.token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'email_change_not_found';
  END IF;
  IF v_change.confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'email_change_used';
  END IF;
  IF v_change.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'email_change_cancelled';
  END IF;
  IF v_change.expires_at <= now() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'email_change_expired';
  END IF;

  SELECT * INTO v_user FROM identity.users u WHERE u.id = v_change.user_id FOR UPDATE;
  IF NOT FOUND OR v_user.status <> 'active' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'account_unavailable';
  END IF;
  -- The person must still belong to the workspace where the change was asked for.
  IF NOT EXISTS (
    SELECT 1 FROM identity.organization_memberships m
    WHERE m.organization_id = v_change.organization_id AND m.user_id = v_user.id AND m.status <> 'ended'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'account_unavailable';
  END IF;

  -- A manager's change: the manager must still be an active member there, and
  -- the person must still belong to no other workspace.
  IF v_change.requested_by <> v_change.user_id THEN
    IF NOT EXISTS (
      SELECT 1 FROM identity.organization_memberships m
      JOIN identity.users r ON r.id = m.user_id
      WHERE m.organization_id = v_change.organization_id AND m.user_id = v_change.requested_by
        AND m.status = 'active' AND r.status = 'active'
    ) OR EXISTS (
      SELECT 1 FROM identity.organization_memberships m
      WHERE m.user_id = v_user.id AND m.organization_id <> v_change.organization_id AND m.status <> 'ended'
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_allowed';
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM identity.users u WHERE u.email = v_change.new_email AND u.id <> v_user.id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'email_in_use';
  END IF;

  UPDATE identity.users u SET email = v_change.new_email, email_verified_at = now() WHERE u.id = v_user.id;

  UPDATE identity.email_changes c SET confirmed_at = now() WHERE c.id = v_change.id;
  UPDATE identity.email_changes c SET cancelled_at = now()
  WHERE c.user_id = v_user.id AND c.id <> v_change.id AND c.confirmed_at IS NULL AND c.cancelled_at IS NULL;

  -- The addresses themselves stay out of the audit log; the change row keeps the new one.
  INSERT INTO audit.audit_logs (organization_id, actor_user_id, action, resource_type, resource_id, outcome, details)
  VALUES (
    v_change.organization_id,
    v_user.id,
    'user.email_changed',
    'user',
    v_user.id,
    'success',
    jsonb_build_object('emailChangeId', v_change.id, 'requestedBy', v_change.requested_by)
  );

  RETURN QUERY SELECT v_user.id, v_user.auth_provider, v_user.auth_subject, v_change.new_email;
END
$$;
--> statement-breakpoint

-- True when a member of the current workspace also belongs to another one.
CREATE OR REPLACE FUNCTION identity.member_in_other_workspaces(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_organization uuid := app.current_organization_id();
BEGIN
  IF v_organization IS NULL OR NOT app.current_organization_accessible() OR NOT EXISTS (
    SELECT 1 FROM identity.organization_memberships m WHERE m.organization_id = v_organization AND m.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_allowed';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM identity.organization_memberships m
    WHERE m.user_id = p_user_id AND m.organization_id <> v_organization AND m.status <> 'ended'
  );
END
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION identity.set_member_display_name(p_user_id uuid, p_display_name text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_organization uuid := app.current_organization_id();
  v_name text := btrim(coalesce(p_display_name, ''));
BEGIN
  IF v_organization IS NULL OR NOT app.current_organization_accessible() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_allowed';
  END IF;
  IF v_name = '' OR char_length(v_name) > 100 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_name';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM identity.organization_memberships m
    WHERE m.organization_id = v_organization AND m.user_id = p_user_id AND m.status <> 'ended'
  ) OR EXISTS (
    SELECT 1 FROM identity.organization_memberships m
    WHERE m.user_id = p_user_id AND m.organization_id <> v_organization AND m.status <> 'ended'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_allowed';
  END IF;

  INSERT INTO identity.user_profiles AS p (user_id, display_name) VALUES (p_user_id, v_name)
  ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name
  WHERE p.display_name IS DISTINCT FROM EXCLUDED.display_name;
  RETURN FOUND;
END
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION identity.lookup_email_change(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION identity.confirm_email_change(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION identity.member_in_other_workspaces(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION identity.set_member_display_name(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity.lookup_email_change(text) TO dwello_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity.confirm_email_change(text) TO dwello_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity.member_in_other_workspaces(uuid) TO dwello_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity.set_member_display_name(uuid, text) TO dwello_app;
