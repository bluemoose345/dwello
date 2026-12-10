-- Automation: privileges, row level security and the scheduler role.
--
-- The daily sweep has to find who to run for across organizations before any
-- user context exists. dwello_scheduler can do exactly one thing: call
-- automation.scheduled_members(), which returns active members (ids only).
-- The sweep then runs as each member through dwello_app, so every reminder is
-- checked with that member's own access. Like the other runtime roles it is
-- NOLOGIN and taken on with SET ROLE by the login that runs the app.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dwello_scheduler') THEN
    CREATE ROLE dwello_scheduler NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
GRANT dwello_scheduler TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint
-- On Supabase the web app logs in as dwello_web (docs/runbooks/database.md).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dwello_web') THEN
    GRANT dwello_scheduler TO dwello_web WITH INHERIT FALSE, SET TRUE;
  END IF;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION automation.scheduled_members(target_organization_id uuid DEFAULT NULL)
RETURNS TABLE (organization_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.organization_id, m.user_id
  FROM identity.organization_memberships m
  JOIN identity.users u ON u.id = m.user_id
  JOIN identity.organizations o ON o.id = m.organization_id
  WHERE m.status = 'active'
    AND m.effective_from <= now()
    AND (m.effective_until IS NULL OR m.effective_until > now())
    AND u.status = 'active'
    AND o.status = 'active'
    AND (target_organization_id IS NULL OR m.organization_id = target_organization_id)
  ORDER BY m.organization_id, m.user_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION automation.scheduled_members(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA automation TO dwello_scheduler;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION automation.scheduled_members(uuid) TO dwello_scheduler;
--> statement-breakpoint

-- Rule settings change in place; reminders are insert-only history.
GRANT SELECT, INSERT ON automation.rule_settings, automation.reminders TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (enabled, days, updated_at, updated_by) ON automation.rule_settings TO dwello_app;
--> statement-breakpoint
ALTER TABLE automation.rule_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE automation.rule_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON automation.rule_settings FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
--> statement-breakpoint
ALTER TABLE automation.reminders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE automation.reminders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON automation.reminders FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
