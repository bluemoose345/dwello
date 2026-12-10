-- Change orders: privileges, row level security and row_version upkeep. A
-- change order's scope and amount are fixed once added; only its status moves.
-- The runtime role never deletes.
GRANT SELECT, INSERT ON finance.change_orders TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (status, decided_at, updated_by) ON finance.change_orders TO dwello_app;
--> statement-breakpoint
ALTER TABLE finance.change_orders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE finance.change_orders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON finance.change_orders FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE UPDATE ON finance.change_orders FOR EACH ROW EXECUTE FUNCTION app.touch_row();
