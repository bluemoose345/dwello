-- Maintenance schema: privileges, row level security and row_version upkeep.
-- Same rules as identity/portfolio (0001_security.sql): the runtime role only
-- reaches rows of the current organization, never deletes, and request
-- history is append-only.
REVOKE ALL ON SCHEMA maintenance FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA maintenance TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON maintenance.requests TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON maintenance.request_events TO dwello_app;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['maintenance.requests', 'maintenance.request_events']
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
CREATE TRIGGER touch_row BEFORE UPDATE ON maintenance.requests FOR EACH ROW EXECUTE FUNCTION app.touch_row();
