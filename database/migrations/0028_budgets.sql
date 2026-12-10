CREATE TABLE "finance"."budget_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "budget_id" uuid NOT NULL,
  "revision_number" integer NOT NULL,
  "category" text NOT NULL,
  "amount" numeric(12, 2) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "budget_lines_category_key" UNIQUE("organization_id","budget_id","revision_number","category"),
  CONSTRAINT "budget_lines_category_check" CHECK ("finance"."budget_lines"."category" in ('plumbing', 'electrical', 'heating_cooling', 'appliances', 'doors_windows', 'locks_keys', 'pest_control', 'roofing', 'flooring', 'walls_ceilings', 'exterior', 'landscaping', 'snow_removal', 'cleaning', 'fire_safety', 'other')),
  CONSTRAINT "budget_lines_amount_check" CHECK ("finance"."budget_lines"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance"."budget_revisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "budget_id" uuid NOT NULL,
  "revision_number" integer NOT NULL,
  "total" numeric(12, 2) NOT NULL,
  "note" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "budget_revisions_number_key" UNIQUE("organization_id","budget_id","revision_number"),
  CONSTRAINT "budget_revisions_number_check" CHECK ("finance"."budget_revisions"."revision_number" >= 1),
  CONSTRAINT "budget_revisions_total_check" CHECK ("finance"."budget_revisions"."total" >= 0),
  CONSTRAINT "budget_revisions_note_length" CHECK ("finance"."budget_revisions"."note" is null or char_length("finance"."budget_revisions"."note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "finance"."budgets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "property_id" uuid NOT NULL,
  "period_start" date NOT NULL,
  "period_end" date NOT NULL,
  "currency" text NOT NULL,
  "current_revision" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "budgets_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "budgets_period_check" CHECK ("finance"."budgets"."period_end" >= "finance"."budgets"."period_start"),
  CONSTRAINT "budgets_currency_check" CHECK ("finance"."budgets"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "budgets_revision_check" CHECK ("finance"."budgets"."current_revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "finance"."budget_lines" ADD CONSTRAINT "budget_lines_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."budget_lines" ADD CONSTRAINT "budget_lines_revision_fk" FOREIGN KEY ("organization_id","budget_id","revision_number") REFERENCES "finance"."budget_revisions"("organization_id","budget_id","revision_number") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."budget_revisions" ADD CONSTRAINT "budget_revisions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."budget_revisions" ADD CONSTRAINT "budget_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."budget_revisions" ADD CONSTRAINT "budget_revisions_budget_fk" FOREIGN KEY ("organization_id","budget_id") REFERENCES "finance"."budgets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."budgets" ADD CONSTRAINT "budgets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."budgets" ADD CONSTRAINT "budgets_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "budgets_property_idx" ON "finance"."budgets" USING btree ("organization_id","property_id","period_start");