ALTER TABLE "documents"."document_links" DROP CONSTRAINT "document_links_one_target";--> statement-breakpoint
ALTER TABLE "documents"."documents" DROP CONSTRAINT "documents_category_check";--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD COLUMN "asset_id" uuid;--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD COLUMN "inspection_id" uuid;--> statement-breakpoint
CREATE INDEX "document_links_asset_idx" ON "documents"."document_links" USING btree ("organization_id","asset_id");--> statement-breakpoint
CREATE INDEX "document_links_inspection_idx" ON "documents"."document_links" USING btree ("organization_id","inspection_id");--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD CONSTRAINT "document_links_asset_key" UNIQUE("organization_id","document_id","asset_id");--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD CONSTRAINT "document_links_inspection_key" UNIQUE("organization_id","document_id","inspection_id");--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD CONSTRAINT "document_links_one_target" CHECK (num_nonnulls("documents"."document_links"."work_order_id", "documents"."document_links"."quote_id", "documents"."document_links"."invoice_id", "documents"."document_links"."contractor_id", "documents"."document_links"."asset_id", "documents"."document_links"."inspection_id") = 1);--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD CONSTRAINT "documents_category_check" CHECK ("documents"."documents"."category" in ('lease', 'insurance', 'warranty', 'manual', 'inspection', 'compliance', 'contract', 'quote', 'invoice', 'receipt', 'other'));