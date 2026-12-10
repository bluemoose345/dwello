CREATE TABLE "messaging"."communication_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "property_id" uuid,
  "unit_id" uuid,
  "request_id" uuid,
  "work_order_id" uuid,
  "contractor_id" uuid,
  "contact_name" text NOT NULL,
  "channel" text NOT NULL,
  "direction" text NOT NULL,
  "occurred_at" timestamp with time zone NOT NULL,
  "summary" text NOT NULL,
  "outcome" text,
  "follow_up_on" date,
  "follow_up_user_id" uuid,
  "follow_up_done_at" timestamp with time zone,
  "follow_up_done_by" uuid,
  "created_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "communication_logs_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "communication_logs_channel_check" CHECK ("messaging"."communication_logs"."channel" in ('phone', 'email', 'sms', 'in_person', 'other')),
  CONSTRAINT "communication_logs_direction_check" CHECK ("messaging"."communication_logs"."direction" in ('inbound', 'outbound')),
  CONSTRAINT "communication_logs_contact_length" CHECK (char_length("messaging"."communication_logs"."contact_name") between 1 and 120),
  CONSTRAINT "communication_logs_summary_length" CHECK (char_length("messaging"."communication_logs"."summary") between 1 and 2000),
  CONSTRAINT "communication_logs_outcome_length" CHECK ("messaging"."communication_logs"."outcome" is null or char_length("messaging"."communication_logs"."outcome") between 1 and 500),
  CONSTRAINT "communication_logs_unit_property" CHECK ("messaging"."communication_logs"."unit_id" is null or "messaging"."communication_logs"."property_id" is not null),
  CONSTRAINT "communication_logs_assignee_date" CHECK ("messaging"."communication_logs"."follow_up_user_id" is null or "messaging"."communication_logs"."follow_up_on" is not null),
  CONSTRAINT "communication_logs_done" CHECK (("messaging"."communication_logs"."follow_up_done_at" is null) = ("messaging"."communication_logs"."follow_up_done_by" is null) and ("messaging"."communication_logs"."follow_up_done_at" is null or "messaging"."communication_logs"."follow_up_on" is not null))
);
--> statement-breakpoint
ALTER TABLE "messaging"."communication_logs" ADD CONSTRAINT "communication_logs_organization_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."communication_logs" ADD CONSTRAINT "communication_logs_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."communication_logs" ADD CONSTRAINT "communication_logs_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."communication_logs" ADD CONSTRAINT "communication_logs_request_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "maintenance"."requests"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."communication_logs" ADD CONSTRAINT "communication_logs_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."communication_logs" ADD CONSTRAINT "communication_logs_contractor_fk" FOREIGN KEY ("organization_id","contractor_id") REFERENCES "contractors"."contractors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."communication_logs" ADD CONSTRAINT "communication_logs_follow_up_user_fk" FOREIGN KEY ("follow_up_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."communication_logs" ADD CONSTRAINT "communication_logs_done_by_fk" FOREIGN KEY ("follow_up_done_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."communication_logs" ADD CONSTRAINT "communication_logs_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "communication_logs_property_idx" ON "messaging"."communication_logs" USING btree ("organization_id","property_id","occurred_at");--> statement-breakpoint
CREATE INDEX "communication_logs_work_order_idx" ON "messaging"."communication_logs" USING btree ("organization_id","work_order_id");--> statement-breakpoint
CREATE INDEX "communication_logs_request_idx" ON "messaging"."communication_logs" USING btree ("organization_id","request_id");--> statement-breakpoint
CREATE INDEX "communication_logs_follow_up_idx" ON "messaging"."communication_logs" USING btree ("organization_id","follow_up_on") WHERE "messaging"."communication_logs"."follow_up_on" is not null and "messaging"."communication_logs"."follow_up_done_at" is null;