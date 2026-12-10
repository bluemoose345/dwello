-- Replacement plans: insert-only (the latest row is the plan), isolated by
-- organization like every business table. The runtime role never updates or deletes.
GRANT SELECT, INSERT ON assets.replacement_plans TO dwello_app;
--> statement-breakpoint
ALTER TABLE assets.replacement_plans ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE assets.replacement_plans FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON assets.replacement_plans FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
