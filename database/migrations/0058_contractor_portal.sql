CREATE TABLE "contractors"."contact_users" (
  "contact_id" uuid PRIMARY KEY NOT NULL,
  "organization_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "linked_at" timestamp with time zone DEFAULT now() NOT NULL,
  "linked_by" uuid,
  CONSTRAINT "contact_users_org_user_key" UNIQUE("organization_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "identity"."roles" DROP CONSTRAINT "roles_portal_check";--> statement-breakpoint
ALTER TABLE "identity"."roles" DROP CONSTRAINT "roles_relationship_check";--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD COLUMN "contractor_contact_id" uuid;--> statement-breakpoint
ALTER TABLE "contractors"."contact_users" ADD CONSTRAINT "contact_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."contact_users" ADD CONSTRAINT "contact_users_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contractors"."contact_users" ADD CONSTRAINT "contact_users_contact_fk" FOREIGN KEY ("organization_id","contact_id") REFERENCES "contractors"."contacts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_one_record" CHECK ("identity"."invitations"."party_id" is null or "identity"."invitations"."contractor_contact_id" is null);--> statement-breakpoint
ALTER TABLE "identity"."roles" ADD CONSTRAINT "roles_portal_check" CHECK ("identity"."roles"."portal" in ('manager', 'landlord', 'tenant', 'contractor'));--> statement-breakpoint
ALTER TABLE "identity"."roles" ADD CONSTRAINT "roles_relationship_check" CHECK ("identity"."roles"."relationship" is null or "identity"."roles"."relationship" in ('ownership', 'occupancy', 'contractor'));