-- Payments and credits: privileges and row level security. Payments and all
-- allocations are insert-only (a reversal is a new row); a credit note can
-- only be voided. The runtime role never deletes.
GRANT SELECT, INSERT ON finance.payments, finance.payment_allocations, finance.credit_notes, finance.credit_allocations TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (voided_at, voided_by, void_reason) ON finance.credit_notes TO dwello_app;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['finance.payments', 'finance.payment_allocations', 'finance.credit_notes', 'finance.credit_allocations']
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
