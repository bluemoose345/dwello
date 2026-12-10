-- Contractor portal (Phase 6). A contractor login is linked to one contractor
-- contact; it reaches only that contact's company's jobs. Links are written
-- only by identity.redeem_invitation, so the application can read them but
-- never write them.
GRANT SELECT ON contractors.contact_users TO dwello_app;
--> statement-breakpoint
ALTER TABLE contractors.contact_users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contractors.contact_users FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON contractors.contact_users FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
--> statement-breakpoint

-- Declared here because contractors' schema module imports identity's.
ALTER TABLE identity.invitations ADD CONSTRAINT invitations_contractor_contact_fk
  FOREIGN KEY (organization_id, contractor_contact_id) REFERENCES contractors.contacts (organization_id, id);
--> statement-breakpoint

-- Redeeming a contractor invitation links the login to the contact (same
-- rules as owner and occupant records: one login per contact, one contact
-- per login in an organization, a retired contact cannot be linked).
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
  v_contact_active boolean;
  v_linked_contact uuid;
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

  -- Contractor contact: it must still be a current contact of the company.
  IF v_invitation.contractor_contact_id IS NOT NULL THEN
    SELECT c.name, c.active INTO v_party_name, v_contact_active
    FROM contractors.contacts c
    WHERE c.organization_id = v_invitation.organization_id AND c.id = v_invitation.contractor_contact_id;
    IF NOT coalesce(v_contact_active, false) THEN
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

  -- Contractor contact: one login per contact, one contact per login per organization.
  IF v_invitation.contractor_contact_id IS NOT NULL THEN
    v_linked_user := NULL;
    SELECT cu.user_id INTO v_linked_user
    FROM contractors.contact_users cu
    WHERE cu.contact_id = v_invitation.contractor_contact_id
    FOR UPDATE;
    IF v_linked_user IS NOT NULL AND v_linked_user <> v_user_id THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'party_already_linked';
    END IF;
    SELECT cu.contact_id INTO v_linked_contact
    FROM contractors.contact_users cu
    WHERE cu.organization_id = v_invitation.organization_id AND cu.user_id = v_user_id;
    IF v_linked_contact IS NOT NULL AND v_linked_contact <> v_invitation.contractor_contact_id THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'linked_to_other_party';
    END IF;
    IF v_linked_user IS NULL THEN
      INSERT INTO contractors.contact_users (contact_id, organization_id, user_id, linked_by)
      VALUES (v_invitation.contractor_contact_id, v_invitation.organization_id, v_user_id, v_invitation.invited_by);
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
      'contractorContactId', v_invitation.contractor_contact_id,
      'membershipId', v_membership_id,
      'roleAssignmentId', v_assignment_id,
      'invitedBy', v_invitation.invited_by,
      'newAccount', v_created_user
    )
  );

  RETURN QUERY SELECT v_user_id, v_organization.slug, v_role.portal, v_created_user;
END
$$;
