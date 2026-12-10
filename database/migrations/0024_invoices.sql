CREATE TABLE "finance"."invoice_allocations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "invoice_id" uuid NOT NULL,
  "work_order_id" uuid NOT NULL,
  "amount" numeric(12, 2) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "invoice_allocations_work_order_key" UNIQUE("organization_id","invoice_id","work_order_id"),
  CONSTRAINT "invoice_allocations_amount_check" CHECK ("finance"."invoice_allocations"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance"."invoice_line_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "invoice_id" uuid NOT NULL,
  "line_number" integer NOT NULL,
  "kind" text NOT NULL,
  "description" text NOT NULL,
  "quantity" numeric(10, 2) NOT NULL,
  "unit_price" numeric(12, 2) NOT NULL,
  "amount" numeric(12, 2) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "invoice_line_items_number_key" UNIQUE("organization_id","invoice_id","line_number"),
  CONSTRAINT "invoice_line_items_number_check" CHECK ("finance"."invoice_line_items"."line_number" > 0),
  CONSTRAINT "invoice_line_items_kind_check" CHECK ("finance"."invoice_line_items"."kind" in ('labour', 'materials', 'equipment', 'travel', 'other')),
  CONSTRAINT "invoice_line_items_description_length" CHECK (char_length("finance"."invoice_line_items"."description") between 1 and 500),
  CONSTRAINT "invoice_line_items_amount_check" CHECK ("finance"."invoice_line_items"."quantity" > 0 and "finance"."invoice_line_items"."unit_price" >= 0 and "finance"."invoice_line_items"."amount" = round("finance"."invoice_line_items"."quantity" * "finance"."invoice_line_items"."unit_price", 2))
);
--> statement-breakpoint
CREATE TABLE "finance"."invoice_verifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "invoice_id" uuid NOT NULL,
  "outcome" text NOT NULL,
  "checks" jsonb NOT NULL,
  "note" text,
  "actor_user_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "invoice_verifications_outcome_check" CHECK ("finance"."invoice_verifications"."outcome" in ('verified', 'disputed', 'voided')),
  CONSTRAINT "invoice_verifications_note_check" CHECK ("finance"."invoice_verifications"."outcome" = 'verified' or "finance"."invoice_verifications"."note" is not null),
  CONSTRAINT "invoice_verifications_note_length" CHECK ("finance"."invoice_verifications"."note" is null or char_length("finance"."invoice_verifications"."note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "finance"."invoices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "reference" text NOT NULL,
  "property_id" uuid NOT NULL,
  "contractor_id" uuid NOT NULL,
  "external_reference" text NOT NULL,
  "invoice_date" date NOT NULL,
  "due_on" date,
  "received_on" date NOT NULL,
  "currency" text NOT NULL,
  "subtotal" numeric(12, 2) NOT NULL,
  "tax" numeric(12, 2) DEFAULT '0' NOT NULL,
  "total" numeric(12, 2) NOT NULL,
  "status" text DEFAULT 'received' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "invoices_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "invoices_org_reference_key" UNIQUE("organization_id","reference"),
  CONSTRAINT "invoices_external_reference_length" CHECK (char_length("finance"."invoices"."external_reference") between 1 and 100),
  CONSTRAINT "invoices_currency_check" CHECK ("finance"."invoices"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "invoices_amounts_check" CHECK ("finance"."invoices"."subtotal" >= 0 and "finance"."invoices"."tax" >= 0 and "finance"."invoices"."total" = "finance"."invoices"."subtotal" + "finance"."invoices"."tax" and "finance"."invoices"."total" > 0),
  CONSTRAINT "invoices_due_check" CHECK ("finance"."invoices"."due_on" is null or "finance"."invoices"."due_on" >= "finance"."invoices"."invoice_date"),
  CONSTRAINT "invoices_status_check" CHECK ("finance"."invoices"."status" in ('received', 'verified', 'disputed', 'voided'))
);
--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_events" DROP CONSTRAINT "work_order_events_type_check";--> statement-breakpoint
ALTER TABLE "messaging"."notifications" DROP CONSTRAINT "notifications_resource_check";--> statement-breakpoint
ALTER TABLE "finance"."invoice_allocations" ADD CONSTRAINT "invoice_allocations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoice_allocations" ADD CONSTRAINT "invoice_allocations_invoice_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "finance"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoice_allocations" ADD CONSTRAINT "invoice_allocations_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoice_line_items" ADD CONSTRAINT "invoice_line_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoice_line_items" ADD CONSTRAINT "invoice_line_items_invoice_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "finance"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoice_verifications" ADD CONSTRAINT "invoice_verifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoice_verifications" ADD CONSTRAINT "invoice_verifications_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoice_verifications" ADD CONSTRAINT "invoice_verifications_invoice_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "finance"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoices" ADD CONSTRAINT "invoices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoices" ADD CONSTRAINT "invoices_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."invoices" ADD CONSTRAINT "invoices_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_allocations_work_order_idx" ON "finance"."invoice_allocations" USING btree ("organization_id","work_order_id");--> statement-breakpoint
CREATE INDEX "invoice_verifications_invoice_idx" ON "finance"."invoice_verifications" USING btree ("organization_id","invoice_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_contractor_number_idx" ON "finance"."invoices" USING btree ("organization_id","contractor_id",lower("external_reference")) WHERE "finance"."invoices"."status" <> 'voided';--> statement-breakpoint
CREATE INDEX "invoices_status_idx" ON "finance"."invoices" USING btree ("organization_id","status","due_on");--> statement-breakpoint
CREATE INDEX "invoices_property_idx" ON "finance"."invoices" USING btree ("organization_id","property_id","invoice_date");--> statement-breakpoint
CREATE INDEX "invoices_contractor_idx" ON "finance"."invoices" USING btree ("organization_id","contractor_id","invoice_date");--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_events" ADD CONSTRAINT "work_order_events_type_check" CHECK ("maintenance"."work_order_events"."event_type" in ('created', 'status_changed', 'priority_changed', 'assigned', 'request_linked', 'note', 'updated', 'quote_requested', 'quote_received', 'quote_selected', 'quote_declined', 'authorized', 'approval_requested', 'approval_approved', 'approval_declined', 'approval_info_requested', 'approval_withdrawn', 'change_order_added', 'invoice_recorded'));--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_resource_check" CHECK ("messaging"."notifications"."resource_type" in ('maintenance_request', 'work_order', 'approval_request', 'invoice'));