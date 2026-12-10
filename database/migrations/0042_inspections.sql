CREATE SCHEMA "inspections";
--> statement-breakpoint
CREATE TABLE "inspections"."results" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "inspection_id" uuid NOT NULL,
  "position" smallint NOT NULL,
  "section" text,
  "label" text NOT NULL,
  "result" text DEFAULT 'pending' NOT NULL,
  "condition" text,
  "note" text,
  "action" text,
  "due_on" date,
  "request_id" uuid,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" uuid,
  CONSTRAINT "results_position_key" UNIQUE("inspection_id","position"),
  CONSTRAINT "results_request_key" UNIQUE("request_id"),
  CONSTRAINT "results_value_check" CHECK ("inspections"."results"."result" in ('pending', 'pass', 'issue', 'na')),
  CONSTRAINT "results_condition_check" CHECK ("inspections"."results"."condition" is null or "inspections"."results"."condition" in ('good', 'fair', 'poor', 'damaged')),
  CONSTRAINT "results_lengths" CHECK (char_length(btrim("inspections"."results"."label")) between 1 and 200 and coalesce(char_length("inspections"."results"."section"), 0) <= 80
      and coalesce(char_length("inspections"."results"."note"), 0) <= 2000 and coalesce(char_length("inspections"."results"."action"), 0) <= 2000),
  CONSTRAINT "results_request_issue" CHECK ("inspections"."results"."request_id" is null or "inspections"."results"."result" = 'issue')
);
--> statement-breakpoint
CREATE TABLE "inspections"."template_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "version_id" uuid NOT NULL,
  "position" smallint NOT NULL,
  "section" text,
  "label" text NOT NULL,
  CONSTRAINT "template_items_position_key" UNIQUE("version_id","position"),
  CONSTRAINT "template_items_position_check" CHECK ("inspections"."template_items"."position" between 1 and 200),
  CONSTRAINT "template_items_lengths" CHECK (char_length(btrim("inspections"."template_items"."label")) between 1 and 200 and coalesce(char_length("inspections"."template_items"."section"), 0) <= 80)
);
--> statement-breakpoint
CREATE TABLE "inspections"."template_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "template_id" uuid NOT NULL,
  "version" smallint NOT NULL,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "template_versions_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "template_versions_number_key" UNIQUE("template_id","version"),
  CONSTRAINT "template_versions_version_check" CHECK ("inspections"."template_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "inspections"."templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "name" text NOT NULL,
  "inspection_type" text NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "current_version" smallint DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "templates_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "templates_name_length" CHECK (char_length(btrim("inspections"."templates"."name")) between 1 and 120),
  CONSTRAINT "templates_type_check" CHECK ("inspections"."templates"."inspection_type" in ('move_in', 'move_out', 'routine', 'safety', 'annual', 'post_repair', 'pre_rental', 'common_area', 'custom')),
  CONSTRAINT "templates_status_check" CHECK ("inspections"."templates"."status" in ('active', 'archived')),
  CONSTRAINT "templates_version_check" CHECK ("inspections"."templates"."current_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "inspections"."inspections" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "reference" text NOT NULL,
  "template_version_id" uuid NOT NULL,
  "name" text NOT NULL,
  "inspection_type" text NOT NULL,
  "property_id" uuid NOT NULL,
  "unit_id" uuid,
  "occupancy_id" uuid,
  "scheduled_on" date NOT NULL,
  "status" text DEFAULT 'scheduled' NOT NULL,
  "inspector_user_id" uuid,
  "started_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "overall_condition" text,
  "summary" text,
  "tenant_response" text,
  "tenant_comment" text,
  "responded_at" timestamp with time zone,
  "responded_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "inspections_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "inspections_org_reference_key" UNIQUE("organization_id","reference"),
  CONSTRAINT "inspections_name_length" CHECK (char_length(btrim("inspections"."inspections"."name")) between 1 and 120),
  CONSTRAINT "inspections_type_check" CHECK ("inspections"."inspections"."inspection_type" in ('move_in', 'move_out', 'routine', 'safety', 'annual', 'post_repair', 'pre_rental', 'common_area', 'custom')),
  CONSTRAINT "inspections_status_check" CHECK ("inspections"."inspections"."status" in ('scheduled', 'in_progress', 'completed', 'cancelled')),
  CONSTRAINT "inspections_condition_check" CHECK ("inspections"."inspections"."overall_condition" is null or "inspections"."inspections"."overall_condition" in ('excellent', 'good', 'fair', 'poor')),
  CONSTRAINT "inspections_response_check" CHECK ("inspections"."inspections"."tenant_response" is null or "inspections"."inspections"."tenant_response" in ('agreed', 'disagreed')),
  CONSTRAINT "inspections_completed_check" CHECK (("inspections"."inspections"."status" = 'completed') = ("inspections"."inspections"."completed_at" is not null)),
  CONSTRAINT "inspections_response_pair" CHECK (("inspections"."inspections"."tenant_response" is null) = ("inspections"."inspections"."responded_at" is null)),
  CONSTRAINT "inspections_occupancy_unit" CHECK ("inspections"."inspections"."occupancy_id" is null or "inspections"."inspections"."unit_id" is not null),
  CONSTRAINT "inspections_text_lengths" CHECK (coalesce(char_length("inspections"."inspections"."summary"), 0) <= 4000 and coalesce(char_length("inspections"."inspections"."tenant_comment"), 0) <= 2000)
);
--> statement-breakpoint
ALTER TABLE "messaging"."notifications" DROP CONSTRAINT "notifications_resource_check";--> statement-breakpoint
ALTER TABLE "inspections"."results" ADD CONSTRAINT "results_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."results" ADD CONSTRAINT "results_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."results" ADD CONSTRAINT "results_inspection_fk" FOREIGN KEY ("organization_id","inspection_id") REFERENCES "inspections"."inspections"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."results" ADD CONSTRAINT "results_request_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "maintenance"."requests"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."template_items" ADD CONSTRAINT "template_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."template_items" ADD CONSTRAINT "template_items_version_fk" FOREIGN KEY ("organization_id","version_id") REFERENCES "inspections"."template_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."template_versions" ADD CONSTRAINT "template_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."template_versions" ADD CONSTRAINT "template_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."template_versions" ADD CONSTRAINT "template_versions_template_fk" FOREIGN KEY ("organization_id","template_id") REFERENCES "inspections"."templates"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."templates" ADD CONSTRAINT "templates_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."templates" ADD CONSTRAINT "templates_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."templates" ADD CONSTRAINT "templates_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."inspections" ADD CONSTRAINT "inspections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."inspections" ADD CONSTRAINT "inspections_inspector_user_id_users_id_fk" FOREIGN KEY ("inspector_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."inspections" ADD CONSTRAINT "inspections_responded_by_users_id_fk" FOREIGN KEY ("responded_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."inspections" ADD CONSTRAINT "inspections_version_fk" FOREIGN KEY ("organization_id","template_version_id") REFERENCES "inspections"."template_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."inspections" ADD CONSTRAINT "inspections_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."inspections" ADD CONSTRAINT "inspections_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."inspections" ADD CONSTRAINT "inspections_occupancy_fk" FOREIGN KEY ("organization_id","occupancy_id") REFERENCES "portfolio"."occupancies"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."inspections" ADD CONSTRAINT "inspections_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."inspections" ADD CONSTRAINT "inspections_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inspections_property_idx" ON "inspections"."inspections" USING btree ("organization_id","property_id","status","scheduled_on");--> statement-breakpoint
CREATE INDEX "inspections_unit_idx" ON "inspections"."inspections" USING btree ("organization_id","unit_id","inspection_type");--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_resource_check" CHECK ("messaging"."notifications"."resource_type" in ('maintenance_request', 'work_order', 'approval_request', 'invoice', 'conversation', 'communication_log', 'service_schedule', 'asset', 'inspection'));