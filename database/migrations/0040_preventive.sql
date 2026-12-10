CREATE SCHEMA "preventive";
--> statement-breakpoint
CREATE TABLE "preventive"."service_occurrences" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "schedule_id" uuid NOT NULL,
  "due_on" date NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "work_order_id" uuid,
  "closed_on" date,
  "note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" uuid,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" uuid,
  CONSTRAINT "service_occurrences_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "service_occurrences_schedule_due_key" UNIQUE("schedule_id","due_on"),
  CONSTRAINT "service_occurrences_work_order_key" UNIQUE("work_order_id"),
  CONSTRAINT "service_occurrences_status_check" CHECK ("preventive"."service_occurrences"."status" in ('open', 'work_order', 'done', 'skipped')),
  CONSTRAINT "service_occurrences_work_order_check" CHECK ("preventive"."service_occurrences"."status" <> 'work_order' or "preventive"."service_occurrences"."work_order_id" is not null),
  CONSTRAINT "service_occurrences_closed_check" CHECK (("preventive"."service_occurrences"."status" in ('done', 'skipped')) = ("preventive"."service_occurrences"."closed_on" is not null)),
  CONSTRAINT "service_occurrences_note_length" CHECK ("preventive"."service_occurrences"."note" is null or char_length("preventive"."service_occurrences"."note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "preventive"."service_schedules" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "property_id" uuid NOT NULL,
  "unit_id" uuid,
  "asset_id" uuid,
  "name" text NOT NULL,
  "category" text NOT NULL,
  "priority" text DEFAULT 'normal' NOT NULL,
  "checklist" text,
  "recurrence" text NOT NULL,
  "interval_count" smallint DEFAULT 1 NOT NULL,
  "interval_unit" text DEFAULT 'year' NOT NULL,
  "season_months" smallint[],
  "starts_on" date NOT NULL,
  "ends_on" date,
  "lead_days" smallint DEFAULT 14 NOT NULL,
  "contractor_id" uuid,
  "estimate" numeric(12, 2),
  "currency" text NOT NULL,
  "auto_work_order" boolean DEFAULT false NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "service_schedules_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "service_schedules_name_length" CHECK (char_length(btrim("preventive"."service_schedules"."name")) between 1 and 120),
  CONSTRAINT "service_schedules_checklist_length" CHECK ("preventive"."service_schedules"."checklist" is null or char_length("preventive"."service_schedules"."checklist") <= 4000),
  CONSTRAINT "service_schedules_category_check" CHECK ("preventive"."service_schedules"."category" in ('plumbing', 'electrical', 'heating_cooling', 'appliances', 'doors_windows', 'locks_keys', 'pest_control', 'roofing', 'flooring', 'walls_ceilings', 'exterior', 'landscaping', 'snow_removal', 'cleaning', 'fire_safety', 'other')),
  CONSTRAINT "service_schedules_priority_check" CHECK ("preventive"."service_schedules"."priority" in ('low', 'normal', 'urgent', 'emergency')),
  CONSTRAINT "service_schedules_recurrence_check" CHECK ("preventive"."service_schedules"."recurrence" in ('interval', 'seasonal', 'after_completion')),
  CONSTRAINT "service_schedules_unit_check" CHECK ("preventive"."service_schedules"."interval_unit" in ('day', 'week', 'month', 'year')),
  CONSTRAINT "service_schedules_interval_check" CHECK ("preventive"."service_schedules"."interval_count" between 1 and 120),
  CONSTRAINT "service_schedules_season_check" CHECK (("preventive"."service_schedules"."recurrence" = 'seasonal') = ("preventive"."service_schedules"."season_months" is not null)
        and ("preventive"."service_schedules"."season_months" is null or (cardinality("preventive"."service_schedules"."season_months") between 1 and 12 and "preventive"."service_schedules"."season_months" <@ array[1,2,3,4,5,6,7,8,9,10,11,12]::smallint[]))),
  CONSTRAINT "service_schedules_dates_check" CHECK ("preventive"."service_schedules"."ends_on" is null or "preventive"."service_schedules"."ends_on" >= "preventive"."service_schedules"."starts_on"),
  CONSTRAINT "service_schedules_lead_check" CHECK ("preventive"."service_schedules"."lead_days" between 0 and 90),
  CONSTRAINT "service_schedules_estimate_check" CHECK ("preventive"."service_schedules"."estimate" is null or "preventive"."service_schedules"."estimate" >= 0),
  CONSTRAINT "service_schedules_currency_check" CHECK ("preventive"."service_schedules"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "service_schedules_status_check" CHECK ("preventive"."service_schedules"."status" in ('active', 'paused', 'ended'))
);
--> statement-breakpoint
ALTER TABLE "automation"."reminders" DROP CONSTRAINT "reminders_rule_check";--> statement-breakpoint
ALTER TABLE "automation"."rule_settings" DROP CONSTRAINT "rule_settings_rule_check";--> statement-breakpoint
ALTER TABLE "messaging"."notifications" DROP CONSTRAINT "notifications_resource_check";--> statement-breakpoint
ALTER TABLE "preventive"."service_occurrences" ADD CONSTRAINT "service_occurrences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_occurrences" ADD CONSTRAINT "service_occurrences_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_occurrences" ADD CONSTRAINT "service_occurrences_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_occurrences" ADD CONSTRAINT "service_occurrences_schedule_fk" FOREIGN KEY ("organization_id","schedule_id") REFERENCES "preventive"."service_schedules"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_occurrences" ADD CONSTRAINT "service_occurrences_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_schedules" ADD CONSTRAINT "service_schedules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_schedules" ADD CONSTRAINT "service_schedules_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_schedules" ADD CONSTRAINT "service_schedules_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_schedules" ADD CONSTRAINT "service_schedules_asset_fk" FOREIGN KEY ("organization_id","asset_id") REFERENCES "assets"."assets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_schedules" ADD CONSTRAINT "service_schedules_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_schedules" ADD CONSTRAINT "service_schedules_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preventive"."service_schedules" ADD CONSTRAINT "service_schedules_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_occurrences_due_idx" ON "preventive"."service_occurrences" USING btree ("organization_id","status","due_on");--> statement-breakpoint
CREATE INDEX "service_schedules_property_idx" ON "preventive"."service_schedules" USING btree ("organization_id","property_id","status");--> statement-breakpoint
CREATE INDEX "service_schedules_asset_idx" ON "preventive"."service_schedules" USING btree ("organization_id","asset_id");--> statement-breakpoint
ALTER TABLE "automation"."reminders" ADD CONSTRAINT "reminders_rule_check" CHECK ("automation"."reminders"."rule" in ('unreviewed_requests', 'overdue_work_orders', 'overdue_quotes', 'pending_approvals', 'overdue_invoices', 'follow_ups', 'visit_reminders', 'service_due', 'warranties_expiring'));--> statement-breakpoint
ALTER TABLE "automation"."rule_settings" ADD CONSTRAINT "rule_settings_rule_check" CHECK ("automation"."rule_settings"."rule" in ('unreviewed_requests', 'overdue_work_orders', 'overdue_quotes', 'pending_approvals', 'overdue_invoices', 'follow_ups', 'visit_reminders', 'service_due', 'warranties_expiring'));--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_resource_check" CHECK ("messaging"."notifications"."resource_type" in ('maintenance_request', 'work_order', 'approval_request', 'invoice', 'conversation', 'communication_log', 'service_schedule', 'asset'));