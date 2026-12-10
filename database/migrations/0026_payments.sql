CREATE TABLE "finance"."credit_allocations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "credit_note_id" uuid NOT NULL,
  "invoice_id" uuid NOT NULL,
  "amount" numeric(12, 2) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "credit_allocations_invoice_key" UNIQUE("organization_id","credit_note_id","invoice_id"),
  CONSTRAINT "credit_allocations_amount_check" CHECK ("finance"."credit_allocations"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance"."credit_notes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "property_id" uuid NOT NULL,
  "contractor_id" uuid NOT NULL,
  "external_reference" text NOT NULL,
  "credit_date" date NOT NULL,
  "amount" numeric(12, 2) NOT NULL,
  "currency" text NOT NULL,
  "reason" text NOT NULL,
  "voided_at" timestamp with time zone,
  "voided_by" uuid,
  "void_reason" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "credit_notes_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "credit_notes_amount_check" CHECK ("finance"."credit_notes"."amount" > 0),
  CONSTRAINT "credit_notes_currency_check" CHECK ("finance"."credit_notes"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "credit_notes_reference_length" CHECK (char_length("finance"."credit_notes"."external_reference") between 1 and 100),
  CONSTRAINT "credit_notes_reason_length" CHECK (char_length("finance"."credit_notes"."reason") between 1 and 2000),
  CONSTRAINT "credit_notes_void_check" CHECK (("finance"."credit_notes"."voided_at" is null) = ("finance"."credit_notes"."void_reason" is null)),
  CONSTRAINT "credit_notes_void_reason_length" CHECK ("finance"."credit_notes"."void_reason" is null or char_length("finance"."credit_notes"."void_reason") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "finance"."payment_allocations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "payment_id" uuid NOT NULL,
  "invoice_id" uuid NOT NULL,
  "amount" numeric(12, 2) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "payment_allocations_invoice_key" UNIQUE("organization_id","payment_id","invoice_id"),
  CONSTRAINT "payment_allocations_amount_check" CHECK ("finance"."payment_allocations"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance"."payments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "kind" text DEFAULT 'payment' NOT NULL,
  "reverses_payment_id" uuid,
  "property_id" uuid NOT NULL,
  "contractor_id" uuid NOT NULL,
  "paid_on" date NOT NULL,
  "method" text,
  "transaction_reference" text,
  "amount" numeric(12, 2) NOT NULL,
  "currency" text NOT NULL,
  "note" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "payments_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "payments_kind_check" CHECK ("finance"."payments"."kind" in ('payment', 'reversal')),
  CONSTRAINT "payments_reversal_check" CHECK (("finance"."payments"."kind" = 'reversal') = ("finance"."payments"."reverses_payment_id" is not null)),
  CONSTRAINT "payments_method_check" CHECK (("finance"."payments"."kind" = 'reversal' and "finance"."payments"."method" is null) or "finance"."payments"."method" in ('check', 'bank_transfer', 'card', 'cash', 'other')),
  CONSTRAINT "payments_reversal_note" CHECK ("finance"."payments"."kind" <> 'reversal' or "finance"."payments"."note" is not null),
  CONSTRAINT "payments_amount_check" CHECK ("finance"."payments"."amount" > 0),
  CONSTRAINT "payments_currency_check" CHECK ("finance"."payments"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "payments_reference_length" CHECK ("finance"."payments"."transaction_reference" is null or char_length("finance"."payments"."transaction_reference") between 1 and 100),
  CONSTRAINT "payments_note_length" CHECK ("finance"."payments"."note" is null or char_length("finance"."payments"."note") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "finance"."credit_allocations" ADD CONSTRAINT "credit_allocations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."credit_allocations" ADD CONSTRAINT "credit_allocations_credit_fk" FOREIGN KEY ("organization_id","credit_note_id") REFERENCES "finance"."credit_notes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."credit_allocations" ADD CONSTRAINT "credit_allocations_invoice_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "finance"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."credit_notes" ADD CONSTRAINT "credit_notes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."credit_notes" ADD CONSTRAINT "credit_notes_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."credit_notes" ADD CONSTRAINT "credit_notes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."credit_notes" ADD CONSTRAINT "credit_notes_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."credit_notes" ADD CONSTRAINT "credit_notes_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."payment_allocations" ADD CONSTRAINT "payment_allocations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."payment_allocations" ADD CONSTRAINT "payment_allocations_payment_fk" FOREIGN KEY ("organization_id","payment_id") REFERENCES "finance"."payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."payment_allocations" ADD CONSTRAINT "payment_allocations_invoice_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "finance"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."payments" ADD CONSTRAINT "payments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."payments" ADD CONSTRAINT "payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."payments" ADD CONSTRAINT "payments_reverses_fk" FOREIGN KEY ("organization_id","reverses_payment_id") REFERENCES "finance"."payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."payments" ADD CONSTRAINT "payments_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."payments" ADD CONSTRAINT "payments_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_allocations_invoice_idx" ON "finance"."credit_allocations" USING btree ("organization_id","invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_notes_contractor_number_idx" ON "finance"."credit_notes" USING btree ("organization_id","contractor_id",lower("external_reference")) WHERE "finance"."credit_notes"."voided_at" is null;--> statement-breakpoint
CREATE INDEX "payment_allocations_invoice_idx" ON "finance"."payment_allocations" USING btree ("organization_id","invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_reversal_idx" ON "finance"."payments" USING btree ("organization_id","reverses_payment_id") WHERE "finance"."payments"."reverses_payment_id" is not null;--> statement-breakpoint
CREATE INDEX "payments_property_idx" ON "finance"."payments" USING btree ("organization_id","property_id","paid_on");--> statement-breakpoint
CREATE INDEX "payments_contractor_idx" ON "finance"."payments" USING btree ("organization_id","contractor_id","paid_on");