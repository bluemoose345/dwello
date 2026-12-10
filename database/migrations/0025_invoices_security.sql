-- Invoices: privileges, row level security and row_version upkeep. Lines,
-- allocations and verifications are insert-only; an invoice changes only its
-- status. The runtime role never deletes.
GRANT SELECT, INSERT ON finance.invoices, finance.invoice_line_items, finance.invoice_allocations, finance.invoice_verifications TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (status, updated_by) ON finance.invoices TO dwello_app;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['finance.invoices', 'finance.invoice_line_items', 'finance.invoice_allocations', 'finance.invoice_verifications']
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
CREATE TRIGGER touch_row BEFORE UPDATE ON finance.invoices FOR EACH ROW EXECUTE FUNCTION app.touch_row();
