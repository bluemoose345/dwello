-- Invitation links (spec 3: invite-only registration, expiring single-use
-- invitations, revocation and resend).
--
-- An administrator creates an invitation in their own organization through
-- the normal row-level-secured tables. The link they copy carries a random
-- token; only its SHA-256 hash is stored. The person opening the link has no
-- membership yet, so the two steps that happen on their side run as SECURITY
-- DEFINER functions that check everything themselves:
--
-- * identity.lookup_invitation(token_hash): what the invitation is for and
--   whether it can still be used. Read only.
-- * identity.redeem_invitation(...): in one transaction, with the invitation
--   row locked, links or creates the Dwello user for the identity the server
--   has already verified, activates the membership, grants the invited role
--   at the invited scope, links the party (owner or occupant record), marks
--   the invitation used and writes the audit entry.
--
-- The application re-checks the inviter's authority with the normal policy
-- code before redeeming. As a second line, redemption refuses when the
-- inviter no longer holds an active membership. Errors are raised with
-- SQLSTATE P0001 and a short code as the message, which the application maps
-- to wording for the person.

CREATE OR REPLACE FUNCTION identity.lookup_invitation(p_token_hash text)
RETURNS TABLE (
  invitation_id uuid,
  organization_id uuid,
  organization_name text,
  organization_slug text,
  organization_timezone text,
  email text,
  display_name text,
  role_key text,
  role_name text,
  role_portal text,
  scope_type text,
  property_id uuid,
  property_group_id uuid,
  property_name text,
  party_id uuid,
  party_name text,
  invited_by uuid,
  inviter_name text,
  expires_at timestamptz,
  state text,
  account_exists boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT
    i.id,
    i.organization_id,
    o.name,
    o.slug,
    o.timezone,
    i.email,
    i.display_name,
    r.key,
    r.name,
    r.portal,
    i.scope_type,
    i.property_id,
    i.property_group_id,
    p.name,
    i.party_id,
    pa.display_name,
    i.invited_by,
    ip.display_name,
    i.expires_at,
    CASE
      WHEN i.revoked_at IS NOT NULL THEN 'revoked'
      WHEN i.redeemed_at IS NOT NULL THEN 'redeemed'
      WHEN i.expires_at <= now() THEN 'expired'
      WHEN o.status <> 'active' THEN 'unavailable'
      ELSE 'open'
    END,
    EXISTS (
      SELECT 1 FROM identity.users u
      WHERE u.email = i.email AND u.auth_subject IS NOT NULL
    )
  FROM identity.invitations i
  JOIN identity.organizations o ON o.id = i.organization_id
  JOIN identity.roles r ON r.id = i.role_id
  LEFT JOIN portfolio.properties p ON p.organization_id = i.organization_id AND p.id = i.property_id
  LEFT JOIN identity.parties pa ON pa.organization_id = i.organization_id AND pa.id = i.party_id
  LEFT JOIN identity.user_profiles ip ON ip.user_id = i.invited_by
  WHERE p_token_hash ~ '^[0-9a-f]{64}$'
    AND i.token_hash = p_token_hash
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION identity.redeem_invitation(
  p_token_hash text,
  p_provider text,
  p_subject text,
  p_email text,
  p_display_name text
)
RETURNS TABLE (user_id uuid, organization_slug text, role_portal text, created_user boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_invitation identity.invitations%ROWTYPE;
  v_organization identity.organizations%ROWTYPE;
  v_role identity.roles%ROWTYPE;
  v_user identity.users%ROWTYPE;
  v_membership identity.organization_memberships%ROWTYPE;
  v_user_id uuid;
  v_membership_id uuid;
  v_assignment_id uuid;
  v_party_name text;
  v_party_archived timestamptz;
  v_linked_user uuid;
  v_linked_party uuid;
  v_created_user boolean := false;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name text := nullif(btrim(coalesce(p_display_name, '')), '');
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invitation_not_found';
  END IF;
  IF coalesce(p_provider, '') = '' OR coalesce(p_subject, '') = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'identity_required';
  END IF;
  IF v_name IS NOT NULL AND char_length(v_name) > 200 THEN
    v_name := left(v_name, 200);
  END IF;

  -- Lock the invitation so it can only be redeemed once.
  SELECT * INTO v_invitation
  FROM identity.invitations i
  WHERE i.token_hash = p_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invitation_not_found';
  END IF;
  IF v_invitation.revoked_at IS NOT NULL
     OR v_invitation.redeemed_at IS NOT NULL
     OR v_invitation.expires_at <= now() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invitation_closed';
  END IF;
  IF v_email <> v_invitation.email THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'email_mismatch';
  END IF;

  SELECT * INTO v_organization FROM identity.organizations o WHERE o.id = v_invitation.organization_id;
  IF v_organization.status <> 'active' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invitation_closed';
  END IF;

  IF v_invitation.invited_by IS NULL OR NOT EXISTS (
    SELECT 1
    FROM identity.organization_memberships m
    JOIN identity.users u ON u.id = m.user_id
    WHERE m.organization_id = v_invitation.organization_id
      AND m.user_id = v_invitation.invited_by
      AND m.status = 'active'
      AND m.effective_from <= now()
      AND (m.effective_until IS NULL OR m.effective_until > now())
      AND u.status = 'active'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'inviter_inactive';
  END IF;

  SELECT * INTO v_role FROM identity.roles r WHERE r.id = v_invitation.role_id;

  IF v_invitation.party_id IS NOT NULL THEN
    SELECT pa.display_name, pa.archived_at INTO v_party_name, v_party_archived
    FROM identity.parties pa
    WHERE pa.organization_id = v_invitation.organization_id AND pa.id = v_invitation.party_id;
    IF v_party_archived IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'party_unavailable';
    END IF;
  END IF;

  -- One global identity per email address.
  SELECT * INTO v_user FROM identity.users u WHERE u.email = v_invitation.email FOR UPDATE;
  IF FOUND THEN
    IF v_user.id = v_invitation.invited_by THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'self_invitation';
    END IF;
    IF v_user.auth_subject IS NOT NULL
       AND (v_user.auth_provider <> p_provider OR v_user.auth_subject <> p_subject) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'account_mismatch';
    END IF;
    IF v_user.status NOT IN ('invited', 'pending_verification', 'active') THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'account_unavailable';
    END IF;
    IF EXISTS (
      SELECT 1 FROM identity.users u
      WHERE u.auth_provider = p_provider AND u.auth_subject = p_subject AND u.id <> v_user.id
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'account_mismatch';
    END IF;
    v_user_id := v_user.id;
    UPDATE identity.users u
    SET auth_provider = p_provider,
        auth_subject = p_subject,
        status = 'active',
        email_verified_at = coalesce(u.email_verified_at, now())
    WHERE u.id = v_user_id;
  ELSE
    IF EXISTS (SELECT 1 FROM identity.users u WHERE u.auth_provider = p_provider AND u.auth_subject = p_subject) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'account_mismatch';
    END IF;
    -- The administrator chose this address and sent the link to it; Dwello
    -- sends no email of its own, so the invitation is the verification.
    INSERT INTO identity.users (email, email_verified_at, status, auth_provider, auth_subject)
    VALUES (v_invitation.email, now(), 'active', p_provider, p_subject)
    RETURNING id INTO v_user_id;
    v_created_user := true;
  END IF;

  INSERT INTO identity.user_profiles (user_id, display_name)
  VALUES (
    v_user_id,
    coalesce(v_name, v_invitation.display_name, v_party_name, split_part(v_invitation.email, '@', 1))
  )
  ON CONFLICT ON CONSTRAINT user_profiles_pkey DO NOTHING;

  -- Membership: create, or reopen one that ended. A suspension stands.
  SELECT * INTO v_membership
  FROM identity.organization_memberships m
  WHERE m.organization_id = v_invitation.organization_id AND m.user_id = v_user_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_membership.status = 'suspended' THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'membership_suspended';
    END IF;
    v_membership_id := v_membership.id;
    IF v_membership.status <> 'active'
       OR (v_membership.effective_until IS NOT NULL AND v_membership.effective_until <= now()) THEN
      UPDATE identity.organization_memberships m
      SET status = 'active',
          effective_until = NULL,
          updated_by = v_invitation.invited_by
      WHERE m.id = v_membership_id;
    END IF;
  ELSE
    INSERT INTO identity.organization_memberships (organization_id, user_id, status, created_by, updated_by)
    VALUES (v_invitation.organization_id, v_user_id, 'active', v_invitation.invited_by, v_invitation.invited_by)
    RETURNING id INTO v_membership_id;
  END IF;

  -- The invited role at the invited scope, unless an identical grant is already active.
  SELECT ra.id INTO v_assignment_id
  FROM identity.role_assignments ra
  WHERE ra.membership_id = v_membership_id
    AND ra.role_id = v_invitation.role_id
    AND ra.scope_type = v_invitation.scope_type
    AND ra.property_id IS NOT DISTINCT FROM v_invitation.property_id
    AND ra.property_group_id IS NOT DISTINCT FROM v_invitation.property_group_id
    AND ra.revoked_at IS NULL
    AND (ra.effective_until IS NULL OR ra.effective_until > now())
  LIMIT 1;
  IF v_assignment_id IS NULL THEN
    INSERT INTO identity.role_assignments (
      organization_id, membership_id, role_id, scope_type, property_id, property_group_id,
      reason, granted_by, created_by, updated_by
    )
    VALUES (
      v_invitation.organization_id, v_membership_id, v_invitation.role_id, v_invitation.scope_type,
      v_invitation.property_id, v_invitation.property_group_id,
      'Accepted invitation', v_invitation.invited_by, v_invitation.invited_by, v_invitation.invited_by
    )
    RETURNING id INTO v_assignment_id;
  END IF;

  -- Owner or occupant record: one login per party, one party per login per organization.
  IF v_invitation.party_id IS NOT NULL THEN
    SELECT pu.user_id INTO v_linked_user
    FROM identity.party_users pu
    WHERE pu.party_id = v_invitation.party_id
    FOR UPDATE;
    IF v_linked_user IS NOT NULL AND v_linked_user <> v_user_id THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'party_already_linked';
    END IF;
    SELECT pu.party_id INTO v_linked_party
    FROM identity.party_users pu
    WHERE pu.organization_id = v_invitation.organization_id AND pu.user_id = v_user_id;
    IF v_linked_party IS NOT NULL AND v_linked_party <> v_invitation.party_id THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'linked_to_other_party';
    END IF;
    IF v_linked_user IS NULL THEN
      INSERT INTO identity.party_users (party_id, organization_id, user_id, linked_by)
      VALUES (v_invitation.party_id, v_invitation.organization_id, v_user_id, v_invitation.invited_by);
    END IF;
  END IF;

  UPDATE identity.invitations i
  SET redeemed_at = now(), redeemed_by = v_user_id, updated_by = v_user_id
  WHERE i.id = v_invitation.id;

  INSERT INTO audit.audit_logs (organization_id, actor_user_id, action, resource_type, resource_id, outcome, details)
  VALUES (
    v_invitation.organization_id,
    v_user_id,
    'invitation.redeemed',
    'invitation',
    v_invitation.id,
    'success',
    jsonb_build_object(
      'roleKey', v_role.key,
      'scopeType', v_invitation.scope_type,
      'propertyId', v_invitation.property_id,
      'propertyGroupId', v_invitation.property_group_id,
      'partyId', v_invitation.party_id,
      'membershipId', v_membership_id,
      'roleAssignmentId', v_assignment_id,
      'invitedBy', v_invitation.invited_by,
      'newAccount', v_created_user
    )
  );

  RETURN QUERY SELECT v_user_id, v_organization.slug, v_role.portal, v_created_user;
END
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION identity.lookup_invitation(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION identity.redeem_invitation(text, text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity.lookup_invitation(text) TO dwello_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity.redeem_invitation(text, text, text, text, text) TO dwello_app;
