-- Tenant scope for documents. One tenant must never see another household's
-- documents, even on a shared property:
-- 1. a tenant grant always names the household of the document's own unit;
-- 2. a document can't move to another unit (or property) while a tenant (or
--    owners) grant is active, so sharing never follows it by accident;
-- 3. row level security limits logins without a staff role (landlords,
--    tenants, contractors) to documents shared with them, on top of the
--    organization isolation every table already has.
-- Staff can now move a document (moveDocument in modules/documents), so the app
-- role may change a document's property and unit.

-- Refuse to install over a tenant grant that already points at another unit's household.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM documents.document_access_grants g
    JOIN documents.documents d ON d.organization_id = g.organization_id AND d.id = g.document_id
    LEFT JOIN portfolio.occupancies o ON o.organization_id = g.organization_id AND o.id = g.occupancy_id
    WHERE g.audience = 'tenants' AND g.revoked_at IS NULL AND (o.unit_id IS DISTINCT FROM d.unit_id OR d.unit_id IS NULL)
  ) THEN
    RAISE EXCEPTION 'An active tenant grant names a household outside the document''s unit; fix it before this migration';
  END IF;
END
$$;
--> statement-breakpoint
GRANT UPDATE (property_id, unit_id) ON documents.documents TO dwello_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION documents.check_access_grant() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.audience = 'tenants' AND NEW.revoked_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM documents.documents d
    JOIN portfolio.occupancies o ON o.organization_id = d.organization_id AND o.unit_id = d.unit_id
    WHERE d.organization_id = NEW.organization_id AND d.id = NEW.document_id AND o.id = NEW.occupancy_id
  ) THEN
    RAISE EXCEPTION 'A tenant grant must name the household of the document''s unit' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER check_access_grant BEFORE INSERT OR UPDATE ON documents.document_access_grants
  FOR EACH ROW EXECUTE FUNCTION documents.check_access_grant();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION documents.check_document_placement() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.unit_id IS DISTINCT FROM OLD.unit_id AND EXISTS (
    SELECT 1 FROM documents.document_access_grants g
    WHERE g.organization_id = OLD.organization_id AND g.document_id = OLD.id AND g.audience = 'tenants' AND g.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Stop sharing with the tenant before moving the document' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.property_id IS DISTINCT FROM OLD.property_id AND EXISTS (
    SELECT 1 FROM documents.document_access_grants g
    WHERE g.organization_id = OLD.organization_id AND g.document_id = OLD.id AND g.audience = 'owners' AND g.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Stop sharing with the owners before moving the document' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER check_document_placement BEFORE UPDATE OF property_id, unit_id ON documents.documents
  FOR EACH ROW EXECUTE FUNCTION documents.check_document_placement();
--> statement-breakpoint
-- Whether the current user holds a staff role here (any role that is not an
-- ownership, occupancy or contractor relationship). Staff pass the document
-- policy, and the service then checks their property scope. Evaluated once
-- per statement. SECURITY DEFINER so policies can read memberships and roles
-- without recursing through their own row level security.
CREATE OR REPLACE FUNCTION documents.reader_is_staff() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM identity.organization_memberships m
    JOIN identity.role_assignments ra ON ra.membership_id = m.id
    JOIN identity.roles r ON r.id = ra.role_id
    WHERE m.organization_id = app.current_organization_id() AND m.user_id = app.current_user_id()
      AND r.relationship IS NULL
      AND ra.revoked_at IS NULL AND ra.effective_from <= now() AND (ra.effective_until IS NULL OR ra.effective_until > now())
  )
