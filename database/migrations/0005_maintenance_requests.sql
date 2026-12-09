CREATE SCHEMA "maintenance";
--> statement-breakpoint
CREATE TABLE "maintenance"."request_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "request_id" uuid NOT NULL,
  "event_type" text NOT NULL,
  "visibility" text NOT NULL,
  "body" text,
  "from_value" text,
  "to_value" text,
  "actor_user_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "request_events_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "request_events_type_check" CHECK ("maintenance"."request_events"."event_type" in ('created', 'status_changed', 'priority_changed', 'comment', 'updated')),
  CONSTRAINT "request_events_visibility_check" CHECK ("maintenance"."request_events"."visibility" in ('shared', 'internal')),
  CONSTRAINT "request_events_body_length" CHECK ("maintenance"."request_events"."body" is null or char_length("maintenance"."request_events"."body") <= 4000)
);
--> statement-breakpoint
CREATE TABLE "maintenance"."requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "reference" text NOT NULL,
  "property_id" uuid NOT NULL,
  "unit_id" uuid,
  "occupancy_id" uuid,
  "reporter_user_id" uuid,
  "reporter_party_id" uuid,
  "source" text NOT NULL,
  "category" text NOT NULL,
  "title" text NOT NULL,
  "description" text NOT NULL,
  "reported_priority" text NOT NULL,
  "priority" text NOT NULL,
  "status" text DEFAULT 'submitted' NOT NULL,
  "entry_permitted" boolean DEFAULT false NOT NULL,
  "pets_present" boolean DEFAULT false NOT NULL,
  "preferred_times" text,
  "triaged_at" timestamp with time zone,
  "triaged_by" uuid,
  "completed_at" timestamp with time zone,
  "closed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "requests_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "requests_org_reference_key" UNIQUE("organization_id","reference"),
  CONSTRAINT "requests_category_check" CHECK ("maintenance"."requests"."category" in ('plumbing', 'electrical', 'heating_cooling', 'appliances', 'doors_windows', 'locks_keys', 'pest_control', 'roofing', 'flooring', 'walls_ceilings', 'exterior', 'landscaping', 'snow_removal', 'cleaning', 'fire_safety', 'other')),
  CONSTRAINT "requests_reported_priority_check" CHECK ("maintenance"."requests"."reported_priority" in ('low', 'normal', 'urgent', 'emergency')),
  CONSTRAINT "requests_priority_check" CHECK ("maintenance"."requests"."priority" in ('low', 'normal', 'urgent', 'emergency')),
  CONSTRAINT "requests_status_check" CHECK ("maintenance"."requests"."status" in ('submitted', 'reviewing', 'in_progress', 'on_hold', 'completed', 'closed', 'cancelled', 'declined')),
  CONSTRAINT "requests_source_check" CHECK ("maintenance"."requests"."source" in ('tenant_portal', 'phone', 'email', 'inspection', 'preventive', 'staff')),
  CONSTRAINT "requests_title_length" CHECK (char_length(btrim("maintenance"."requests"."title")) between 1 and 120),
  CONSTRAINT "requests_description_length" CHECK (char_length(btrim("maintenance"."requests"."description")) between 1 and 4000),
  CONSTRAINT "requests_preferred_times_length" CHECK ("maintenance"."requests"."preferred_times" is null or char_length("maintenance"."requests"."preferred_times") <= 500),
  CONSTRAINT "requests_occupancy_needs_unit" CHECK ("maintenance"."requests"."occupancy_id" is null or "maintenance"."requests"."unit_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "maintenance"."request_events" ADD CONSTRAINT "request_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."request_events" ADD CONSTRAINT "request_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."request_events" ADD CONSTRAINT "request_events_request_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "maintenance"."requests"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."requests" ADD CONSTRAINT "requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."requests" ADD CONSTRAINT "requests_reporter_user_id_users_id_fk" FOREIGN KEY ("reporter_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."requests" ADD CONSTRAINT "requests_triaged_by_users_id_fk" FOREIGN KEY ("triaged_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."requests" ADD CONSTRAINT "requests_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."requests" ADD CONSTRAINT "requests_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."requests" ADD CONSTRAINT "requests_occupancy_fk" FOREIGN KEY ("organization_id","occupancy_id") REFERENCES "portfolio"."occupancies"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."requests" ADD CONSTRAINT "requests_reporter_party_fk" FOREIGN KEY ("organization_id","reporter_party_id") REFERENCES "identity"."parties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."requests" ADD CONSTRAINT "requests_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."requests" ADD CONSTRAINT "requests_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "request_events_request_idx" ON "maintenance"."request_events" USING btree ("organization_id","request_id","created_at");--> statement-breakpoint
CREATE INDEX "requests_org_status_idx" ON "maintenance"."requests" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE INDEX "requests_property_idx" ON "maintenance"."requests" USING btree ("organization_id","property_id","created_at");--> statement-breakpoint
CREATE INDEX "requests_unit_idx" ON "maintenance"."requests" USING btree ("organization_id","unit_id","category");--> statement-breakpoint
CREATE INDEX "requests_occupancy_idx" ON "maintenance"."requests" USING btree ("organization_id","occupancy_id");