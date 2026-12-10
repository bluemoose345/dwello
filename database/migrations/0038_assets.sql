CREATE SCHEMA "assets";
--> statement-breakpoint
CREATE TABLE "assets"."asset_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "asset_id" uuid NOT NULL,
  "event_type" text NOT NULL,
  "from_value" text,
  "to_value" text,
  "body" text,
  "actor_user_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "asset_events_type_check" CHECK ("assets"."asset_events"."event_type" in ('created', 'updated', 'moved', 'condition_changed', 'status_changed', 'retired', 'warranty_added', 'claim_added', 'claim_updated', 'linked', 'unlinked')),
  CONSTRAINT "asset_events_lengths" CHECK (coalesce(char_length("assets"."asset_events"."from_value"), 0) <= 300 and coalesce(char_length("assets"."asset_events"."to_value"), 0) <= 300 and coalesce(char_length("assets"."asset_events"."body"), 0) <= 2000)
);
--> statement-breakpoint
CREATE TABLE "assets"."assets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "reference" text NOT NULL,
  "property_id" uuid NOT NULL,
  "unit_id" uuid,
  "location" text,
  "category" text NOT NULL,
  "name" text NOT NULL,
  "manufacturer" text,
  "model" text,
  "serial_number" text,
  "installed_on" date,
  "purchase_cost" numeric(12, 2),
  "installer" text,
  "condition" text DEFAULT 'good' NOT NULL,
  "status" text DEFAULT 'in_service' NOT NULL,
  "expected_life_years" integer,
  "replacement_cost" numeric(12, 2),
  "currency" text NOT NULL,
  "notes" text,
  "retired_on" date,
  "replaced_by_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "assets_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "assets_org_reference_key" UNIQUE("organization_id","reference"),
  CONSTRAINT "assets_category_check" CHECK ("assets"."assets"."category" in ('hvac', 'plumbing', 'appliances', 'electrical', 'safety', 'security', 'structure', 'exterior', 'mechanical', 'recreation', 'furnishings', 'utilities')),
  CONSTRAINT "assets_condition_check" CHECK ("assets"."assets"."condition" in ('excellent', 'good', 'fair', 'poor', 'failed')),
  CONSTRAINT "assets_status_check" CHECK ("assets"."assets"."status" in ('in_service', 'out_of_service', 'retired')),
  CONSTRAINT "assets_name_length" CHECK (char_length(btrim("assets"."assets"."name")) between 1 and 120),
  CONSTRAINT "assets_location_length" CHECK ("assets"."assets"."location" is null or char_length("assets"."assets"."location") <= 120),
  CONSTRAINT "assets_text_lengths" CHECK (coalesce(char_length("assets"."assets"."manufacturer"), 0) <= 120 and coalesce(char_length("assets"."assets"."model"), 0) <= 120
      and coalesce(char_length("assets"."assets"."serial_number"), 0) <= 120 and coalesce(char_length("assets"."assets"."installer"), 0) <= 200 and coalesce(char_length("assets"."assets"."notes"), 0) <= 4000),
  CONSTRAINT "assets_costs_check" CHECK (coalesce("assets"."assets"."purchase_cost", 0) >= 0 and coalesce("assets"."assets"."replacement_cost", 0) >= 0),
  CONSTRAINT "assets_life_check" CHECK ("assets"."assets"."expected_life_years" is null or "assets"."assets"."expected_life_years" between 1 and 100),
  CONSTRAINT "assets_currency_check" CHECK ("assets"."assets"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "assets_retired_check" CHECK (("assets"."assets"."status" = 'retired') = ("assets"."assets"."retired_on" is not null)),
  CONSTRAINT "assets_not_self_replaced" CHECK ("assets"."assets"."replaced_by_id" is null or "assets"."assets"."replaced_by_id" <> "assets"."assets"."id")
);
--> statement-breakpoint
CREATE TABLE "assets"."warranties" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "asset_id" uuid NOT NULL,
  "provider" text NOT NULL,
  "coverage" text NOT NULL,
  "starts_on" date NOT NULL,
  "ends_on" date NOT NULL,
  "registration_number" text,
  "terms" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "warranties_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "warranties_coverage_check" CHECK ("assets"."warranties"."coverage" in ('parts', 'labour', 'parts_and_labour')),
  CONSTRAINT "warranties_dates_check" CHECK ("assets"."warranties"."ends_on" >= "assets"."warranties"."starts_on"),
  CONSTRAINT "warranties_lengths" CHECK (char_length(btrim("assets"."warranties"."provider")) between 1 and 200 and coalesce(char_length("assets"."warranties"."registration_number"), 0) <= 120 and coalesce(char_length("assets"."warranties"."terms"), 0) <= 4000)
);
--> statement-breakpoint
CREATE TABLE "assets"."warranty_claims" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "warranty_id" uuid NOT NULL,
  "work_order_id" uuid,
  "claimed_on" date NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "amount" numeric(12, 2),
  "note" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" uuid,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "warranty_claims_status_check" CHECK ("assets"."warranty_claims"."status" in ('open', 'approved', 'denied', 'paid')),
  CONSTRAINT "warranty_claims_amount_check" CHECK ("assets"."warranty_claims"."amount" is null or "assets"."warranty_claims"."amount" >= 0),
  CONSTRAINT "warranty_claims_note_length" CHECK ("assets"."warranty_claims"."note" is null or char_length("assets"."warranty_claims"."note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "assets"."work_order_assets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "work_order_id" uuid NOT NULL,
  "asset_id" uuid NOT NULL,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "removed_by" uuid,
  "removed_at" timestamp with time zone,
  CONSTRAINT "work_order_assets_removed_pair" CHECK (("assets"."work_order_assets"."removed_at" is null) = ("assets"."work_order_assets"."removed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "assets"."asset_events" ADD CONSTRAINT "asset_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."asset_events" ADD CONSTRAINT "asset_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."asset_events" ADD CONSTRAINT "asset_events_asset_fk" FOREIGN KEY ("organization_id","asset_id") REFERENCES "assets"."assets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."assets" ADD CONSTRAINT "assets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."assets" ADD CONSTRAINT "assets_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."assets" ADD CONSTRAINT "assets_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."assets" ADD CONSTRAINT "assets_replaced_by_fk" FOREIGN KEY ("organization_id","replaced_by_id") REFERENCES "assets"."assets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."assets" ADD CONSTRAINT "assets_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."assets" ADD CONSTRAINT "assets_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."warranties" ADD CONSTRAINT "warranties_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."warranties" ADD CONSTRAINT "warranties_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."warranties" ADD CONSTRAINT "warranties_asset_fk" FOREIGN KEY ("organization_id","asset_id") REFERENCES "assets"."assets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."warranty_claims" ADD CONSTRAINT "warranty_claims_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."warranty_claims" ADD CONSTRAINT "warranty_claims_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."warranty_claims" ADD CONSTRAINT "warranty_claims_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."warranty_claims" ADD CONSTRAINT "warranty_claims_warranty_fk" FOREIGN KEY ("organization_id","warranty_id") REFERENCES "assets"."warranties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."work_order_assets" ADD CONSTRAINT "work_order_assets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."work_order_assets" ADD CONSTRAINT "work_order_assets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."work_order_assets" ADD CONSTRAINT "work_order_assets_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."work_order_assets" ADD CONSTRAINT "work_order_assets_asset_fk" FOREIGN KEY ("organization_id","asset_id") REFERENCES "assets"."assets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_events_asset_idx" ON "assets"."asset_events" USING btree ("organization_id","asset_id","created_at");--> statement-breakpoint
CREATE INDEX "assets_property_idx" ON "assets"."assets" USING btree ("organization_id","property_id","status");--> statement-breakpoint
CREATE INDEX "assets_unit_idx" ON "assets"."assets" USING btree ("organization_id","unit_id");--> statement-breakpoint
CREATE INDEX "warranties_asset_idx" ON "assets"."warranties" USING btree ("organization_id","asset_id","ends_on");--> statement-breakpoint
CREATE INDEX "warranty_claims_warranty_idx" ON "assets"."warranty_claims" USING btree ("organization_id","warranty_id","claimed_on");--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_assets_key" ON "assets"."work_order_assets" USING btree ("organization_id","work_order_id","asset_id") WHERE "assets"."work_order_assets"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "work_order_assets_asset_idx" ON "assets"."work_order_assets" USING btree ("organization_id","asset_id");