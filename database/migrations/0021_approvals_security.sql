-- Approvals and authorizations: privileges, row level security and
-- row_version upkeep. Decisions and the authorization ledger are insert-only;
-- requests change only their status; policies only their limits. The runtime
-- role never deletes.
GRANT SELECT, INSERT ON finance.approval_policies, finance.approval_requests, finance.approval_decisions, finance.work_authorizations TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (delegated_limit, emergency_limit, quotes_required, updated_by) ON finance.approval_policies TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (status, decided_at, updated_by) ON finance.approval_requests TO dwello_app;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['finance.approval_policies', 'finance.approval_requests', 'finance.approval_decisions', 'finance.work_authorizations']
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
CREATE TRIGGER touch_row BEFORE UPDATE ON finance.approval_policies FOR EACH ROW EXECUTE FUNCTION app.touch_row();
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE UPDATE ON finance.approval_requests FOR EACH ROW EXECUTE FUNCTION app.touch_row();
