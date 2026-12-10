CREATE SCHEMA "documents";
--> statement-breakpoint
CREATE TABLE "documents"."files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "storage_key" text NOT NULL,
  "thumbnail_key" text,
  "content_type" text NOT NULL,
  "byte_size" integer NOT NULL,
  "sha256" text NOT NULL,
  "width" integer,
  "height" integer,
  "original_name" text,
  "uploaded_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "files_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "files_storage_key_key" UNIQUE("storage_key"),
  CONSTRAINT "files_kind_check" CHECK ("documents"."files"."kind" in ('photo')),
  CONSTRAINT "files_content_type_check" CHECK ("documents"."files"."content_type" in ('image/jpeg')),
  CONSTRAINT "files_byte_size_check" CHECK ("documents"."files"."byte_size" > 0 and "documents"."files"."byte_size" <= 10485760),
  CONSTRAINT "files_sha256_check" CHECK ("documents"."files"."sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "files_original_name_length" CHECK ("documents"."files"."original_name" is null or char_length("documents"."files"."original_name") <= 200)
);
--> statement-breakpoint
CREATE TABLE "maintenance"."request_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "request_id" uuid NOT NULL,
  "file_id" uuid NOT NULL,
  "visibility" text DEFAULT 'shared' NOT NULL,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "request_files_org_id_key" UNIQUE("organization_id","id"),
  CONSTRAINT "request_files_file_key" UNIQUE("organization_id","file_id"),
  CONSTRAINT "request_files_visibility_check" CHECK ("maintenance"."request_files"."visibility" in ('shared', 'internal'))
);
--> statement-breakpoint
ALTER TABLE "documents"."files" ADD CONSTRAINT "files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents"."files" ADD CONSTRAINT "files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."request_files" ADD CONSTRAINT "request_files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."request_files" ADD CONSTRAINT "request_files_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."request_files" ADD CONSTRAINT "request_files_request_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "maintenance"."requests"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."request_files" ADD CONSTRAINT "request_files_file_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "documents"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "request_files_request_idx" ON "maintenance"."request_files" USING btree ("organization_id","request_id","created_at");