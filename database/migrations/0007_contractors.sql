CREATE SCHEMA "contractors";
--> statement-breakpoint
CREATE TABLE "contractors"."compliance_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "contractor_id" uuid NOT NULL,
  "item_type" text NOT NULL,
  "identifier" text,
  "issuer" text,
  "expires_on" date,
  "verified_at" timestamp with time zone,
  "verified_by" uuid,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "compliance_items_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "compliance_items_type_check" CHECK ("contractors"."compliance_items"."item_type" in ('insurance', 'workers_comp', 'license', 'w9', 'contract', 'certification')),
  CONSTRAINT "compliance_items_no_w9_number" CHECK ("contractors"."compliance_items"."item_type" <> 'w9' or "contractors"."compliance_items"."identifier" is null),
  CONSTRAINT "compliance_items_verified_pair" CHECK (("contractors"."compliance_items"."verified_at" is null) = ("contractors"."compliance_items"."verified_by" is null)),
  CONSTRAINT "compliance_items_text_lengths" CHECK (coalesce(char_length("contractors"."compliance_items"."identifier"), 0) <= 100 and coalesce(char_length("contractors"."compliance_items"."issuer"), 0) <= 200)
);
--> statement-breakpoint
CREATE TABLE "contractors"."contacts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "contractor_id" uuid NOT NULL,
  "name" text NOT NULL,
  "role" text NOT NULL,
  "phone" text,
  "email" text,
  "is_primary" boolean DEFAULT false NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "contacts_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "contacts_role_check" CHECK ("contractors"."contacts"."role" in ('dispatch', 'technician', 'billing', 'emergency', 'other')),
  CONSTRAINT "contacts_name_length" CHECK (char_length(btrim("contractors"."contacts"."name")) between 1 and 200),
  CONSTRAINT "contacts_email_format" CHECK ("contractors"."contacts"."email" is null or ("contractors"."contacts"."email" = lower(btrim("contractors"."contacts"."email")) and position('@' in "contractors"."contacts"."email") > 1)),
  CONSTRAINT "contacts_text_lengths" CHECK (coalesce(char_length("contractors"."contacts"."phone"), 0) <= 40 and coalesce(char_length("contractors"."contacts"."email"), 0) <= 320)
);
--> statement-breakpoint
CREATE TABLE "contractors"."contractors" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "reference" text NOT NULL,
  "name" text NOT NULL,
  "trades" text[] DEFAULT '{}'::text[] NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "phone" text,
  "email" text,
  "website" text,
  "address_line1" text,
  "city" text,
  "region" text,
  "postal_code" text,
  "emergency_service" boolean DEFAULT false NOT NULL,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "contractors_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "contractors_org_reference_key" UNIQUE("organization_id","reference"),
  CONSTRAINT "contractors_status_check" CHECK ("contractors"."contractors"."status" in ('active', 'inactive', 'do_not_use')),
  CONSTRAINT "contractors_trades_check" CHECK ("contractors"."contractors"."trades" <@ array['plumbing', 'electrical', 'hvac', 'handyman', 'roofing', 'landscaping', 'pest_control', 'cleaning', 'painting', 'flooring', 'appliances', 'locksmith', 'windows_doors', 'restoration', 'fire_safety', 'snow_removal']::text[]),
  CONSTRAINT "contractors_name_length" CHECK (char_length(btrim("contractors"."contractors"."name")) between 1 and 200),
  CONSTRAINT "contractors_email_format" CHECK ("contractors"."contractors"."email" is null or ("contractors"."contractors"."email" = lower(btrim("contractors"."contractors"."email")) and position('@' in "contractors"."contractors"."email") > 1)),
  CONSTRAINT "contractors_text_lengths" CHECK (coalesce(char_length("contractors"."contractors"."phone"), 0) <= 40 and coalesce(char_length("contractors"."contractors"."email"), 0) <= 320
        and coalesce(char_length("contractors"."contractors"."website"), 0) <= 300 and coalesce(char_length("contractors"."contractors"."address_line1"), 0) <= 200
        and coalesce(char_length("contractors"."contractors"."city"), 0) <= 100 and coalesce(char_length("contractors"."contractors"."region"), 0) <= 100
        and coalesce(char_length("contractors"."contractors"."postal_code"), 0) <= 20 and coalesce(char_length("contractors"."contractors"."notes"), 0) <= 4000)
);
--> statement-breakpoint
ALTER TABLE "contractors"."compliance_items" ADD CONSTRAINT "compliance_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."compliance_items" ADD CONSTRAINT "compliance_items_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."compliance_items" ADD CONSTRAINT "compliance_items_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."compliance_items" ADD CONSTRAINT "compliance_items_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."compliance_items" ADD CONSTRAINT "compliance_items_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."contacts" ADD CONSTRAINT "contacts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."contacts" ADD CONSTRAINT "contacts_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."contacts" ADD CONSTRAINT "contacts_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."contacts" ADD CONSTRAINT "contacts_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."contractors" ADD CONSTRAINT "contractors_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."contractors" ADD CONSTRAINT "contractors_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."contractors" ADD CONSTRAINT "contractors_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "compliance_items_contractor_idx" ON "contractors"."compliance_items" USING btree ("organization_id","contractor_id");--> statement-breakpoint
CREATE INDEX "compliance_items_expiry_idx" ON "contractors"."compliance_items" USING btree ("organization_id","expires_on");--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_one_primary" ON "contractors"."contacts" USING btree ("organization_id","contractor_id") WHERE "contractors"."contacts"."is_primary" and "contractors"."contacts"."active";--> statement-breakpoint
CREATE INDEX "contacts_contractor_idx" ON "contractors"."contacts" USING btree ("organization_id","contractor_id");--> statement-breakpoint
CREATE INDEX "contractors_org_status_idx" ON "contractors"."contractors" USING btree ("organization_id","status","name");