CREATE TABLE "automation"."reminders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "rule" text NOT NULL,
  "resource_id" uuid NOT NULL,
  "due_key" text DEFAULT '' NOT NULL,
  "recipient_user_id" uuid NOT NULL,
  "label" text NOT NULL,
  "sent_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "reminders_once_key" UNIQUE("organization_id","rule","resource_id","due_key","recipient_user_id"),
  CONSTRAINT "reminders_rule_check" CHECK ("automation"."reminders"."rule" in ('unreviewed_requests', 'overdue_work_orders', 'overdue_quotes', 'pending_approvals', 'overdue_invoices', 'follow_ups', 'visit_reminders')),
  CONSTRAINT "reminders_label_length" CHECK (char_length("automation"."reminders"."label") between 1 and 120),
  CONSTRAINT "reminders_due_key_length" CHECK (char_length("automation"."reminders"."due_key") <= 40)
);
--> statement-breakpoint
CREATE TABLE "automation"."rule_settings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "rule" text NOT NULL,
  "enabled" boolean NOT NULL,
  "days" integer NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" uuid,
  CONSTRAINT "rule_settings_org_rule_key" UNIQUE("organization_id","rule"),
  CONSTRAINT "rule_settings_rule_check" CHECK ("automation"."rule_settings"."rule" in ('unreviewed_requests', 'overdue_work_orders', 'overdue_quotes', 'pending_approvals', 'overdue_invoices', 'follow_ups', 'visit_reminders')),
  CONSTRAINT "rule_settings_days_check" CHECK ("automation"."rule_settings"."days" between 0 and 60)
);
--> statement-breakpoint
ALTER TABLE "messaging"."notifications" DROP CONSTRAINT "notifications_resource_check";--> statement-breakpoint
ALTER TABLE "automation"."reminders" ADD CONSTRAINT "reminders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation"."reminders" ADD CONSTRAINT "reminders_recipient_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation"."rule_settings" ADD CONSTRAINT "rule_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation"."rule_settings" ADD CONSTRAINT "rule_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reminders_org_sent_idx" ON "automation"."reminders" USING btree ("organization_id","sent_at");--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_resource_check" CHECK ("messaging"."notifications"."resource_type" in ('maintenance_request', 'work_order', 'approval_request', 'invoice', 'conversation', 'communication_log'));