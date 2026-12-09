-- Work orders: privileges, row level security and row_version upkeep.
-- The runtime role never deletes; history (events, request links) is
-- append-only.
GRANT SELECT, INSERT, UPDATE ON maintenance.work_orders TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON maintenance.work_order_requests, maintenance.work_order_events TO dwello_app;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['maintenance.work_orders', 'maintenance.work_order_requests', 'maintenance.work_order_events']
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
CREATE TRIGGER touch_row BEFORE UPDATE ON maintenance.work_orders FOR EACH ROW EXECUTE FUNCTION app.touch_row();
