-- Budgets: privileges, row level security and row_version upkeep. Revisions
-- and lines are insert-only; a budget changes only which revision is current.
-- The runtime role never deletes.
GRANT SELECT, INSERT ON finance.budgets, finance.budget_revisions, finance.budget_lines TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (current_revision, updated_by) ON finance.budgets TO dwello_app;
--> statement-breakpoint
-- The current revision must exist; checked at commit, after the budget and its first revision are both written.
ALTER TABLE finance.budgets ADD CONSTRAINT budgets_current_revision_fk FOREIGN KEY (organization_id, id, current_revision)
  REFERENCES finance.budget_revisions (organization_id, budget_id, revision_number) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['finance.budgets', 'finance.budget_revisions', 'finance.budget_lines']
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
CREATE TRIGGER touch_row BEFORE UPDATE ON finance.budgets FOR EACH ROW EXECUTE FUNCTION app.touch_row();
