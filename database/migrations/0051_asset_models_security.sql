-- Asset models: shared specifications and manuals, organization-wide. They
-- change in place (row_version upkeep); the runtime role never deletes them.
-- Documents link to a model here because the assets schema already depends
-- on the documents schema.
GRANT SELECT, INSERT ON assets.asset_models TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (category, manufacturer, model, expected_life_years, replacement_cost, specifications, updated_by) ON assets.asset_models TO dwello_app;
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE UPDATE ON assets.asset_models FOR EACH ROW EXECUTE FUNCTION app.touch_row();
--> statement-breakpoint
ALTER TABLE assets.asset_models ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE assets.asset_models FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY organization_isolation ON assets.asset_models FOR ALL TO dwello_app
  USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()));
--> statement-breakpoint
ALTER TABLE documents.document_links ADD CONSTRAINT document_links_model_fk FOREIGN KEY (organization_id, model_id)
  REFERENCES assets.asset_models (organization_id, id);
