-- Documents filed against assets (manuals, warranty paperwork) and inspections
-- (signed reports). The links are declared here because the assets and
-- inspections schemas already depend on the documents schema.
ALTER TABLE documents.document_links ADD CONSTRAINT document_links_asset_fk FOREIGN KEY (organization_id, asset_id)
  REFERENCES assets.assets (organization_id, id);
--> statement-breakpoint
ALTER TABLE documents.document_links ADD CONSTRAINT document_links_inspection_fk FOREIGN KEY (organization_id, inspection_id)
  REFERENCES inspections.inspections (organization_id, id);
