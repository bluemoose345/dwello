-- Dwello security foundation (spec 3, 12.3, 12.4, 13.1)
--
-- * Runtime roles: dwello_app (web requests) and dwello_worker (outbox leasing).
--   Both are NOLOGIN and NOBYPASSRLS. The application switches into them with
--   SET LOCAL ROLE inside every transaction, so row level security applies even
--   if the connection itself uses owner credentials.
-- * Transaction-local context: app.user_id and app.organization_id, set with
--   set_config(..., true) by server/db/scope.ts after the server has verified
--   the session. Context never outlives the transaction, so pooled connections
--   cannot leak it.
-- * Row level security is ENABLED and FORCED on every organization-owned table.
--   A row is visible only inside the current organization, and only while the
--   current user holds an active membership there.
-- * Default deny: no default privileges. Every new table must be granted
--   explicitly in its own migration.
-- * Exclusion constraints for effective-dated intervals, append-only audit log,
--   row_version/updated_at maintenance and atomic reference numbers.
--
-- The role that runs migrations owns the tables and must have BYPASSRLS
-- (Supabase's "postgres" role does). Never use it for request handling without
-- the SET LOCAL ROLE that server/db/scope.ts performs.

CREATE SCHEMA IF NOT EXISTS extensions;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Runtime roles
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dwello_app') THEN
    CREATE ROLE dwello_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dwello_worker') THEN
    CREATE ROLE dwello_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
-- Allow the migration login to SET ROLE into the runtime roles (used by local
-- development and by the worker). It does not inherit their privileges.
GRANT dwello_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint
GRANT dwello_worker TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Request context helpers
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS app;
--> statement-breakpoint
REVOKE ALL ON SCHEMA app, identity, portfolio, audit, automation, reference FROM PUBLIC;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.current_organization_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT nullif(current_setting('app.organization_id', true), '')::uuid $$;
--> statement-breakpoint

-- True when the current user is an active user with an active, in-period
-- membership of an active organization. SECURITY DEFINER so policies can read
-- memberships without recursing through their own row level security.
CREATE OR REPLACE FUNCTION app.is_active_member(target_organization_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM identity.organization_memberships m
    JOIN identity.users u ON u.id = m.user_id
    JOIN identity.organizations o ON o.id = m.organization_id
    WHERE m.organization_id = target_organization_id
      AND m.user_id = app.current_user_id()
      AND m.status = 'active'
      AND m.effective_from <= now()
      AND (m.effective_until IS NULL OR m.effective_until > now())
      AND u.status = 'active'
      AND o.status = 'active'
  )
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.current_organization_accessible() RETURNS boolean
LANGUAGE sql STABLE
AS $$ SELECT app.current_organization_id() IS NOT NULL AND app.is_active_member(app.current_organization_id()) $$;
--> statement-breakpoint

-- Sign-in resolution happens before any user context exists, so it is the one
-- lookup that runs without RLS. It returns only the matching user's id/status.
CREATE OR REPLACE FUNCTION identity.resolve_auth_subject(p_provider text, p_subject text)
RETURNS TABLE (user_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, u.status
  FROM identity.users u
  WHERE u.auth_provider = p_provider AND u.auth_subject = p_subject
$$;
--> statement-breakpoint

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION identity.resolve_auth_subject(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app, identity, portfolio, audit, automation, reference TO dwello_app;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app, automation TO dwello_worker;
--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO dwello_app, dwello_worker;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity.resolve_auth_subject(text, text) TO dwello_app;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Table privileges (no DELETE: history is archived, not deleted)
-- ---------------------------------------------------------------------------
GRANT SELECT ON identity.permissions, identity.roles, identity.role_permissions, portfolio.property_types TO dwello_app;
--> statement-breakpoint
GRANT SELECT ON identity.organizations, identity.users TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (name, legal_name, timezone, currency, updated_by) ON identity.organizations TO dwello_app;
--> statement-breakpoint
GRANT SELECT ON identity.user_profiles TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (display_name, given_name, family_name, phone, timezone, locale) ON identity.user_profiles TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON
  identity.organization_memberships,
  identity.role_assignments,
  identity.invitations,
  identity.parties,
  identity.party_users,
  portfolio.properties,
  portfolio.buildings,
  portfolio.floors,
  portfolio.units,
  portfolio.property_groups,
  portfolio.property_group_members,
  portfolio.property_ownerships,
  portfolio.occupancies,
  portfolio.occupancy_members,
  reference.reference_number_sequences
TO dwello_app;
--> statement-breakpoint
-- Removing a property from a group is a real removal, not history.
GRANT DELETE ON portfolio.property_group_members TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON audit.audit_logs, automation.outbox_events TO dwello_app;
--> statement-breakpoint
GRANT SELECT, UPDATE ON automation.outbox_events TO dwello_worker;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'identity.organization_memberships',
    'identity.role_assignments',
    'identity.invitations',
    'identity.parties',
    'identity.party_users',
    'portfolio.properties',
    'portfolio.buildings',
    'portfolio.floors',
    'portfolio.units',
    'portfolio.property_groups',
    'portfolio.property_group_members',
    'portfolio.property_ownerships',
    'portfolio.occupancies',
    'portfolio.occupancy_members',
    'audit.audit_logs',
    'automation.outbox_events',
    'reference.reference_number_sequences'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format(
      'CREATE POLICY organization_isolation ON %s FOR ALL TO dwello_app '
      'USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible())) '
      'WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))',
      target
    );
  END LOOP;
END
$$;
--> statement-breakpoint

-- A person can list their own memberships across organizations (workspace switcher).
CREATE POLICY own_memberships ON identity.organization_memberships FOR SELECT TO dwello_app
  USING (user_id = (SELECT app.current_user_id()));
--> statement-breakpoint

ALTER TABLE identity.organizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE identity.organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY member_organizations ON identity.organizations FOR SELECT TO dwello_app
  USING (app.is_active_member(id));
--> statement-breakpoint
CREATE POLICY current_organization_update ON identity.organizations FOR UPDATE TO dwello_app
  USING (id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
--> statement-breakpoint

ALTER TABLE identity.users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE identity.users FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY self ON identity.users FOR SELECT TO dwello_app
  USING (id = (SELECT app.current_user_id()));
--> statement-breakpoint
CREATE POLICY current_organization_members ON identity.users FOR SELECT TO dwello_app
  USING (
    (SELECT app.current_organization_accessible())
    AND EXISTS (
      SELECT 1 FROM identity.organization_memberships m
      WHERE m.user_id = users.id AND m.organization_id = (SELECT app.current_organization_id())
    )
  );
--> statement-breakpoint

ALTER TABLE identity.user_profiles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE identity.user_profiles FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY self ON identity.user_profiles FOR ALL TO dwello_app
  USING (user_id = (SELECT app.current_user_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()));
--> statement-breakpoint
CREATE POLICY current_organization_members ON identity.user_profiles FOR SELECT TO dwello_app
  USING (
    (SELECT app.current_organization_accessible())
    AND EXISTS (
      SELECT 1 FROM identity.organization_memberships m
      WHERE m.user_id = user_profiles.user_id AND m.organization_id = (SELECT app.current_organization_id())
    )
  );
--> statement-breakpoint

-- The worker leases events across organizations, then handles each one inside
-- that event's own organization and actor context.
CREATE POLICY worker_lease ON automation.outbox_events FOR ALL TO dwello_worker
  USING (true) WITH CHECK (true);
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Integrity: effective-dated intervals must not overlap
-- ---------------------------------------------------------------------------
ALTER TABLE portfolio.occupancies
  ADD CONSTRAINT occupancies_no_overlap
  EXCLUDE USING gist (unit_id WITH =, daterange(starts_on, ends_on, '[)') WITH &&)
  WHERE (status <> 'cancelled');
--> statement-breakpoint
ALTER TABLE portfolio.property_ownerships
  ADD CONSTRAINT property_ownerships_no_overlap
  EXCLUDE USING gist (property_id WITH =, owner_party_id WITH =, daterange(starts_on, ends_on, '[)') WITH &&);
--> statement-breakpoint

-- A unit's floor must sit in the unit's building (or both have no building).
CREATE OR REPLACE FUNCTION portfolio.check_unit_hierarchy() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.floor_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM portfolio.floors f
    WHERE f.id = NEW.floor_id AND f.building_id IS NOT DISTINCT FROM NEW.building_id
  ) THEN
    RAISE EXCEPTION 'unit floor must belong to the unit''s building'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'units_floor_building_consistency';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER units_check_hierarchy
  BEFORE INSERT OR UPDATE OF building_id, floor_id ON portfolio.units
  FOR EACH ROW EXECUTE FUNCTION portfolio.check_unit_hierarchy();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- row_version and updated_at are maintained by the database
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.touch_row() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT table_schema, table_name
    FROM information_schema.columns
    WHERE column_name = 'row_version'
      AND table_schema IN ('identity', 'portfolio')
  LOOP
    EXECUTE format(
      'CREATE TRIGGER touch_row BEFORE UPDATE ON %I.%I FOR EACH ROW EXECUTE FUNCTION app.touch_row()',
      target.table_schema, target.table_name
    );
  END LOOP;
END
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Audit log is append-only for everyone, including the owner
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit.reject_mutation() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit.audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit.audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit.reject_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_mutation();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Atomic, never-reused reference numbers (PROP-000001 ...)
-- Runs with the caller's privileges, so RLS keeps it inside the current org.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION reference.next_reference(p_organization_id uuid, p_record_type text) RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_value bigint;
BEGIN
  INSERT INTO reference.reference_number_sequences AS s (organization_id, record_type, next_value)
  VALUES (p_organization_id, p_record_type, 2)
  ON CONFLICT (organization_id, record_type)
  DO UPDATE SET next_value = s.next_value + 1
  RETURNING s.next_value - 1 INTO v_value;

  RETURN p_record_type || '-' || lpad(v_value::text, 6, '0');
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION reference.next_reference(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION reference.next_reference(uuid, text) TO dwello_app;
