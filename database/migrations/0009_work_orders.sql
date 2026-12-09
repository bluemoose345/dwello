CREATE TABLE "maintenance"."work_order_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "work_order_id" uuid NOT NULL,
  "event_type" text NOT NULL,
  "body" text,
  "from_value" text,
  "to_value" text,
  "actor_user_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "work_order_events_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "work_order_events_type_check" CHECK ("maintenance"."work_order_events"."event_type" in ('created', 'status_changed', 'priority_changed', 'assigned', 'request_linked', 'note', 'updated')),
  CONSTRAINT "work_order_events_body_length" CHECK ("maintenance"."work_order_events"."body" is null or char_length("maintenance"."work_order_events"."body") <= 4000),
  CONSTRAINT "work_order_events_value_length" CHECK (coalesce(char_length("maintenance"."work_order_events"."from_value"), 0) <= 200 and coalesce(char_length("maintenance"."work_order_events"."to_value"), 0) <= 200)
);
--> statement-breakpoint
CREATE TABLE "maintenance"."work_order_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "work_order_id" uuid NOT NULL,
  "request_id" uuid NOT NULL,
  "linked_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "work_order_requests_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "work_order_requests_pair_key" UNIQUE("organization_id","work_order_id","request_id")
);
--> statement-breakpoint
CREATE TABLE "maintenance"."work_orders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "reference" text NOT NULL,
  "property_id" uuid NOT NULL,
  "unit_id" uuid,
  "category" text NOT NULL,
  "title" text NOT NULL,
  "description" text NOT NULL,
  "priority" text NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "contractor_id" uuid,
  "contractor_contact_id" uuid,
  "target_date" date,
  "access_notes" text,
  "authorized_at" timestamp with time zone,
  "authorized_by" uuid,
  "completed_at" timestamp with time zone,
  "verified_at" timestamp with time zone,
  "verified_by" uuid,
  "closed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "work_orders_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "work_orders_org_reference_key" UNIQUE("organization_id","reference"),
  CONSTRAINT "work_orders_category_check" CHECK ("maintenance"."work_orders"."category" in ('plumbing', 'electrical', 'heating_cooling', 'appliances', 'doors_windows', 'locks_keys', 'pest_control', 'roofing', 'flooring', 'walls_ceilings', 'exterior', 'landscaping', 'snow_removal', 'cleaning', 'fire_safety', 'other')),
  CONSTRAINT "work_orders_priority_check" CHECK ("maintenance"."work_orders"."priority" in ('low', 'normal', 'urgent', 'emergency')),
  CONSTRAINT "work_orders_status_check" CHECK ("maintenance"."work_orders"."status" in ('draft', 'awaiting_quote', 'awaiting_authorization', 'authorized', 'assigned', 'scheduled', 'in_progress', 'completed', 'verified', 'closed', 'on_hold', 'cancelled', 'reopened')),
  CONSTRAINT "work_orders_title_length" CHECK (char_length(btrim("maintenance"."work_orders"."title")) between 1 and 120),
  CONSTRAINT "work_orders_description_length" CHECK (char_length(btrim("maintenance"."work_orders"."description")) between 1 and 4000),
  CONSTRAINT "work_orders_access_notes_length" CHECK ("maintenance"."work_orders"."access_notes" is null or char_length("maintenance"."work_orders"."access_notes") <= 1000),
  CONSTRAINT "work_orders_contact_needs_contractor" CHECK ("maintenance"."work_orders"."contractor_contact_id" is null or "maintenance"."work_orders"."contractor_id" is not null),
  CONSTRAINT "work_orders_assigned_has_contractor" CHECK ("maintenance"."work_orders"."status" not in ('assigned', 'scheduled', 'in_progress', 'completed', 'verified') or "maintenance"."work_orders"."contractor_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_events" ADD CONSTRAINT "work_order_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_events" ADD CONSTRAINT "work_order_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_events" ADD CONSTRAINT "work_order_events_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_requests" ADD CONSTRAINT "work_order_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_requests" ADD CONSTRAINT "work_order_requests_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_requests" ADD CONSTRAINT "work_order_requests_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_requests" ADD CONSTRAINT "work_order_requests_request_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "maintenance"."requests"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_authorized_by_users_id_fk" FOREIGN KEY ("authorized_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_contact_fk" FOREIGN KEY ("organization_id","contractor_contact_id") REFERENCES "contractors"."contacts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."work_orders" ADD CONSTRAINT "work_orders_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_order_events_work_order_idx" ON "maintenance"."work_order_events" USING btree ("organization_id","work_order_id","created_at");--> statement-breakpoint
CREATE INDEX "work_order_requests_request_idx" ON "maintenance"."work_order_requests" USING btree ("organization_id","request_id");--> statement-breakpoint
CREATE INDEX "work_orders_org_status_idx" ON "maintenance"."work_orders" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE INDEX "work_orders_property_idx" ON "maintenance"."work_orders" USING btree ("organization_id","property_id","created_at");--> statement-breakpoint
CREATE INDEX "work_orders_contractor_idx" ON "maintenance"."work_orders" USING btree ("organization_id","contractor_id");