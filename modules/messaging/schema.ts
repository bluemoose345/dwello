import { sql } from "drizzle-orm";
import { check, foreignKey, index, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations, users } from "@/modules/identity/schema";
import { occupancies, properties, units } from "@/modules/portfolio/schema";
import { workOrders } from "@/modules/maintenance/schema";
import { messaging } from "@/modules/notifications/schema";

/**
 * Conversations (spec 11, 12.1). Each one has a kind that fixes who outside
 * the staff may take part: the household of one occupancy (tenant), the
 * property's owners (owner), or nobody (internal). Staff in scope on the
 * property see all three; internal threads never reach owners or tenants.
 * Messages are insert-only. A participant row is kept per person who has
 * opened or written in the conversation, with their read, star and archive state.
 */

export const CONVERSATION_KINDS = ["tenant", "owner", "internal"] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];
export const PARTICIPANT_SIDES = ["staff", "owner", "tenant"] as const;
export type ParticipantSide = (typeof PARTICIPANT_SIDES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const conversations = messaging.table(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    kind: text("kind").notNull(),
    subject: text("subject").notNull(),
    propertyId: uuid("property_id").notNull(),
    unitId: uuid("unit_id"),
    /** Tenant conversations: the household, fixed when the conversation starts. */
    occupancyId: uuid("occupancy_id"),
    workOrderId: uuid("work_order_id"),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("conversations_org_id_key").on(t.organizationId, t.id),
    index("conversations_property_idx").on(t.organizationId, t.propertyId, t.lastMessageAt),
    index("conversations_occupancy_idx").on(t.organizationId, t.occupancyId),
    index("conversations_work_order_idx").on(t.organizationId, t.workOrderId),
    check("conversations_kind_check", sql`${t.kind} in (${inList(CONVERSATION_KINDS)})`),
    check("conversations_subject_length", sql`char_length(${t.subject}) between 1 and 120`),
    check("conversations_tenant_household", sql`(${t.kind} = 'tenant') = (${t.occupancyId} is not null)`),
    check("conversations_household_unit", sql`${t.occupancyId} is null or ${t.unitId} is not null`),
    foreignKey({ name: "conversations_organization_fk", columns: [t.organizationId], foreignColumns: [organizations.id] }),
    foreignKey({ name: "conversations_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "conversations_unit_fk", columns: [t.organizationId, t.unitId], foreignColumns: [units.organizationId, units.id] }),
    foreignKey({ name: "conversations_occupancy_fk", columns: [t.organizationId, t.occupancyId], foreignColumns: [occupancies.organizationId, occupancies.id] }),
    foreignKey({ name: "conversations_work_order_fk", columns: [t.organizationId, t.workOrderId], foreignColumns: [workOrders.organizationId, workOrders.id] }),
    foreignKey({ name: "conversations_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
  ],
);

export const conversationParticipants = messaging.table(
  "conversation_participants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    userId: uuid("user_id").notNull(),
    side: text("side").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    starredAt: timestamp("starred_at", { withTimezone: true }),
  },
  (t) => [
    unique("conversation_participants_org_id_key").on(t.organizationId, t.id),
    unique("conversation_participants_user_key").on(t.organizationId, t.conversationId, t.userId),
    index("conversation_participants_user_idx").on(t.organizationId, t.userId),
    check("conversation_participants_side_check", sql`${t.side} in (${inList(PARTICIPANT_SIDES)})`),
    foreignKey({ name: "conversation_participants_conversation_fk", columns: [t.organizationId, t.conversationId], foreignColumns: [conversations.organizationId, conversations.id] }),
    foreignKey({ name: "conversation_participants_user_fk", columns: [t.userId], foreignColumns: [users.id] }),
  ],
);

export const messages = messaging.table(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    senderUserId: uuid("sender_user_id").notNull(),
    senderSide: text("sender_side").notNull(),
    body: text("body").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("messages_org_id_key").on(t.organizationId, t.id),
    index("messages_conversation_idx").on(t.organizationId, t.conversationId, t.sentAt),
    check("messages_sender_side_check", sql`${t.senderSide} in (${inList(PARTICIPANT_SIDES)})`),
    check("messages_body_length", sql`char_length(${t.body}) between 1 and 4000`),
    foreignKey({ name: "messages_conversation_fk", columns: [t.organizationId, t.conversationId], foreignColumns: [conversations.organizationId, conversations.id] }),
    foreignKey({ name: "messages_sender_fk", columns: [t.senderUserId], foreignColumns: [users.id] }),
  ],
);
