CREATE TABLE "identity"."google_calendar_events" (
  "user_id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  "source_type" text NOT NULL,
  "source_id" uuid NOT NULL,
  "google_event_id" text NOT NULL,
  "content_hash" text NOT NULL,
  "starts_at" timestamp with time zone NOT NULL,
  "synced_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "google_calendar_events_pkey" PRIMARY KEY("user_id","source_type","source_id"),
  CONSTRAINT "google_calendar_events_source_check" CHECK ("identity"."google_calendar_events"."source_type" in ('visit', 'inspection', 'service'))
);
--> statement-breakpoint
CREATE TABLE "identity"."google_connections" (
  "user_id" uuid PRIMARY KEY NOT NULL,
  "google_subject" text NOT NULL,
  "google_email" text NOT NULL,
  "scopes" text[] NOT NULL,
  "refresh_token" "bytea" NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "calendar_id" text,
  "connected_at" timestamp with time zone DEFAULT now() NOT NULL,
  "synced_at" timestamp with time zone,
  "sync_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "row_version" integer DEFAULT 1 NOT NULL,
  CONSTRAINT "google_connections_status_check" CHECK ("identity"."google_connections"."status" in ('active', 'revoked')),
  CONSTRAINT "google_connections_token_size" CHECK (octet_length("identity"."google_connections"."refresh_token") between 29 and 4096),
  CONSTRAINT "google_connections_error_length" CHECK ("identity"."google_connections"."sync_error" is null or char_length("identity"."google_connections"."sync_error") <= 200)
);
--> statement-breakpoint
ALTER TABLE "identity"."google_calendar_events" ADD CONSTRAINT "google_calendar_events_user_id_google_connections_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "identity"."google_connections"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."google_calendar_events" ADD CONSTRAINT "google_calendar_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "identity"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity"."google_connections" ADD CONSTRAINT "google_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;