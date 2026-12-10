CREATE TABLE "finance"."approval_decisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "approval_request_id" uuid NOT NULL,
  "action" text NOT NULL,
  "approved_amount" numeric(12, 2),
  "conditions" text,
  "note" text,
  "actor_user_id" uuid,
  "authority" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "approval_decisions_action_check" CHECK ("finance"."approval_decisions"."action" in ('requested', 'approved', 'declined', 'info_requested', 'responded', 'withdrawn')),
  CONSTRAINT "approval_decisions_amount_check" CHECK (("finance"."approval_decisions"."action" = 'approved') = ("finance"."approval_decisions"."approved_amount" is not null) and ("finance"."approval_decisions"."approved_amount" is null or "finance"."approval_decisions"."approved_amount" > 0)),
  CONSTRAINT "approval_decisions_conditions_length" CHECK ("finance"."approval_decisions"."conditions" is null or char_length("finance"."approval_decisions"."conditions") <= 2000),
  CONSTRAINT "approval_decisions_note_length" CHECK ("finance"."approval_decisions"."note" is null or char_length("finance"."approval_decisions"."note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "finance"."approval_policies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "property_id" uuid NOT NULL,
  "delegated_limit" numeric(12, 2),
  "emergency_limit" numeric(12, 2),
  "quotes_required" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "approval_policies_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "approval_policies_property_key" UNIQUE("organization_id","property_id"),
  CONSTRAINT "approval_policies_limits_check" CHECK (("finance"."approval_policies"."delegated_limit" is null or "finance"."approval_policies"."delegated_limit" >= 0) and ("finance"."approval_policies"."emergency_limit" is null or "finance"."approval_policies"."emergency_limit" >= 0)),
  CONSTRAINT "approval_policies_quotes_check" CHECK ("finance"."approval_policies"."quotes_required" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "finance"."approval_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "reference" text NOT NULL,
  "work_order_id" uuid NOT NULL,
  "quote_id" uuid,
  "quote_version_id" uuid,
  "amount" numeric(12, 2) NOT NULL,
  "currency" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "note" text,
  "due_on" date,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "requested_by" uuid,
  "decided_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  "created_by" uuid,
  "updated_by" uuid,
  CONSTRAINT "approval_requests_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "approval_requests_org_reference_key" UNIQUE("organization_id","reference"),
  CONSTRAINT "approval_requests_quote_pair" CHECK (("finance"."approval_requests"."quote_id" is null) = ("finance"."approval_requests"."quote_version_id" is null)),
  CONSTRAINT "approval_requests_amount_check" CHECK ("finance"."approval_requests"."amount" > 0),
  CONSTRAINT "approval_requests_currency_check" CHECK ("finance"."approval_requests"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "approval_requests_status_check" CHECK ("finance"."approval_requests"."status" in ('pending', 'info_requested', 'approved', 'declined', 'withdrawn')),
  CONSTRAINT "approval_requests_note_length" CHECK ("finance"."approval_requests"."note" is null or char_length("finance"."approval_requests"."note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "finance"."work_authorizations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "work_order_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "amount" numeric(12, 2),
  "currency" text NOT NULL,
  "quote_id" uuid,
  "quote_version_id" uuid,
  "approval_request_id" uuid,
  "conditions" text,
  "note" text,
  "authorized_by" uuid,
  "authority" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "work_authorizations_kind_check" CHECK ("finance"."work_authorizations"."kind" in ('delegated', 'approved', 'emergency')),
  CONSTRAINT "work_authorizations_amount_check" CHECK ("finance"."work_authorizations"."amount" is null or "finance"."work_authorizations"."amount" > 0),
  CONSTRAINT "work_authorizations_currency_check" CHECK ("finance"."work_authorizations"."currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "work_authorizations_quote_pair" CHECK (("finance"."work_authorizations"."quote_id" is null) = ("finance"."work_authorizations"."quote_version_id" is null)),
  CONSTRAINT "work_authorizations_approval_check" CHECK (("finance"."work_authorizations"."kind" = 'approved') = ("finance"."work_authorizations"."approval_request_id" is not null)),
  CONSTRAINT "work_authorizations_emergency_note" CHECK ("finance"."work_authorizations"."kind" <> 'emergency' or "finance"."work_authorizations"."note" is not null),
  CONSTRAINT "work_authorizations_conditions_length" CHECK ("finance"."work_authorizations"."conditions" is null or char_length("finance"."work_authorizations"."conditions") <= 2000),
  CONSTRAINT "work_authorizations_note_length" CHECK ("finance"."work_authorizations"."note" is null or char_length("finance"."work_authorizations"."note") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_events" DROP CONSTRAINT "work_order_events_type_check";--> statement-breakpoint
ALTER TABLE "messaging"."notifications" DROP CONSTRAINT "notifications_resource_check";--> statement-breakpoint
ALTER TABLE "finance"."approval_decisions" ADD CONSTRAINT "approval_decisions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_decisions" ADD CONSTRAINT "approval_decisions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_decisions" ADD CONSTRAINT "approval_decisions_request_fk" FOREIGN KEY ("organization_id","approval_request_id") REFERENCES "finance"."approval_requests"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_policies" ADD CONSTRAINT "approval_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_policies" ADD CONSTRAINT "approval_policies_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_requests" ADD CONSTRAINT "approval_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_requests" ADD CONSTRAINT "approval_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_requests" ADD CONSTRAINT "approval_requests_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."approval_requests" ADD CONSTRAINT "approval_requests_quote_version_fk" FOREIGN KEY ("organization_id","quote_id","quote_version_id") REFERENCES "finance"."quote_versions"("organization_id","quote_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."work_authorizations" ADD CONSTRAINT "work_authorizations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."work_authorizations" ADD CONSTRAINT "work_authorizations_authorized_by_users_id_fk" FOREIGN KEY ("authorized_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."work_authorizations" ADD CONSTRAINT "work_authorizations_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."work_authorizations" ADD CONSTRAINT "work_authorizations_quote_version_fk" FOREIGN KEY ("organization_id","quote_id","quote_version_id") REFERENCES "finance"."quote_versions"("organization_id","quote_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance"."work_authorizations" ADD CONSTRAINT "work_authorizations_approval_fk" FOREIGN KEY ("organization_id","approval_request_id") REFERENCES "finance"."approval_requests"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_decisions_request_idx" ON "finance"."approval_decisions" USING btree ("organization_id","approval_request_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_one_open_idx" ON "finance"."approval_requests" USING btree ("organization_id","work_order_id") WHERE "finance"."approval_requests"."status" in ('pending', 'info_requested');--> statement-breakpoint
CREATE INDEX "approval_requests_status_idx" ON "finance"."approval_requests" USING btree ("organization_id","status","requested_at");--> statement-breakpoint
CREATE INDEX "work_authorizations_work_order_idx" ON "finance"."work_authorizations" USING btree ("organization_id","work_order_id","created_at");--> statement-breakpoint
ALTER TABLE "maintenance"."work_order_events" ADD CONSTRAINT "work_order_events_type_check" CHECK ("maintenance"."work_order_events"."event_type" in ('created', 'status_changed', 'priority_changed', 'assigned', 'request_linked', 'note', 'updated', 'quote_requested', 'quote_received', 'quote_selected', 'quote_declined', 'authorized', 'approval_requested', 'approval_approved', 'approval_declined', 'approval_info_requested', 'approval_withdrawn'));--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_resource_check" CHECK ("messaging"."notifications"."resource_type" in ('maintenance_request', 'work_order', 'approval_request'));