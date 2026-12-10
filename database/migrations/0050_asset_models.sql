CREATE TABLE "assets"."asset_models" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "category" text NOT NULL,
  "manufacturer" text NOT NULL,
  "model" text NOT NULL,
  "expected_life_years" integer,
  "replacement_cost" numeric(12, 2),
  "currency" text NOT NULL,
  "specifications" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "asset_models_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "asset_models_category_check" CHECK ("assets"."asset_models"."category" in ('hvac', 'plumbing', 'appliances', 'electrical', 'safety', 'security', 'structure', 'exterior', 'mechanical', 'recreation', 'furnishings', 'utilities')),
  CONSTRAINT "asset_models_name_lengths" CHECK (char_length(btrim("assets"."asset_models"."manufacturer")) between 1 and 120 and char_length(btrim("assets"."asset_models"."model")) between 1 and 120),
  CONSTRAINT "asset_models_specifications_length" CHECK ("assets"."asset_models"."specifications" is null or char_length("assets"."asset_models"."specifications") <= 4000),
  CONSTRAINT "asset_models_life_check" CHECK ("assets"."asset_models"."expected_life_years" is null or "assets"."asset_models"."expected_life_years" between 1 and 100),
  CONSTRAINT "asset_models_cost_check" CHECK (coalesce("assets"."asset_models"."replacement_cost", 0) >= 0),
  CONSTRAINT "asset_models_currency_check" CHECK ("assets"."asset_models"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "documents"."document_links" DROP CONSTRAINT "document_links_one_target";--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD COLUMN "model_id" uuid;--> statement-breakpoint
ALTER TABLE "assets"."asset_models" ADD CONSTRAINT "asset_models_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."asset_models" ADD CONSTRAINT "asset_models_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."asset_models" ADD CONSTRAINT "asset_models_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_models_name_key" ON "assets"."asset_models" USING btree ("organization_id",lower(btrim("manufacturer")),lower(btrim("model")));--> statement-breakpoint
CREATE INDEX "document_links_model_idx" ON "documents"."document_links" USING btree ("organization_id","model_id");--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD CONSTRAINT "document_links_model_key" UNIQUE("organization_id","document_id","model_id");--> statement-breakpoint
ALTER TABLE "documents"."document_links" ADD CONSTRAINT "document_links_one_target" CHECK (num_nonnulls("documents"."document_links"."work_order_id", "documents"."document_links"."quote_id", "documents"."document_links"."invoice_id", "documents"."document_links"."contractor_id", "documents"."document_links"."asset_id", "documents"."document_links"."inspection_id", "documents"."document_links"."model_id") = 1);