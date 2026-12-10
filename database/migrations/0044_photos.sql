CREATE TABLE "assets"."asset_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "asset_id" uuid NOT NULL,
  "file_id" uuid NOT NULL,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "asset_files_file_key" UNIQUE("organization_id","file_id")
);
--> statement-breakpoint
CREATE TABLE "inspections"."result_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL,
  "result_id" uuid NOT NULL,
  "file_id" uuid NOT NULL,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "result_files_file_key" UNIQUE("organization_id","file_id")
);
--> statement-breakpoint
ALTER TABLE "inspections"."results" ADD CONSTRAINT "results_org_id_key" UNIQUE("organization_id","id");--> statement-breakpoint
ALTER TABLE "assets"."asset_files" ADD CONSTRAINT "asset_files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."asset_files" ADD CONSTRAINT "asset_files_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."asset_files" ADD CONSTRAINT "asset_files_asset_fk" FOREIGN KEY ("organization_id","asset_id") REFERENCES "assets"."assets"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets"."asset_files" ADD CONSTRAINT "asset_files_file_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "documents"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."result_files" ADD CONSTRAINT "result_files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."result_files" ADD CONSTRAINT "result_files_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."result_files" ADD CONSTRAINT "result_files_result_fk" FOREIGN KEY ("organization_id","result_id") REFERENCES "inspections"."results"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspections"."result_files" ADD CONSTRAINT "result_files_file_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "documents"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_files_asset_idx" ON "assets"."asset_files" USING btree ("organization_id","asset_id");--> statement-breakpoint
CREATE INDEX "result_files_result_idx" ON "inspections"."result_files" USING btree ("organization_id","result_id");