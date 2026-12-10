-- Preventive maintenance: privileges, row level security and row_version
-- upkeep. Schedules change in place (every change is audited); occurrences
-- only move through their states. The runtime role never deletes.
REVOKE ALL ON SCHEMA preventive FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA preventive TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON preventive.service_schedules, preventive.service_occurrences TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (unit_id, asset_id, name, category, priority, checklist, recurrence, interval_count, interval_unit, season_months, starts_on, ends_on,
  lead_days, contractor_id, estimate, auto_work_order, status, updated_by) ON preventive.service_schedules TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (status, work_order_id, closed_on, note, updated_at, updated_by) ON preventive.service_occurrences TO dwello_app;
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE UPDATE ON preventive.service_schedules FOR EACH ROW EXECUTE FUNCTION app.touch_row();
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_schedules', 'service_occurrences'] LOOP
    EXECUTE format('ALTER TABLE preventive.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE preventive.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY organization_isolation ON preventive.%I FOR ALL TO dwello_app '
      'USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible())) '
      'WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))',
      t);
  END LOOP;
END
$$;
