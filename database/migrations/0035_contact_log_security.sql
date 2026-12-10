-- Contact log: privileges and row level security. Entries are insert-only
-- apart from closing their follow-up. The runtime role never deletes.
GRANT SELECT, INSERT ON messaging.communication_logs TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (follow_up_done_at, follow_up_done_by) ON messaging.communication_logs TO dwello_app;
--> statement-breakpoint
ALTER TABLE messaging.communication_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE messaging.communication_logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON messaging.communication_logs FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
