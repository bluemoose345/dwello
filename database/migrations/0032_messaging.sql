CREATE TABLE "messaging"."conversation_participants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "conversation_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "side" text NOT NULL,
  "joined_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_read_at" timestamp with time zone,
  "archived_at" timestamp with time zone,
  "starred_at" timestamp with time zone,
  CONSTRAINT "conversation_participants_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "conversation_participants_user_key" UNIQUE("organization_id","conversation_id","user_id"),
  CONSTRAINT "conversation_participants_side_check" CHECK ("messaging"."conversation_participants"."side" in ('staff', 'owner', 'tenant'))
);
--> statement-breakpoint
CREATE TABLE "messaging"."conversations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "subject" text NOT NULL,
  "property_id" uuid NOT NULL,
  "unit_id" uuid,
  "occupancy_id" uuid,
  "work_order_id" uuid,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "conversations_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "conversations_kind_check" CHECK ("messaging"."conversations"."kind" in ('tenant', 'owner', 'internal')),
  CONSTRAINT "conversations_subject_length" CHECK (char_length("messaging"."conversations"."subject") between 1 and 120),
  CONSTRAINT "conversations_tenant_household" CHECK (("messaging"."conversations"."kind" = 'tenant') = ("messaging"."conversations"."occupancy_id" is not null)),
  CONSTRAINT "conversations_household_unit" CHECK ("messaging"."conversations"."occupancy_id" is null or "messaging"."conversations"."unit_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "messaging"."messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "conversation_id" uuid NOT NULL,
  "sender_user_id" uuid NOT NULL,
  "sender_side" text NOT NULL,
  "body" text NOT NULL,
  "sent_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "messages_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "messages_sender_side_check" CHECK ("messaging"."messages"."sender_side" in ('staff', 'owner', 'tenant')),
  CONSTRAINT "messages_body_length" CHECK (char_length("messaging"."messages"."body") between 1 and 4000)
);
--> statement-breakpoint
ALTER TABLE "messaging"."notifications" DROP CONSTRAINT "notifications_resource_check";--> statement-breakpoint
ALTER TABLE "messaging"."conversation_participants" ADD CONSTRAINT "conversation_participants_conversation_fk" FOREIGN KEY ("organization_id","conversation_id") REFERENCES "messaging"."conversations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."conversation_participants" ADD CONSTRAINT "conversation_participants_user_fk" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."conversations" ADD CONSTRAINT "conversations_organization_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."conversations" ADD CONSTRAINT "conversations_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."conversations" ADD CONSTRAINT "conversations_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."conversations" ADD CONSTRAINT "conversations_occupancy_fk" FOREIGN KEY ("organization_id","occupancy_id") REFERENCES "portfolio"."occupancies"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."conversations" ADD CONSTRAINT "conversations_work_order_fk" FOREIGN KEY ("organization_id","work_order_id") REFERENCES "maintenance"."work_orders"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."conversations" ADD CONSTRAINT "conversations_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."messages" ADD CONSTRAINT "messages_conversation_fk" FOREIGN KEY ("organization_id","conversation_id") REFERENCES "messaging"."conversations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."messages" ADD CONSTRAINT "messages_sender_fk" FOREIGN KEY ("sender_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_participants_user_idx" ON "messaging"."conversation_participants" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "conversations_property_idx" ON "messaging"."conversations" USING btree ("organization_id","property_id","last_message_at");--> statement-breakpoint
CREATE INDEX "conversations_occupancy_idx" ON "messaging"."conversations" USING btree ("organization_id","occupancy_id");--> statement-breakpoint
CREATE INDEX "conversations_work_order_idx" ON "messaging"."conversations" USING btree ("organization_id","work_order_id");--> statement-breakpoint
CREATE INDEX "messages_conversation_idx" ON "messaging"."messages" USING btree ("organization_id","conversation_id","sent_at");--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_resource_check" CHECK ("messaging"."notifications"."resource_type" in ('maintenance_request', 'work_order', 'approval_request', 'invoice', 'conversation'));