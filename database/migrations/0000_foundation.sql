CREATE SCHEMA "identity";
--> statement-breakpoint
CREATE SCHEMA "portfolio";
--> statement-breakpoint
CREATE SCHEMA "audit";
--> statement-breakpoint
CREATE SCHEMA "automation";
--> statement-breakpoint
CREATE SCHEMA "reference";
--> statement-breakpoint
CREATE TABLE "identity"."invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"role_id" uuid NOT NULL,
	"scope_type" text NOT NULL,
	"property_group_id" uuid,
	"property_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"invited_by" uuid,
	"sent_count" integer DEFAULT 1 NOT NULL,
	"last_sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"redeemed_at" timestamp with time zone,
	"redeemed_by" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "invitations_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "invitations_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "invitations_email_normalized" CHECK ("identity"."invitations"."email" = lower(btrim("identity"."invitations"."email")) and position('@' in "identity"."invitations"."email") > 1),
	CONSTRAINT "invitations_token_hash_format" CHECK ("identity"."invitations"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "invitations_scope_shape" CHECK (
  ("identity"."invitations"."scope_type" = 'organization' and "identity"."invitations"."property_group_id" is null and "identity"."invitations"."property_id" is null)
  or ("identity"."invitations"."scope_type" = 'property_group' and "identity"."invitations"."property_group_id" is not null and "identity"."invitations"."property_id" is null)
  or ("identity"."invitations"."scope_type" = 'property' and "identity"."invitations"."property_id" is not null and "identity"."invitations"."property_group_id" is null)),
	CONSTRAINT "invitations_single_outcome" CHECK (not ("identity"."invitations"."redeemed_at" is not null and "identity"."invitations"."revoked_at" is not null)),
	CONSTRAINT "invitations_expiry_after_creation" CHECK ("identity"."invitations"."expires_at" > "identity"."invitations"."created_at")
);
--> statement-breakpoint
CREATE TABLE "identity"."organization_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_until" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "organization_memberships_org_user_key" UNIQUE("organization_id","user_id"),
	CONSTRAINT "organization_memberships_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "organization_memberships_status_check" CHECK ("identity"."organization_memberships"."status" in ('invited', 'active', 'suspended', 'ended')),
	CONSTRAINT "organization_memberships_interval" CHECK ("identity"."organization_memberships"."effective_until" is null or "identity"."organization_memberships"."effective_until" > "identity"."organization_memberships"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "identity"."organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"legal_name" text,
	"slug" text NOT NULL,
	"timezone" text DEFAULT 'America/New_York' NOT NULL,
	"currency" char(3) DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "organizations_slug_key" UNIQUE("slug"),
	CONSTRAINT "organizations_slug_format" CHECK ("identity"."organizations"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length("identity"."organizations"."slug") <= 63),
	CONSTRAINT "organizations_currency_format" CHECK ("identity"."organizations"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "organizations_status_check" CHECK ("identity"."organizations"."status" in ('active', 'suspended', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "identity"."parties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"party_type" text NOT NULL,
	"display_name" text NOT NULL,
	"legal_name" text,
	"email" text,
	"phone" text,
	"created_by" uuid,
	"updated_by" uuid,
	"archived_at" timestamp with time zone,
	"archived_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "parties_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "parties_type_check" CHECK ("identity"."parties"."party_type" in ('person', 'company'))
);
--> statement-breakpoint
CREATE TABLE "identity"."party_users" (
	"party_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"linked_by" uuid,
	CONSTRAINT "party_users_org_user_key" UNIQUE("organization_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "identity"."permissions" (
	"code" text PRIMARY KEY NOT NULL,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"is_security" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."role_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"scope_type" text NOT NULL,
	"property_group_id" uuid,
	"property_id" uuid,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_until" timestamp with time zone,
	"reason" text,
	"granted_by" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"revoke_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "role_assignments_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "role_assignments_scope_shape" CHECK (
  ("identity"."role_assignments"."scope_type" = 'organization' and "identity"."role_assignments"."property_group_id" is null and "identity"."role_assignments"."property_id" is null)
  or ("identity"."role_assignments"."scope_type" = 'property_group' and "identity"."role_assignments"."property_group_id" is not null and "identity"."role_assignments"."property_id" is null)
  or ("identity"."role_assignments"."scope_type" = 'property' and "identity"."role_assignments"."property_id" is not null and "identity"."role_assignments"."property_group_id" is null)),
	CONSTRAINT "role_assignments_interval" CHECK ("identity"."role_assignments"."effective_until" is null or "identity"."role_assignments"."effective_until" > "identity"."role_assignments"."effective_from"),
	CONSTRAINT "role_assignments_temporary_reason" CHECK ("identity"."role_assignments"."effective_until" is null or "identity"."role_assignments"."reason" is not null),
	CONSTRAINT "role_assignments_revocation" CHECK (("identity"."role_assignments"."revoked_at" is null) = ("identity"."role_assignments"."revoked_by" is null))
);
--> statement-breakpoint
CREATE TABLE "identity"."role_permissions" (
	"role_id" uuid NOT NULL,
	"permission_code" text NOT NULL,
	CONSTRAINT "role_permissions_pkey" PRIMARY KEY("role_id","permission_code")
);
--> statement-breakpoint
CREATE TABLE "identity"."roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"portal" text NOT NULL,
	"relationship" text,
	"assignable_scopes" text[] NOT NULL,
	"is_system" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "roles_key_key" UNIQUE("key"),
	CONSTRAINT "roles_portal_check" CHECK ("identity"."roles"."portal" in ('manager', 'landlord', 'tenant')),
	CONSTRAINT "roles_relationship_check" CHECK ("identity"."roles"."relationship" is null or "identity"."roles"."relationship" in ('ownership', 'occupancy')),
	CONSTRAINT "roles_assignable_scopes_check" CHECK (cardinality("identity"."roles"."assignable_scopes") > 0 and "identity"."roles"."assignable_scopes" <@ array['organization', 'property_group', 'property']::text[])
);
--> statement-breakpoint
CREATE TABLE "identity"."user_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"given_name" text,
	"family_name" text,
	"phone" text,
	"timezone" text,
	"locale" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"email_verified_at" timestamp with time zone,
	"status" text DEFAULT 'invited' NOT NULL,
	"auth_provider" text,
	"auth_subject" text,
	"last_sign_in_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "users_email_key" UNIQUE("email"),
	CONSTRAINT "users_auth_subject_key" UNIQUE("auth_provider","auth_subject"),
	CONSTRAINT "users_email_normalized" CHECK ("identity"."users"."email" = lower(btrim("identity"."users"."email")) and position('@' in "identity"."users"."email") > 1),
	CONSTRAINT "users_status_check" CHECK ("identity"."users"."status" in ('invited', 'pending_verification', 'active', 'suspended', 'locked', 'deactivated', 'archived')),
	CONSTRAINT "users_auth_pair" CHECK (("identity"."users"."auth_provider" is null) = ("identity"."users"."auth_subject" is null)),
	CONSTRAINT "users_active_requires_verified_email" CHECK ("identity"."users"."status" <> 'active' or "identity"."users"."email_verified_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "portfolio"."buildings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text,
	"created_by" uuid,
	"updated_by" uuid,
	"archived_at" timestamp with time zone,
	"archived_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "buildings_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "buildings_org_property_id_key" UNIQUE("organization_id","property_id","id"),
	CONSTRAINT "buildings_property_name_key" UNIQUE("property_id","name")
);
--> statement-breakpoint
CREATE TABLE "portfolio"."floors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"building_id" uuid,
	"name" text NOT NULL,
	"level_number" integer,
	"created_by" uuid,
	"updated_by" uuid,
	"archived_at" timestamp with time zone,
	"archived_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "floors_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "floors_org_property_id_key" UNIQUE("organization_id","property_id","id"),
	CONSTRAINT "floors_property_building_name_key" UNIQUE NULLS NOT DISTINCT("property_id","building_id","name")
);
--> statement-breakpoint
CREATE TABLE "portfolio"."occupancies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "occupancies_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "occupancies_interval" CHECK ("portfolio"."occupancies"."ends_on" is null or "portfolio"."occupancies"."ends_on" > "portfolio"."occupancies"."starts_on"),
	CONSTRAINT "occupancies_status_check" CHECK ("portfolio"."occupancies"."status" in ('pending', 'active', 'ended', 'cancelled')),
	CONSTRAINT "occupancies_ended_has_end" CHECK ("portfolio"."occupancies"."status" <> 'ended' or "portfolio"."occupancies"."ends_on" is not null)
);
--> statement-breakpoint
CREATE TABLE "portfolio"."occupancy_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"occupancy_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"member_type" text NOT NULL,
	"is_primary_contact" boolean DEFAULT false NOT NULL,
	"starts_on" date,
	"ends_on" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "occupancy_members_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "occupancy_members_occupancy_party_key" UNIQUE("occupancy_id","party_id"),
	CONSTRAINT "occupancy_members_type_check" CHECK ("portfolio"."occupancy_members"."member_type" in ('primary_tenant', 'tenant', 'household_member')),
	CONSTRAINT "occupancy_members_interval" CHECK ("portfolio"."occupancy_members"."starts_on" is null or "portfolio"."occupancy_members"."ends_on" is null or "portfolio"."occupancy_members"."ends_on" > "portfolio"."occupancy_members"."starts_on")
);
--> statement-breakpoint
CREATE TABLE "portfolio"."properties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"name" text NOT NULL,
	"property_type_code" text NOT NULL,
	"address_line1" text NOT NULL,
	"address_line2" text,
	"city" text NOT NULL,
	"region" text,
	"postal_code" text,
	"country_code" char(2) DEFAULT 'US' NOT NULL,
	"timezone" text,
	"year_built" smallint,
	"floor_area" numeric(12, 2),
	"area_unit" text,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"archived_at" timestamp with time zone,
	"archived_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "properties_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "properties_org_reference_key" UNIQUE("organization_id","reference"),
	CONSTRAINT "properties_status_check" CHECK ("portfolio"."properties"."status" in ('active', 'inactive')),
	CONSTRAINT "properties_country_format" CHECK ("portfolio"."properties"."country_code" ~ '^[A-Z]{2}$'),
	CONSTRAINT "properties_year_built_range" CHECK ("portfolio"."properties"."year_built" is null or "portfolio"."properties"."year_built" between 1600 and 2200),
	CONSTRAINT "properties_floor_area_positive" CHECK ("portfolio"."properties"."floor_area" is null or "portfolio"."properties"."floor_area" > 0),
	CONSTRAINT "properties_area_unit_check" CHECK ("portfolio"."properties"."area_unit" is null or "portfolio"."properties"."area_unit" in ('sq_ft', 'sq_m')),
	CONSTRAINT "properties_area_pair" CHECK (("portfolio"."properties"."floor_area" is null) = ("portfolio"."properties"."area_unit" is null))
);
--> statement-breakpoint
CREATE TABLE "portfolio"."property_group_members" (
	"organization_id" uuid NOT NULL,
	"property_group_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" uuid,
	CONSTRAINT "property_group_members_pkey" PRIMARY KEY("property_group_id","property_id")
);
--> statement-breakpoint
CREATE TABLE "portfolio"."property_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_by" uuid,
	"updated_by" uuid,
	"archived_at" timestamp with time zone,
	"archived_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "property_groups_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "property_groups_org_name_key" UNIQUE("organization_id","name")
);
--> statement-breakpoint
CREATE TABLE "portfolio"."property_ownerships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"owner_party_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"ownership_percent" numeric(5, 2),
	"agreement_reference" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "property_ownerships_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "property_ownerships_interval" CHECK ("portfolio"."property_ownerships"."ends_on" is null or "portfolio"."property_ownerships"."ends_on" > "portfolio"."property_ownerships"."starts_on"),
	CONSTRAINT "property_ownerships_percent_range" CHECK ("portfolio"."property_ownerships"."ownership_percent" is null or ("portfolio"."property_ownerships"."ownership_percent" > 0 and "portfolio"."property_ownerships"."ownership_percent" <= 100))
);
--> statement-breakpoint
CREATE TABLE "portfolio"."property_types" (
	"code" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"category" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "property_types_category_check" CHECK ("portfolio"."property_types"."category" in ('residential', 'commercial'))
);
--> statement-breakpoint
CREATE TABLE "portfolio"."units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"property_id" uuid NOT NULL,
	"building_id" uuid,
	"floor_id" uuid,
	"unit_number" text NOT NULL,
	"bedrooms" smallint,
	"bathrooms" numeric(3, 1),
	"floor_area" numeric(12, 2),
	"area_unit" text,
	"operational_status" text DEFAULT 'operational' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"archived_at" timestamp with time zone,
	"archived_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "units_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "units_property_building_number_key" UNIQUE NULLS NOT DISTINCT("property_id","building_id","unit_number"),
	CONSTRAINT "units_bedrooms_range" CHECK ("portfolio"."units"."bedrooms" is null or "portfolio"."units"."bedrooms" >= 0),
	CONSTRAINT "units_bathrooms_range" CHECK ("portfolio"."units"."bathrooms" is null or "portfolio"."units"."bathrooms" >= 0),
	CONSTRAINT "units_floor_area_positive" CHECK ("portfolio"."units"."floor_area" is null or "portfolio"."units"."floor_area" > 0),
	CONSTRAINT "units_area_unit_check" CHECK ("portfolio"."units"."area_unit" is null or "portfolio"."units"."area_unit" in ('sq_ft', 'sq_m')),
	CONSTRAINT "units_area_pair" CHECK (("portfolio"."units"."floor_area" is null) = ("portfolio"."units"."area_unit" is null)),
	CONSTRAINT "units_operational_status_check" CHECK ("portfolio"."units"."operational_status" in ('operational', 'under_maintenance', 'offline'))
);
--> statement-breakpoint
CREATE TABLE "audit"."audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" uuid,
	"outcome" text NOT NULL,
	"correlation_id" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "audit_logs_outcome_check" CHECK ("audit"."audit_logs"."outcome" in ('success', 'denied', 'failure'))
);
--> statement-breakpoint
CREATE TABLE "automation"."outbox_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" uuid,
	"actor_user_id" uuid,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 8 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "outbox_events_dedupe_key" UNIQUE("organization_id","dedupe_key"),
	CONSTRAINT "outbox_events_status_check" CHECK ("automation"."outbox_events"."status" in ('pending', 'processing', 'completed', 'dead_letter')),
	CONSTRAINT "outbox_events_attempts_range" CHECK ("automation"."outbox_events"."attempts" >= 0 and "automation"."outbox_events"."max_attempts" > 0)
);
--> statement-breakpoint
CREATE TABLE "reference"."reference_number_sequences" (
	"organization_id" uuid NOT NULL,
	"record_type" text NOT NULL,
	"next_value" bigint DEFAULT 1 NOT NULL,
	CONSTRAINT "reference_number_sequences_pkey" PRIMARY KEY("organization_id","record_type"),
	CONSTRAINT "reference_number_sequences_type_check" CHECK ("reference"."reference_number_sequences"."record_type" in ('PROP', 'MR', 'WO', 'QT', 'CTR', 'AST', 'INV', 'INS', 'APR')),
	CONSTRAINT "reference_number_sequences_positive" CHECK ("reference"."reference_number_sequences"."next_value" > 0)
);
--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "identity"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_redeemed_by_users_id_fk" FOREIGN KEY ("redeemed_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_property_group_fk" FOREIGN KEY ("organization_id","property_group_id") REFERENCES "portfolio"."property_groups"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."invitations" ADD CONSTRAINT "invitations_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."organization_memberships" ADD CONSTRAINT "organization_memberships_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."organization_memberships" ADD CONSTRAINT "organization_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."organization_memberships" ADD CONSTRAINT "organization_memberships_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."organization_memberships" ADD CONSTRAINT "organization_memberships_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."organizations" ADD CONSTRAINT "organizations_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."organizations" ADD CONSTRAINT "organizations_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."parties" ADD CONSTRAINT "parties_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."parties" ADD CONSTRAINT "parties_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."parties" ADD CONSTRAINT "parties_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."parties" ADD CONSTRAINT "parties_archived_by_fk" FOREIGN KEY ("archived_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."party_users" ADD CONSTRAINT "party_users_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."party_users" ADD CONSTRAINT "party_users_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."party_users" ADD CONSTRAINT "party_users_party_fk" FOREIGN KEY ("organization_id","party_id") REFERENCES "identity"."parties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_assignments" ADD CONSTRAINT "role_assignments_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "identity"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_assignments" ADD CONSTRAINT "role_assignments_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_assignments" ADD CONSTRAINT "role_assignments_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_assignments" ADD CONSTRAINT "role_assignments_membership_fk" FOREIGN KEY ("organization_id","membership_id") REFERENCES "identity"."organization_memberships"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_assignments" ADD CONSTRAINT "role_assignments_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_assignments" ADD CONSTRAINT "role_assignments_property_group_fk" FOREIGN KEY ("organization_id","property_group_id") REFERENCES "portfolio"."property_groups"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_assignments" ADD CONSTRAINT "role_assignments_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_assignments" ADD CONSTRAINT "role_assignments_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_permissions" ADD CONSTRAINT "role_permissions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "identity"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."role_permissions" ADD CONSTRAINT "role_permissions_permission_code_permissions_code_fk" FOREIGN KEY ("permission_code") REFERENCES "identity"."permissions"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."user_profiles" ADD CONSTRAINT "user_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."buildings" ADD CONSTRAINT "buildings_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."buildings" ADD CONSTRAINT "buildings_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."buildings" ADD CONSTRAINT "buildings_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."floors" ADD CONSTRAINT "floors_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."floors" ADD CONSTRAINT "floors_building_fk" FOREIGN KEY ("organization_id","property_id","building_id") REFERENCES "portfolio"."buildings"("organization_id","property_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."floors" ADD CONSTRAINT "floors_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."floors" ADD CONSTRAINT "floors_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."occupancies" ADD CONSTRAINT "occupancies_unit_fk" FOREIGN KEY ("organization_id","unit_id") REFERENCES "portfolio"."units"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."occupancies" ADD CONSTRAINT "occupancies_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."occupancies" ADD CONSTRAINT "occupancies_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."occupancy_members" ADD CONSTRAINT "occupancy_members_occupancy_fk" FOREIGN KEY ("organization_id","occupancy_id") REFERENCES "portfolio"."occupancies"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."occupancy_members" ADD CONSTRAINT "occupancy_members_party_fk" FOREIGN KEY ("organization_id","party_id") REFERENCES "identity"."parties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."occupancy_members" ADD CONSTRAINT "occupancy_members_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."occupancy_members" ADD CONSTRAINT "occupancy_members_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."properties" ADD CONSTRAINT "properties_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."properties" ADD CONSTRAINT "properties_property_type_code_property_types_code_fk" FOREIGN KEY ("property_type_code") REFERENCES "portfolio"."property_types"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."properties" ADD CONSTRAINT "properties_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."properties" ADD CONSTRAINT "properties_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."properties" ADD CONSTRAINT "properties_archived_by_fk" FOREIGN KEY ("archived_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_group_members" ADD CONSTRAINT "property_group_members_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_group_members" ADD CONSTRAINT "property_group_members_group_fk" FOREIGN KEY ("organization_id","property_group_id") REFERENCES "portfolio"."property_groups"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_group_members" ADD CONSTRAINT "property_group_members_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_groups" ADD CONSTRAINT "property_groups_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_groups" ADD CONSTRAINT "property_groups_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_groups" ADD CONSTRAINT "property_groups_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_ownerships" ADD CONSTRAINT "property_ownerships_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_ownerships" ADD CONSTRAINT "property_ownerships_party_fk" FOREIGN KEY ("organization_id","owner_party_id") REFERENCES "identity"."parties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_ownerships" ADD CONSTRAINT "property_ownerships_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."property_ownerships" ADD CONSTRAINT "property_ownerships_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."units" ADD CONSTRAINT "units_property_fk" FOREIGN KEY ("organization_id","property_id") REFERENCES "portfolio"."properties"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."units" ADD CONSTRAINT "units_building_fk" FOREIGN KEY ("organization_id","property_id","building_id") REFERENCES "portfolio"."buildings"("organization_id","property_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."units" ADD CONSTRAINT "units_floor_fk" FOREIGN KEY ("organization_id","property_id","floor_id") REFERENCES "portfolio"."floors"("organization_id","property_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."units" ADD CONSTRAINT "units_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portfolio"."units" ADD CONSTRAINT "units_updated_by_fk" FOREIGN KEY ("updated_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit"."audit_logs" ADD CONSTRAINT "audit_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit"."audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation"."outbox_events" ADD CONSTRAINT "outbox_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation"."outbox_events" ADD CONSTRAINT "outbox_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference"."reference_number_sequences" ADD CONSTRAINT "reference_number_sequences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_open_per_email_idx" ON "identity"."invitations" USING btree ("organization_id","email") WHERE "identity"."invitations"."redeemed_at" is null and "identity"."invitations"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "organization_memberships_user_idx" ON "identity"."organization_memberships" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "parties_org_name_idx" ON "identity"."parties" USING btree ("organization_id","display_name");--> statement-breakpoint
CREATE INDEX "role_assignments_membership_idx" ON "identity"."role_assignments" USING btree ("membership_id") WHERE "identity"."role_assignments"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "occupancies_unit_dates_idx" ON "portfolio"."occupancies" USING btree ("unit_id","starts_on");--> statement-breakpoint
CREATE UNIQUE INDEX "occupancy_members_one_primary_contact_idx" ON "portfolio"."occupancy_members" USING btree ("occupancy_id") WHERE "portfolio"."occupancy_members"."is_primary_contact";--> statement-breakpoint
CREATE INDEX "occupancy_members_party_idx" ON "portfolio"."occupancy_members" USING btree ("organization_id","party_id");--> statement-breakpoint
CREATE INDEX "properties_org_status_idx" ON "portfolio"."properties" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "property_group_members_property_idx" ON "portfolio"."property_group_members" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "property_ownerships_owner_idx" ON "portfolio"."property_ownerships" USING btree ("organization_id","owner_party_id");--> statement-breakpoint
CREATE INDEX "property_ownerships_property_idx" ON "portfolio"."property_ownerships" USING btree ("organization_id","property_id");--> statement-breakpoint
CREATE INDEX "units_org_property_idx" ON "portfolio"."units" USING btree ("organization_id","property_id");--> statement-breakpoint
CREATE INDEX "audit_logs_org_time_idx" ON "audit"."audit_logs" USING btree ("organization_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_logs_resource_idx" ON "audit"."audit_logs" USING btree ("organization_id","resource_type","resource_id");--> statement-breakpoint
CREATE INDEX "outbox_events_ready_idx" ON "automation"."outbox_events" USING btree ("status","available_at");