CREATE SCHEMA "finance";
--> statement-breakpoint
CREATE TABLE "finance"."quote_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "quote_id" uuid NOT NULL,
  "version" integer NOT NULL,
  "received_on" date NOT NULL,
  "valid_until" date,
  "currency" text NOT NULL,
  "labour" numeric(12, 2) DEFAULT '0' NOT NULL,
  "materials" numeric(12, 2) DEFAULT '0' NOT NULL,
  "equipment" numeric(12, 2) DEFAULT '0' NOT NULL,
  "travel" numeric(12, 2) DEFAULT '0' NOT NULL,
  "discount" numeric(12, 2) DEFAULT '0' NOT NULL,
  "tax" numeric(12, 2) DEFAULT '0' NOT NULL,
  "total" numeric(12, 2) NOT NULL,
  "scope" text NOT NULL,
  "exclusions" text,
  "warranty" text,
  "estimated_start" date,
  "duration" text,
  "external_reference" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "quote_versions_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "quote_versions_quote_version_key" UNIQUE("organization_id","quote_id","version"),
  CONSTRAINT "quote_versions_quote_id_key" UNIQUE("organization_id","quote_id","id"),
  CONSTRAINT "quote_versions_version_positive" CHECK ("finance"."quote_versions"."version" > 0),
  CONSTRAINT "quote_versions_currency_check" CHECK ("finance"."quote_versions"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "quote_versions_amounts_check" CHECK ("finance"."quote_versions"."labour" >= 0 and "finance"."quote_versions"."materials" >= 0 and "finance"."quote_versions"."equipment" >= 0 and "finance"."quote_versions"."travel" >= 0 and "finance"."quote_versions"."discount" >= 0 and "finance"."quote_versions"."tax" >= 0),
  CONSTRAINT "quote_versions_total_check" CHECK ("finance"."quote_versions"."total" = "finance"."quote_versions"."labour" + "finance"."quote_versions"."materials" + "finance"."quote_versions"."equipment" + "finance"."quote_versions"."travel" - "finance"."quote_versions"."discount" + "finance"."quote_versions"."tax" and "finance"."quote_versions"."total" >= 0),
  CONSTRAINT "quote_versions_validity" CHECK ("finance"."quote_versions"."valid_until" is null or "finance"."quote_versions"."valid_until" >= "finance"."quote_versions"."received_on"),
  CONSTRAINT "quote_versions_scope_length" CHECK (char_length("finance"."quote_versions"."scope") between 1 and 4000)
);
--> statement-breakpoint
CREATE TABLE "finance"."quotes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "reference" text NOT NULL,
  "work_order_id" uuid NOT NULL,
  "contractor_id" uuid NOT NULL,
  "status" text DEFAULT 'requested' NOT NULL,
  "due_on" date,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "requested_by" uuid,
  "selected_version_id" uuid,
  "decision_note" text,
  "decided_at" timestamp with time zone,
  "decided_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "quotes_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "quotes_org_reference_key" UNIQUE("organization_id","reference"),
  CONSTRAINT "quotes_work_order_contractor_key" UNIQUE("organization_id","work_order_id","contractor_id"),
  CONSTRAINT "quotes_status_check" CHECK ("finance"."quotes"."status" in ('requested', 'received', 'selected', 'declined')),
  CONSTRAINT "quotes_selected_has_version" CHECK (("finance"."quotes"."status" = 'selected') = ("finance"."quotes"."selected_version_id" is not null)),
  CONSTRAINT "quotes_decision_note_length" CHECK ("finance"."quotes"."decision_note" is null or char_length("finance"."quotes"."decision_note") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "finance"."quote_versions" ADD CONSTRAINT "quote_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."quote_versions" ADD CONSTRAINT "quote_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."quote_versions" ADD CONSTRAINT "quote_versions_quote_fk" FOREIGN KEY ("organization_id","quote_id") REFERENCES "finance"."quotes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."quotes" ADD CONSTRAINT "quotes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."quotes" ADD CONSTRAINT "quotes_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."quotes" ADD CONSTRAINT "quotes_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."quotes" ADD CONSTRAINT "quotes_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."quotes" ADD CONSTRAINT "quotes_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "quote_versions_quote_idx" ON "finance"."quote_versions" USING btree ("organization_id","quote_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_one_selected_idx" ON "finance"."quotes" USING btree ("organization_id","work_order_id") WHERE "finance"."quotes"."status" = 'selected';