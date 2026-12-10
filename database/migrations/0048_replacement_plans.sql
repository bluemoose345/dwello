CREATE TABLE "assets"."replacement_plans" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "asset_id" uuid NOT NULL,
  "planned_year" integer NOT NULL,
  "estimate" numeric(12, 2),
  "confidence" text NOT NULL,
  "note" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "replacement_plans_year_check" CHECK ("assets"."replacement_plans"."planned_year" between 2000 and 2200),
  CONSTRAINT "replacement_plans_estimate_check" CHECK ("assets"."replacement_plans"."estimate" is null or "assets"."replacement_plans"."estimate" >= 0),
  CONSTRAINT "replacement_plans_confidence_check" CHECK ("assets"."replacement_plans"."confidence" in ('high', 'medium', 'low')),
  CONSTRAINT "replacement_plans_note_length" CHECK ("assets"."replacement_plans"."note" is null or char_length("assets"."replacement_plans"."note") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "assets"."asset_events" DROP CONSTRAINT "asset_events_type_check";--> statement-breakpoint
ALTER TABLE "assets"."replacement_plans" ADD CONSTRAINT "replacement_plans_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."replacement_plans" ADD CONSTRAINT "replacement_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."replacement_plans" ADD CONSTRAINT "replacement_plans_asset_fk" FOREIGN KEY ("organization_id","asset_id") REFERENCES "assets"."assets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "replacement_plans_asset_idx" ON "assets"."replacement_plans" USING btree ("organization_id","asset_id","created_at");--> statement-breakpoint
ALTER TABLE "assets"."asset_events" ADD CONSTRAINT "asset_events_type_check" CHECK ("assets"."asset_events"."event_type" in ('created', 'updated', 'moved', 'condition_changed', 'status_changed', 'retired', 'warranty_added', 'claim_added', 'claim_updated', 'linked', 'unlinked', 'replacement_planned'));