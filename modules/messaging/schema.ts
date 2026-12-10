import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations, users } from "@/modules/identity/schema";
import { occupancies, properties, units } from "@/modules/portfolio/schema";
import { requests, workOrders } from "@/modules/maintenance/schema";
import { contractors } from "@/modules/contractors/schema";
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

/**
 * Contact log (spec 11, 12.1 communication_logs): calls, emails, texts and
 * visits that happened outside Dwello, for staff only. Entries are insert-only
 * apart from closing their follow-up. An entry with no property is
 * organization-wide (e.g. a call with a contractor about rates).
 */

export const CONTACT_CHANNELS = ["phone", "email", "sms", "in_person", "other"] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];
export const CONTACT_DIRECTIONS = ["inbound", "outbound"] as const;
export type ContactDirection = (typeof CONTACT_DIRECTIONS)[number];

export const communicationLogs = messaging.table(
  "communication_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    propertyId: uuid("property_id"),
    unitId: uuid("unit_id"),
    requestId: uuid("request_id"),
    workOrderId: uuid("work_order_id"),
    contractorId: uuid("contractor_id"),
    contactName: text("contact_name").notNull(),
    channel: text("channel").notNull(),
    direction: text("direction").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    summary: text("summary").notNull(),
    outcome: text("outcome"),
    followUpOn: date("follow_up_on"),
    followUpUserId: uuid("follow_up_user_id"),
    followUpDoneAt: timestamp("follow_up_done_at", { withTimezone: true }),
    followUpDoneBy: uuid("follow_up_done_by"),
    createdBy: uuid("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("communication_logs_org_id_key").on(t.organizationId, t.id),
    index("communication_logs_property_idx").on(t.organizationId, t.propertyId, t.occurredAt),
    index("communication_logs_work_order_idx").on(t.organizationId, t.workOrderId),
    index("communication_logs_request_idx").on(t.organizationId, t.requestId),
    index("communication_logs_follow_up_idx").on(t.organizationId, t.followUpOn).where(sql`${t.followUpOn} is not null and ${t.followUpDoneAt} is null`),
    check("communication_logs_channel_check", sql`${t.channel} in (${inList(CONTACT_CHANNELS)})`),
    check("communication_logs_direction_check", sql`${t.direction} in (${inList(CONTACT_DIRECTIONS)})`),
    check("communication_logs_contact_length", sql`char_length(${t.contactName}) between 1 and 120`),
    check("communication_logs_summary_length", sql`char_length(${t.summary}) between 1 and 2000`),
    check("communication_logs_outcome_length", sql`${t.outcome} is null or char_length(${t.outcome}) between 1 and 500`),
    check("communication_logs_unit_property", sql`${t.unitId} is null or ${t.propertyId} is not null`),
    check("communication_logs_assignee_date", sql`${t.followUpUserId} is null or ${t.followUpOn} is not null`),
    check("communication_logs_done", sql`(${t.followUpDoneAt} is null) = (${t.followUpDoneBy} is null) and (${t.followUpDoneAt} is null or ${t.followUpOn} is not null)`),
    foreignKey({ name: "communication_logs_organization_fk", columns: [t.organizationId], foreignColumns: [organizations.id] }),
    foreignKey({ name: "communication_logs_property_fk", columns: [t.organizationId, t.propertyId], foreignColumns: [properties.organizationId, properties.id] }),
    foreignKey({ name: "communication_logs_unit_fk", columns: [t.organizationId, t.unitId], foreignColumns: [units.organizationId, units.id] }),
    foreignKey({ name: "communication_logs_request_fk", columns: [t.organizationId, t.requestId], foreignColumns: [requests.organizationId, requests.id] }),
    foreignKey({ name: "communication_logs_work_order_fk", columns: [t.organizationId, t.workOrderId], foreignColumns: [workOrders.organizationId, workOrders.id] }),
    foreignKey({ name: "communication_logs_contractor_fk", columns: [t.organizationId, t.contractorId], foreignColumns: [contractors.organizationId, contractors.id] }),
    foreignKey({ name: "communication_logs_follow_up_user_fk", columns: [t.followUpUserId], foreignColumns: [users.id] }),
    foreignKey({ name: "communication_logs_done_by_fk", columns: [t.followUpDoneBy], foreignColumns: [users.id] }),
    foreignKey({ name: "communication_logs_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
  ],
);
