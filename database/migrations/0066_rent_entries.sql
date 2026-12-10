CREATE TABLE "finance"."rent_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "property_id" uuid NOT NULL,
  "unit_id" uuid,
  "source" text DEFAULT 'apartments_com' NOT NULL,
  "entry_type" text NOT NULL,
  "memo" text,
  "status" text NOT NULL,
  "initiated_on" date NOT NULL,
  "completed_on" date,
  "charge" numeric(12, 2) DEFAULT '0' NOT NULL,
  "payment" numeric(12, 2) DEFAULT '0' NOT NULL,
  "party_name" text,
  "transaction_id" text,
  "reference_id" text,
  "dedupe_key" text NOT NULL,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone,
  CONSTRAINT "rent_entries_dedupe_key" UNIQUE("organization_id","source","dedupe_key"),
  CONSTRAINT "rent_entries_source_check" CHECK ("finance"."rent_entries"."source" in ('apartments_com')),
  CONSTRAINT "rent_entries_amounts_check" CHECK ("finance"."rent_entries"."charge" >= 0 and "finance"."rent_entries"."payment" >= 0 and ("finance"."rent_entries"."charge" = 0 or "finance"."rent_entries"."payment" = 0)),
  CONSTRAINT "rent_entries_type_length" CHECK (char_length("finance"."rent_entries"."entry_type") between 1 and 80),
  CONSTRAINT "rent_entries_status_length" CHECK (char_length("finance"."rent_entries"."status") between 1 and 40),
  CONSTRAINT "rent_entries_memo_length" CHECK ("finance"."rent_entries"."memo" is null or char_length("finance"."rent_entries"."memo") between 1 and 500),
  CONSTRAINT "rent_entries_party_length" CHECK ("finance"."rent_entries"."party_name" is null or char_length("finance"."rent_entries"."party_name") between 1 and 200),
  CONSTRAINT "rent_entries_transaction_length" CHECK ("finance"."rent_entries"."transaction_id" is null or char_length("finance"."rent_entries"."transaction_id") between 1 and 100),
  CONSTRAINT "rent_entries_reference_length" CHECK ("finance"."rent_entries"."reference_id" is null or char_length("finance"."rent_entries"."reference_id") between 1 and 100),
  CONSTRAINT "rent_entries_key_length" CHECK (char_length("finance"."rent_entries"."dedupe_key") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "finance"."rent_entries" ADD CONSTRAINT "rent_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."rent_entries" ADD CONSTRAINT "rent_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."rent_entries" ADD CONSTRAINT "rent_entries_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."rent_entries" ADD CONSTRAINT "rent_entries_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rent_entries_unit_idx" ON "finance"."rent_entries" USING btree ("organization_id","property_id","unit_id","initiated_on");