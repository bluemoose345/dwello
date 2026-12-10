-- Rent entries: privileges and row level security. Imports add rows; a later
-- import may only move a line's status and completion date.
GRANT SELECT, INSERT ON finance.rent_entries TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (status, completed_on, updated_at) ON finance.rent_entries TO dwello_app;
--> statement-breakpoint
ALTER TABLE finance.rent_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE finance.rent_entries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON finance.rent_entries FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
