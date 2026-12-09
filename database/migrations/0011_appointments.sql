CREATE TABLE "maintenance"."appointment_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "appointment_id" uuid NOT NULL,
  "event_type" text NOT NULL,
  "body" text,
  "starts_at" timestamp with time zone,
  "ends_at" timestamp with time zone,
  "actor_user_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "appointment_events_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "appointment_events_type_check" CHECK ("maintenance"."appointment_events"."event_type" in ('scheduled', 'rescheduled', 'confirmed', 'reschedule_requested', 'completed', 'missed', 'cancelled')),
  CONSTRAINT "appointment_events_body_length" CHECK ("maintenance"."appointment_events"."body" is null or char_length("maintenance"."appointment_events"."body") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "maintenance"."appointments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "work_order_id" uuid NOT NULL,
  "contractor_id" uuid NOT NULL,
  "starts_at" timestamp with time zone NOT NULL,
  "ends_at" timestamp with time zone NOT NULL,
  "status" text DEFAULT 'scheduled' NOT NULL,
  "tenant_response" text DEFAULT 'pending' NOT NULL,
  "responded_at" timestamp with time zone,
  "responded_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "appointments_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "appointments_status_check" CHECK ("maintenance"."appointments"."status" in ('scheduled', 'completed', 'missed', 'cancelled')),
  CONSTRAINT "appointments_response_check" CHECK ("maintenance"."appointments"."tenant_response" in ('pending', 'confirmed', 'reschedule_requested')),
  CONSTRAINT "appointments_window_check" CHECK ("maintenance"."appointments"."ends_at" > "maintenance"."appointments"."starts_at" and "maintenance"."appointments"."ends_at" - "maintenance"."appointments"."starts_at" <= interval '24 hours')
);
--> statement-breakpoint
ALTER TABLE "maintenance"."appointment_events" ADD CONSTRAINT "appointment_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."appointment_events" ADD CONSTRAINT "appointment_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."appointment_events" ADD CONSTRAINT "appointment_events_appointment_fk" FOREIGN KEY ("organization_id","appointment_id") REFERENCES "maintenance"."appointments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD CONSTRAINT "appointments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD CONSTRAINT "appointments_responded_by_users_id_fk" FOREIGN KEY ("responded_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD CONSTRAINT "appointments_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD CONSTRAINT "appointments_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD CONSTRAINT "appointments_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD CONSTRAINT "appointments_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointment_events_appointment_idx" ON "maintenance"."appointment_events" USING btree ("organization_id","appointment_id","created_at");--> statement-breakpoint
CREATE INDEX "appointments_org_start_idx" ON "maintenance"."appointments" USING btree ("organization_id","starts_at");--> statement-breakpoint
CREATE INDEX "appointments_work_order_idx" ON "maintenance"."appointments" USING btree ("organization_id","work_order_id");--> statement-breakpoint
CREATE INDEX "appointments_contractor_idx" ON "maintenance"."appointments" USING btree ("organization_id","contractor_id","starts_at");