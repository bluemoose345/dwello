-- Inspections: privileges, row level security and row_version upkeep.
-- Template versions and items are insert-only (a change is a new version);
-- results change in place while the inspection is open. The runtime role
-- never deletes.
REVOKE ALL ON SCHEMA inspections FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA inspections TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON inspections.templates, inspections.template_versions, inspections.template_items, inspections.inspections, inspections.results TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (name, inspection_type, status, current_version, updated_by) ON inspections.templates TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (scheduled_on, status, inspector_user_id, started_at, completed_at, overall_condition, summary, tenant_response, tenant_comment, responded_at,
  responded_by, updated_by) ON inspections.inspections TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (result, condition, note, action, due_on, request_id, updated_at, updated_by) ON inspections.results TO dwello_app;
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE UPDATE ON inspections.templates FOR EACH ROW EXECUTE FUNCTION app.touch_row();
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE UPDATE ON inspections.inspections FOR EACH ROW EXECUTE FUNCTION app.touch_row();
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['templates', 'template_versions', 'template_items', 'inspections', 'results'] LOOP
    EXECUTE format('ALTER TABLE inspections.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE inspections.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY organization_isolation ON inspections.%I FOR ALL TO dwello_app '
      'USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible())) '
      'WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))',
      t);
  END LOOP;
END
$$;
