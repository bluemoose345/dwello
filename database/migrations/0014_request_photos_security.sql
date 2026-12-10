-- Stored files and request photos: privileges and row level security.
-- Both tables are append-only for the runtime role (no UPDATE, no DELETE).
REVOKE ALL ON SCHEMA documents FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA documents TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON documents.files, maintenance.request_files TO dwello_app;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['documents.files', 'maintenance.request_files']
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
