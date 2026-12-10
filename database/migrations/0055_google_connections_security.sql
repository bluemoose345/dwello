-- Google connections are personal: a person reads and changes only their own
-- connection and calendar bookkeeping, in any workspace (the "self" policy).
-- No staff role, report or backup reaches them.
GRANT SELECT, INSERT, DELETE ON identity.google_connections TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (google_subject, google_email, scopes, refresh_token, status, calendar_id, connected_at, synced_at, sync_error) ON identity.google_connections TO dwello_app;
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE UPDATE ON identity.google_connections FOR EACH ROW EXECUTE FUNCTION app.touch_row();
--> statement-breakpoint
ALTER TABLE identity.google_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE identity.google_connections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY self ON identity.google_connections FOR ALL TO dwello_app
  USING (user_id = (SELECT app.current_user_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON identity.google_calendar_events TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (google_event_id, content_hash, starts_at, synced_at) ON identity.google_calendar_events TO dwello_app;
--> statement-breakpoint
ALTER TABLE identity.google_calendar_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE identity.google_calendar_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY self ON identity.google_calendar_events FOR ALL TO dwello_app
  USING (user_id = (SELECT app.current_user_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()));
--> statement-breakpoint

-- Calendar sync runs for each connected person with that person's own access.
-- dwello_scheduler only learns who to run for (ids only), never tokens.
CREATE OR REPLACE FUNCTION automation.calendar_sync_users(target_organization_id uuid DEFAULT NULL)
RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.user_id
  FROM identity.google_connections g
  JOIN identity.users u ON u.id = g.user_id
  WHERE g.status = 'active'
    AND g.calendar_id IS NOT NULL
    AND u.status = 'active'
    AND (
      target_organization_id IS NULL
      OR EXISTS (
        SELECT 1 FROM identity.organization_memberships m
        WHERE m.user_id = g.user_id
          AND m.organization_id = target_organization_id
          AND m.status = 'active'
          AND m.effective_from <= now()
          AND (m.effective_until IS NULL OR m.effective_until > now())
      )
    )
  ORDER BY g.user_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION automation.calendar_sync_users(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION automation.calendar_sync_users(uuid) TO dwello_scheduler;
