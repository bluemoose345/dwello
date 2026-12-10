-- Notifications: privileges and row level security.
-- The runtime role may add notifications for anyone in the organization, but
-- may read and mark only the current user's own. Only read_at can change.
REVOKE ALL ON SCHEMA messaging FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA messaging TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON messaging.notifications TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (read_at) ON messaging.notifications TO dwello_app;
--> statement-breakpoint
ALTER TABLE messaging.notifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE messaging.notifications FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON messaging.notifications FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
--> statement-breakpoint
CREATE POLICY own_notifications_read ON messaging.notifications AS RESTRICTIVE FOR SELECT TO dwello_app
  USING (recipient_user_id = (SELECT app.current_user_id()));
--> statement-breakpoint
CREATE POLICY own_notifications_update ON messaging.notifications AS RESTRICTIVE FOR UPDATE TO dwello_app
  USING (recipient_user_id = (SELECT app.current_user_id()))
  WITH CHECK (recipient_user_id = (SELECT app.current_user_id()));
