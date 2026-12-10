ALTER TABLE "maintenance"."appointment_events" DROP CONSTRAINT "appointment_events_type_check";--> statement-breakpoint
ALTER TABLE "messaging"."notifications" DROP CONSTRAINT "notifications_portal_check";--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD COLUMN "contractor_response" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD COLUMN "contractor_responded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD COLUMN "contractor_responded_by" uuid;--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD CONSTRAINT "appointments_contractor_responded_by_users_id_fk" FOREIGN KEY ("contractor_responded_by") REFERENCES "identity"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance"."appointment_events" ADD CONSTRAINT "appointment_events_type_check" CHECK ("maintenance"."appointment_events"."event_type" in ('scheduled', 'rescheduled', 'confirmed', 'reschedule_requested', 'completed', 'missed', 'cancelled', 'contractor_confirmed', 'contractor_reschedule_requested'));--> statement-breakpoint
ALTER TABLE "maintenance"."appointments" ADD CONSTRAINT "appointments_contractor_response_check" CHECK ("maintenance"."appointments"."contractor_response" in ('pending', 'confirmed', 'reschedule_requested'));--> statement-breakpoint
ALTER TABLE "messaging"."notifications" ADD CONSTRAINT "notifications_portal_check" CHECK ("messaging"."notifications"."portal" in ('manager', 'landlord', 'tenant', 'contractor'));