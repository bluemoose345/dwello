CREATE TABLE "identity"."email_changes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "new_email" text NOT NULL,
  "token_hash" text NOT NULL,
  "requested_by" uuid NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "confirmed_at" timestamp with time zone,
  "cancelled_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "email_changes_token_hash_key" UNIQUE("token_hash"),
  CONSTRAINT "email_changes_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "email_changes_new_email_normalized" CHECK ("identity"."email_changes"."new_email" = lower(btrim("identity"."email_changes"."new_email")) and position('@' in "identity"."email_changes"."new_email") > 1 and char_length("identity"."email_changes"."new_email") <= 320),
  CONSTRAINT "email_changes_token_hash_format" CHECK ("identity"."email_changes"."token_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "email_changes_one_outcome" CHECK ("identity"."email_changes"."confirmed_at" is null or "identity"."email_changes"."cancelled_at" is null)
);
--> statement-breakpoint
ALTER TABLE "identity"."email_changes" ADD CONSTRAINT "email_changes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."email_changes" ADD CONSTRAINT "email_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."email_changes" ADD CONSTRAINT "email_changes_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_changes_user_idx" ON "identity"."email_changes" USING btree ("user_id");