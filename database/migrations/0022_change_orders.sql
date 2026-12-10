CREATE TABLE "finance"."change_orders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "work_order_id" uuid NOT NULL,
  "number" integer NOT NULL,
  "scope" text NOT NULL,
  "amount" numeric(12, 2) NOT NULL,
  "currency" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "requested_by" uuid,
  "decided_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "change_orders_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "change_orders_number_key" UNIQUE("organization_id","work_order_id","number"),
  CONSTRAINT "change_orders_number_check" CHECK ("finance"."change_orders"."number" > 0),
  CONSTRAINT "change_orders_scope_length" CHECK (char_length("finance"."change_orders"."scope") between 1 and 4000),
  CONSTRAINT "change_orders_amount_check" CHECK ("finance"."change_orders"."amount" > 0),
  CONSTRAINT "change_orders_currency_check" CHECK ("finance"."change_orders"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "change_orders_status_check" CHECK ("finance"."change_orders"."status" in ('pending', 'approved', 'declined', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_events" DROP CONSTRAINT "work_order_events_type_check";--> statement-breakpoint
ALTER TABLE "finance"."approval_requests" ADD COLUMN "change_order_id" uuid;--> statement-breakpoint
ALTER TABLE "finance"."work_authorizations" ADD COLUMN "change_order_id" uuid;--> statement-breakpoint
ALTER TABLE "finance"."change_orders" ADD CONSTRAINT "change_orders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."change_orders" ADD CONSTRAINT "change_orders_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."change_orders" ADD CONSTRAINT "change_orders_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_requests" ADD CONSTRAINT "approval_requests_change_order_fk" FOREIGN KEY ("organization_id","change_order_id") REFERENCES "finance"."change_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."work_authorizations" ADD CONSTRAINT "work_authorizations_change_order_fk" FOREIGN KEY ("organization_id","change_order_id") REFERENCES "finance"."change_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_requests" ADD CONSTRAINT "approval_requests_change_or_quote" CHECK ("finance"."approval_requests"."change_order_id" is null or "finance"."approval_requests"."quote_id" is null);--> statement-breakpoint
ALTER TABLE "finance"."work_authorizations" ADD CONSTRAINT "work_authorizations_change_or_quote" CHECK ("finance"."work_authorizations"."change_order_id" is null or "finance"."work_authorizations"."quote_id" is null);--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_events" ADD CONSTRAINT "work_order_events_type_check" CHECK ("maintenance"."work_order_events"."event_type" in ('created', 'status_changed', 'priority_changed', 'assigned', 'request_linked', 'note', 'updated', 'quote_requested', 'quote_received', 'quote_selected', 'quote_declined', 'authorized', 'approval_requested', 'approval_approved', 'approval_declined', 'approval_info_requested', 'approval_withdrawn', 'change_order_added'));