CREATE SCHEMA "messaging";
--> statement-breakpoint
CREATE TABLE "messaging"."notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "recipient_user_id" uuid NOT NULL,
  "portal" text NOT NULL,
  "event_type" text NOT NULL,
  "title" text NOT NULL,
  "detail" text,
  "resource_type" text NOT NULL,
  "resource_id" uuid NOT NULL,
  "actor_user_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "read_at" timestamp with time zone,
  CONSTRAINT "notifications_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "notifications_portal_check" CHECK ("messaging"."notifications"."portal" in ('manager', 'landlord', 'tenant')),
  CONSTRAINT "notifications_resource_check" CHECK ("messaging"."notifications"."resource_type" in ('maintenance_request', 'work_order')),
  CONSTRAINT "notifications_title_length" CHECK (char_length("messaging"."notifications"."title") between 1 and 80),
  CONSTRAINT "notifications_detail_length" CHECK ("messaging"."notifications"."detail" is null or char_length("messaging"."notifications"."detail") <= 300)
);
--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_recipient_idx" ON "messaging"."notifications" USING btree ("organization_id","recipient_user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "messaging"."notifications" USING btree ("organization_id","recipient_user_id") WHERE "messaging"."notifications"."read_at" is null;