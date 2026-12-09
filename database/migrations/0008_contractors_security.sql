-- Contractor directory: privileges, row level security and row_version upkeep.
-- Same rules as the other business schemas: the runtime role only reaches
-- rows of the current organization and never deletes (contacts and
-- compliance items are retired with active = false).
REVOKE ALL ON SCHEMA contractors FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA contractors TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON contractors.contractors, contractors.contacts, contractors.compliance_items TO dwello_app;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['contractors.contractors', 'contractors.contacts', 'contractors.compliance_items']
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format(
      'CREATE POLICY organization_isolation ON %s FOR ALL TO dwello_app '
      'USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible())) '
      'WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))',
      target
    );
    EXECUTE format('CREATE TRIGGER touch_row BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION app.touch_row()', target);
  END LOOP;
END
$$;
