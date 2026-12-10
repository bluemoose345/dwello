CREATE TABLE "documents"."document_access_grants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "document_id" uuid NOT NULL,
  "audience" text NOT NULL,
  "occupancy_id" uuid,
  "granted_by" uuid,
  "granted_at" timestamp with time zone DEFAULT now() NOT NULL,
  "revoked_by" uuid,
  "revoked_at" timestamp with time zone,
  CONSTRAINT "document_access_grants_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "document_access_grants_audience_check" CHECK ("documents"."document_access_grants"."audience" in ('owners', 'tenants')),
  CONSTRAINT "document_access_grants_occupancy" CHECK (("documents"."document_access_grants"."audience" = 'tenants') = ("documents"."document_access_grants"."occupancy_id" is not null)),
  CONSTRAINT "document_access_grants_revoke_pair" CHECK (("documents"."document_access_grants"."revoked_at" is null) = ("documents"."document_access_grants"."revoked_by" is null))
);
--> statement-breakpoint
CREATE TABLE "documents"."document_links" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "document_id" uuid NOT NULL,
  "work_order_id" uuid,
  "quote_id" uuid,
  "invoice_id" uuid,
  "contractor_id" uuid,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "document_links_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "document_links_work_order_key" UNIQUE("organization_id","document_id","work_order_id"),
  CONSTRAINT "document_links_quote_key" UNIQUE("organization_id","document_id","quote_id"),
  CONSTRAINT "document_links_invoice_key" UNIQUE("organization_id","document_id","invoice_id"),
  CONSTRAINT "document_links_contractor_key" UNIQUE("organization_id","document_id","contractor_id"),
  CONSTRAINT "document_links_one_target" CHECK (num_nonnulls("documents"."document_links"."work_order_id", "documents"."document_links"."quote_id", "documents"."document_links"."invoice_id", "documents"."document_links"."contractor_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "documents"."documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "title" text NOT NULL,
  "category" text NOT NULL,
  "property_id" uuid,
  "unit_id" uuid,
  "current_version" integer NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  "archived_at" timestamp with time zone,
  "archived_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  CONSTRAINT "documents_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "documents_title_length" CHECK (char_length("documents"."documents"."title") between 1 and 160),
  CONSTRAINT "documents_category_check" CHECK ("documents"."documents"."category" in ('lease', 'insurance', 'warranty', 'inspection', 'compliance', 'contract', 'quote', 'invoice', 'receipt', 'other')),
  CONSTRAINT "documents_unit_needs_property" CHECK ("documents"."documents"."unit_id" is null or "documents"."documents"."property_id" is not null),
  CONSTRAINT "documents_current_version_positive" CHECK ("documents"."documents"."current_version" > 0),
  CONSTRAINT "documents_archive_pair" CHECK (("documents"."documents"."archived_at" is null) = ("documents"."documents"."archived_by" is null))
);
--> statement-breakpoint
CREATE TABLE "documents"."document_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "document_id" uuid NOT NULL,
  "version_number" integer NOT NULL,
  "file_id" uuid NOT NULL,
  "note" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "document_versions_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "document_versions_number_key" UNIQUE("organization_id","document_id","version_number"),
  CONSTRAINT "document_versions_file_key" UNIQUE("organization_id","file_id"),
  CONSTRAINT "document_versions_number_positive" CHECK ("documents"."document_versions"."version_number" > 0),
  CONSTRAINT "document_versions_note_length" CHECK ("documents"."document_versions"."note" is null or char_length("documents"."document_versions"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "documents"."files" DROP CONSTRAINT "files_kind_check";--> statement-breakpoint
ALTER TABLE "documents"."files" DROP CONSTRAINT "files_content_type_check";--> statement-breakpoint
ALTER TABLE "documents"."document_access_grants" ADD CONSTRAINT "document_access_grants_document_fk" FOREIGN KEY ("organization_id","document_id") REFERENCES "documents"."documents"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."document_access_grants" ADD CONSTRAINT "document_access_grants_occupancy_fk" FOREIGN KEY ("organization_id","occupancy_id") REFERENCES "portfolio"."occupancies"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."document_access_grants" ADD CONSTRAINT "document_access_grants_granted_by_fk" FOREIGN KEY ("granted_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."document_access_grants" ADD CONSTRAINT "document_access_grants_revoked_by_fk" FOREIGN KEY ("revoked_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD CONSTRAINT "document_links_document_fk" FOREIGN KEY ("organization_id","document_id") REFERENCES "documents"."documents"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD CONSTRAINT "document_links_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD CONSTRAINT "document_links_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD CONSTRAINT "documents_organization_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD CONSTRAINT "documents_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD CONSTRAINT "documents_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD CONSTRAINT "documents_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD CONSTRAINT "documents_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."documents" ADD CONSTRAINT "documents_archived_by_fk" FOREIGN KEY ("archived_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."document_versions" ADD CONSTRAINT "document_versions_document_fk" FOREIGN KEY ("organization_id","document_id") REFERENCES "documents"."documents"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."document_versions" ADD CONSTRAINT "document_versions_file_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "documents"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."document_versions" ADD CONSTRAINT "document_versions_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_access_grants_active_idx" ON "documents"."document_access_grants" USING btree ("organization_id","document_id","audience") WHERE "documents"."document_access_grants"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "document_links_work_order_idx" ON "documents"."document_links" USING btree ("organization_id","work_order_id");--> statement-breakpoint
CREATE INDEX "document_links_quote_idx" ON "documents"."document_links" USING btree ("organization_id","quote_id");--> statement-breakpoint
CREATE INDEX "document_links_invoice_idx" ON "documents"."document_links" USING btree ("organization_id","invoice_id");--> statement-breakpoint
CREATE INDEX "document_links_contractor_idx" ON "documents"."document_links" USING btree ("organization_id","contractor_id");--> statement-breakpoint
CREATE INDEX "documents_property_idx" ON "documents"."documents" USING btree ("organization_id","property_id","created_at");--> statement-breakpoint
ALTER TABLE "documents"."files" ADD CONSTRAINT "files_kind_check" CHECK ("documents"."files"."kind" in ('photo', 'document'));--> statement-breakpoint
ALTER TABLE "documents"."files" ADD CONSTRAINT "files_content_type_check" CHECK ("documents"."files"."content_type" in ('image/jpeg', 'application/pdf'));