-- Documents: privileges, links that cross module schemas, row level security
-- and row_version upkeep. Versions and links are insert-only; a document
-- changes only its current version and archive state, and a grant only its
-- revocation. The runtime role never deletes.
GRANT SELECT, INSERT ON documents.documents, documents.document_versions, documents.document_links, documents.document_access_grants TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (current_version, updated_by, archived_at, archived_by) ON documents.documents TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (revoked_by, revoked_at) ON documents.document_access_grants TO dwello_app;
--> statement-breakpoint
-- The current version must exist; checked at commit, after the document and its first version are both written.
ALTER TABLE documents.documents ADD CONSTRAINT documents_current_version_fk FOREIGN KEY (organization_id, id, current_version)
  REFERENCES documents.document_versions (organization_id, document_id, version_number) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE documents.document_links ADD CONSTRAINT document_links_work_order_fk FOREIGN KEY (organization_id, work_order_id)
  REFERENCES maintenance.work_orders (organization_id, id);
--> statement-breakpoint
ALTER TABLE documents.document_links ADD CONSTRAINT document_links_quote_fk FOREIGN KEY (organization_id, quote_id)
  REFERENCES finance.quotes (organization_id, id);
--> statement-breakpoint
ALTER TABLE documents.document_links ADD CONSTRAINT document_links_invoice_fk FOREIGN KEY (organization_id, invoice_id)
  REFERENCES finance.invoices (organization_id, id);
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['documents.documents', 'documents.document_versions', 'documents.document_links', 'documents.document_access_grants']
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
CREATE TRIGGER touch_row BEFORE UPDATE ON documents.documents FOR EACH ROW EXECUTE FUNCTION app.touch_row();
