-- Assets: privileges, links to work orders, row level security and
-- row_version upkeep. Events, warranties and links are insert-only (a link is
-- unlinked by stamping removed_at); an asset changes in place but every
-- change is also an event. The runtime role never deletes.
REVOKE ALL ON SCHEMA assets FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA assets TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON assets.assets, assets.asset_events, assets.warranties, assets.warranty_claims, assets.work_order_assets TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (unit_id, location, category, name, manufacturer, model, serial_number, installed_on, purchase_cost, installer, condition, status,
  expected_life_years, replacement_cost, notes, retired_on, replaced_by_id, updated_by) ON assets.assets TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (status, amount, note, updated_by, updated_at) ON assets.warranty_claims TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (removed_at, removed_by) ON assets.work_order_assets TO dwello_app;
--> statement-breakpoint
ALTER TABLE assets.work_order_assets ADD CONSTRAINT work_order_assets_work_order_fk FOREIGN KEY (organization_id, work_order_id)
  REFERENCES maintenance.work_orders (organization_id, id);
--> statement-breakpoint
ALTER TABLE assets.warranty_claims ADD CONSTRAINT warranty_claims_work_order_fk FOREIGN KEY (organization_id, work_order_id)
  REFERENCES maintenance.work_orders (organization_id, id);
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE UPDATE ON assets.assets FOR EACH ROW EXECUTE FUNCTION app.touch_row();
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['assets', 'asset_events', 'warranties', 'warranty_claims', 'work_order_assets'] LOOP
    EXECUTE format('ALTER TABLE assets.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE assets.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY organization_isolation ON assets.%I FOR ALL TO dwello_app '
      'USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible())) '
      'WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))',
      t);
  END LOOP;
END
$$;
