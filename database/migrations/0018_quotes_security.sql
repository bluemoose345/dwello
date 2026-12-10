-- Quotes: the selected version's key, privileges, row level security and
-- row_version upkeep.
-- Versions are immutable once recorded; quotes change only their status and
-- decision. The runtime role never deletes.
-- The selected version must be one of the quote's own versions (declared here
-- because quotes and quote_versions refer to each other).
ALTER TABLE finance.quotes ADD CONSTRAINT quotes_selected_version_fk FOREIGN KEY (organization_id, id, selected_version_id)
  REFERENCES finance.quote_versions (organization_id, quote_id, id);
--> statement-breakpoint
REVOKE ALL ON SCHEMA finance FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA finance TO dwello_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON finance.quotes, finance.quote_versions TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (status, selected_version_id, decision_note, decided_at, decided_by, due_on, updated_by) ON finance.quotes TO dwello_app;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['finance.quotes', 'finance.quote_versions']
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
CREATE TRIGGER touch_row BEFORE UPDATE ON finance.quotes FOR EACH ROW EXECUTE FUNCTION app.touch_row();
