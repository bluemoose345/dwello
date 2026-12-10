import { sql } from "drizzle-orm";
import { check, index, pgSchema, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations, users } from "@/modules/identity/schema";

/**
 * In-app notifications (spec 10, 12). One row per recipient, created in the
 * same transaction as the change it reports, and only for people who may see
 * the record at that moment. Rows are append-only apart from read_at, and a
 * recipient can only ever read or mark their own (enforced by RLS as well as
 * the service).
 */
export const messaging = pgSchema("messaging");

export const NOTIFICATION_PORTALS = ["manager", "landlord", "tenant", "contractor"] as const;
export const NOTIFICATION_RESOURCES = ["maintenance_request", "work_order", "approval_request", "invoice", "conversation", "communication_log", "service_schedule", "asset", "inspection", "quote"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const notifications = messaging.table(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    recipientUserId: uuid("recipient_user_id")
      .notNull()
      .references(() => users.id),
    /** The portal the recipient opens the record in. */
    portal: text("portal").notNull(),
    eventType: text("event_type").notNull(),
    title: text("title").notNull(),
    detail: text("detail"),
    resourceType: text("resource_type").notNull(),
    resourceId: uuid("resource_id").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (t) => [
    unique("notifications_org_id_key").on(t.organizationId, t.id),
    index("notifications_recipient_idx").on(t.organizationId, t.recipientUserId, t.createdAt),
    index("notifications_unread_idx").on(t.organizationId, t.recipientUserId).where(sql`${t.readAt} is null`),
    check("notifications_portal_check", sql`${t.portal} in (${inList(NOTIFICATION_PORTALS)})`),
    check("notifications_resource_check", sql`${t.resourceType} in (${inList(NOTIFICATION_RESOURCES)})`),
    check("notifications_title_length", sql`char_length(${t.title}) between 1 and 80`),
    check("notifications_detail_length", sql`${t.detail} is null or char_length(${t.detail}) <= 300`),
  ],
);