$$;
--> statement-breakpoint
-- Whether a document is shared with the current user. Landlords need an
-- active owners grant on a property they own today; tenants an active tenant
-- grant for a household they belong to today, on the document's own unit.
-- Neither sees archived documents.
CREATE OR REPLACE FUNCTION documents.shared_with_reader(p_document_id uuid, p_property_id uuid, p_unit_id uuid, p_archived boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH me AS (
    SELECT m.id AS membership_id, pu.party_id, (now() AT TIME ZONE o.timezone)::date AS today
    FROM identity.organization_memberships m
    JOIN identity.organizations o ON o.id = m.organization_id
    JOIN identity.party_users pu ON pu.organization_id = m.organization_id AND pu.user_id = m.user_id
    WHERE m.organization_id = app.current_organization_id() AND m.user_id = app.current_user_id()
  ),
  held AS (
    SELECT r.relationship
    FROM me
    JOIN identity.role_assignments ra ON ra.membership_id = me.membership_id
    JOIN identity.roles r ON r.id = ra.role_id
    WHERE ra.revoked_at IS NULL AND ra.effective_from <= now() AND (ra.effective_until IS NULL OR ra.effective_until > now())
  )
  SELECT NOT p_archived AND (
    (
      p_unit_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM held WHERE held.relationship = 'occupancy')
      AND EXISTS (
        SELECT 1
        FROM me
        JOIN documents.document_access_grants g
          ON g.organization_id = app.current_organization_id() AND g.document_id = p_document_id AND g.audience = 'tenants' AND g.revoked_at IS NULL
        JOIN portfolio.occupancies oc
          ON oc.id = g.occupancy_id AND oc.unit_id = p_unit_id AND oc.status = 'active'
          AND oc.starts_on <= me.today AND (oc.ends_on IS NULL OR oc.ends_on > me.today)
        JOIN portfolio.occupancy_members om
          ON om.occupancy_id = oc.id AND om.party_id = me.party_id
          AND (om.starts_on IS NULL OR om.starts_on <= me.today) AND (om.ends_on IS NULL OR om.ends_on > me.today)
      )
    )
    OR (
      p_property_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM held WHERE held.relationship = 'ownership')
      AND EXISTS (
        SELECT 1
        FROM me
        JOIN documents.document_access_grants g
          ON g.organization_id = app.current_organization_id() AND g.document_id = p_document_id AND g.audience = 'owners' AND g.revoked_at IS NULL
        JOIN portfolio.property_ownerships po
          ON po.organization_id = app.current_organization_id() AND po.property_id = p_property_id AND po.owner_party_id = me.party_id
          AND po.starts_on <= me.today AND (po.ends_on IS NULL OR po.ends_on > me.today)
      )
    )
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION documents.reader_is_staff(), documents.shared_with_reader(uuid, uuid, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION documents.reader_is_staff(), documents.shared_with_reader(uuid, uuid, uuid, boolean) TO dwello_app;
--> statement-breakpoint
CREATE POLICY shared_with_reader ON documents.documents AS RESTRICTIVE FOR SELECT TO dwello_app
  USING ((SELECT documents.reader_is_staff()) OR documents.shared_with_reader(id, property_id, unit_id, archived_at IS NOT NULL));
--> statement-breakpoint
-- Versions, links and grants are visible only with their document (whose own policy applies inside these checks).
CREATE POLICY shared_with_reader ON documents.document_versions AS RESTRICTIVE FOR SELECT TO dwello_app
  USING (EXISTS (SELECT 1 FROM documents.documents d WHERE d.organization_id = document_versions.organization_id AND d.id = document_versions.document_id));
--> statement-breakpoint
CREATE POLICY shared_with_reader ON documents.document_links AS RESTRICTIVE FOR SELECT TO dwello_app
  USING (EXISTS (SELECT 1 FROM documents.documents d WHERE d.organization_id = document_links.organization_id AND d.id = document_links.document_id));
--> statement-breakpoint
CREATE POLICY shared_with_reader ON documents.document_access_grants AS RESTRICTIVE FOR SELECT TO dwello_app
  USING (EXISTS (SELECT 1 FROM documents.documents d WHERE d.organization_id = document_access_grants.organization_id AND d.id = document_access_grants.document_id));
