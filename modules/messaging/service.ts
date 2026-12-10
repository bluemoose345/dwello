import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/audit/record";
import { loadAccessContext } from "@/server/authz/access-context";
import type { PermissionCode, Portal } from "@/server/authz/catalog";
import { accessBasis, propertyFilter, type AccessContext } from "@/server/authz/policy";
import type { Transaction } from "@/server/db/scope";
import { forbidden, notFoundError, validationFailed } from "@/server/http/errors";
import { enqueueEvent } from "@/server/outbox/enqueue";
import { CONVERSATION_KINDS, type ConversationKind, type ParticipantSide } from "@/modules/messaging/schema";
import { notifications } from "@/modules/notifications/schema";

/**
 * Conversations (spec 11). Who may take part is fixed by the conversation's
 * kind, checked on every read and write:
 * - staff (manager portal) in scope on the property see every kind;
 * - owners (landlord portal) see owner conversations of properties they own now;
 * - tenants see tenant conversations of their own current household.
 * Internal conversations never reach owners or tenants. Read receipts come
 * from each participant's last_read_at, so no per-message receipt rows exist.
 */

export const PORTAL_SIDES: Record<Portal, ParticipantSide> = { manager: "staff", landlord: "owner", tenant: "tenant" };
const SIDE_PORTALS: Record<ParticipantSide, Portal> = { staff: "manager", owner: "landlord", tenant: "tenant" };

export const INBOX_VIEWS = ["inbox", "starred", "archived"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

export interface ConversationListItem {
  id: string;
  kind: ConversationKind;
  subject: string;
  propertyName: string;
  unitNumber: string | null;
  /** Staff only: the household of a tenant conversation. */
  household: string | null;
  lastMessageAt: Date;
  lastMessage: string | null;
  lastSenderName: string | null;
  unread: boolean;
  starred: boolean;
}

export interface MessageView {
  id: string;
  senderName: string | null;
  side: ParticipantSide;
  mine: boolean;
  body: string;
  sentAt: Date;
}

export interface ConversationDetail extends ConversationListItem {
  propertyId: string;
  workOrder: { id: string; reference: string; title: string } | null;
  messages: MessageView[];
  /** Whether the latest message is the caller's and someone else has read it. */
  seen: boolean;
  canSend: boolean;
  archived: boolean;
}

export interface MessageLocation {
  /** "p:<property id>" or "u:<unit id>". */
  value: string;
  label: string;
}

type ConversationFacts = { id: string; kind: ConversationKind; subject: string; property_id: string; unit_id: string | null; occupancy_id: string | null };

const MAX_SNIPPET = 160;
const MAX_DETAIL = 300;
const uuidArray = (ids: Iterable<string>) => `{${[...ids].join(",")}}`;
const isUuid = (value: string) => z.uuid().safeParse(value).success;

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

function holdsThrough(context: AccessContext, relationship: "ownership" | "occupancy", permission: PermissionCode): boolean {
  return context.grants.some((grant) => grant.relationship === relationship && grant.permissions.has(permission));
}

/** The side the caller takes part on in this portal, or null when they may not. */
export function conversationSide(
  context: AccessContext,
  permission: PermissionCode,
  portal: Portal,
  conversation: { kind: ConversationKind; propertyId: string; occupancyId: string | null },
): ParticipantSide | null {
  if (portal === "manager") {
    return accessBasis(context, permission, { kind: "property", propertyId: conversation.propertyId }) === "staff" ? "staff" : null;
  }
  if (portal === "landlord") {
    return conversation.kind === "owner" && holdsThrough(context, "ownership", permission) && context.ownedPropertyIds.has(conversation.propertyId) ? "owner" : null;
  }
  return conversation.kind === "tenant" &&
    conversation.occupancyId !== null &&
    holdsThrough(context, "occupancy", permission) &&
    context.occupancies.has(conversation.occupancyId)
    ? "tenant"
    : null;
}

/** Whether the caller may open the messages screen of this portal. */
export function canUseMessages(context: AccessContext, portal: Portal, permission: PermissionCode = "message.view"): boolean {
  if (portal === "manager") return context.grants.some((grant) => grant.relationship === null && grant.permissions.has(permission));
  if (portal === "landlord") return holdsThrough(context, "ownership", permission) && context.ownedPropertyIds.size > 0;
  return holdsThrough(context, "occupancy", permission) && context.occupancies.size > 0;
}

function visibleCondition(context: AccessContext, portal: Portal): SQL {
  if (portal === "manager") {
    const filter = propertyFilter({ ...context, grants: context.grants.filter((grant) => grant.relationship === null) }, "message.view");
    if (filter.all) return sql`true`;
    if (filter.propertyIds.size === 0) return sql`false`;
    return sql`c.property_id = any(${uuidArray(filter.propertyIds)}::uuid[])`;
  }
  if (portal === "landlord") {
    if (!holdsThrough(context, "ownership", "message.view") || context.ownedPropertyIds.size === 0) return sql`false`;
    return sql`(c.kind = 'owner' and c.property_id = any(${uuidArray(context.ownedPropertyIds)}::uuid[]))`;
  }
  if (!holdsThrough(context, "occupancy", "message.view") || context.occupancies.size === 0) return sql`false`;
  return sql`(c.kind = 'tenant' and c.occupancy_id = any(${uuidArray(context.occupancies.keys())}::uuid[]))`;
}

const facts = (row: ConversationFacts) => ({ kind: row.kind, propertyId: row.property_id, occupancyId: row.occupancy_id });

async function loadConversation(tx: Transaction, conversationId: string, lock = false): Promise<ConversationFacts | null> {
  if (!isUuid(conversationId)) return null;
  const result = await tx.execute<ConversationFacts>(sql`
    select c.id, c.kind, c.subject, c.property_id, c.unit_id, c.occupancy_id from messaging.conversations c
    where c.id = ${conversationId}::uuid ${lock ? sql`for update` : sql``}`);
  return result.rows[0] ?? null;
}

/** Loads a conversation the caller may act on with `permission`; missing and hidden look the same. */
async function conversationFor(tx: Transaction, context: AccessContext, portal: Portal, conversationId: string, permission: PermissionCode, lock = false) {
  const row = await loadConversation(tx, conversationId, lock);
  if (!row) throw notFoundError();
  const side = conversationSide(context, permission, portal, facts(row));
  if (!side) {
    if (permission !== "message.view" && conversationSide(context, "message.view", portal, facts(row))) throw forbidden();
    throw notFoundError();
  }
  return { row, side };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

type ListRow = {
  id: string;
  kind: ConversationKind;
  subject: string;
  property_id: string;
  property_name: string;
  unit_number: string | null;
  household: string | null;
  last_message_at: Date | string;
  last_body: string | null;
  last_sender_name: string | null;
  unread: boolean;
  starred: boolean;
  archived: boolean;
};

const listColumns = (context: AccessContext) => sql`
  c.id, c.kind, c.subject, c.property_id, p.name as property_name, u.unit_number, c.last_message_at,
  (select string_agg(pa.display_name, ', ' order by om.is_primary_contact desc, pa.display_name)
    from portfolio.occupancy_members om join identity.parties pa on pa.id = om.party_id
    where om.occupancy_id = c.occupancy_id) as household,
  lm.body as last_body, lp.display_name as last_sender_name,
  coalesce(me.starred_at is not null, false) as starred,
  coalesce(me.archived_at is not null, false) as archived,
  exists (
    select 1 from messaging.messages m
    where m.conversation_id = c.id and m.sender_user_id <> ${context.userId}::uuid
      and m.sent_at > coalesce(me.last_read_at, '-infinity'::timestamptz)) as unread`;

const listJoins = (context: AccessContext) => sql`
  join portfolio.properties p on p.id = c.property_id
  left join portfolio.units u on u.id = c.unit_id
  left join messaging.conversation_participants me on me.conversation_id = c.id and me.user_id = ${context.userId}::uuid
  left join lateral (
    select m.body, m.sender_user_id from messaging.messages m
    where m.conversation_id = c.id order by m.sent_at desc, m.id desc limit 1) lm on true
  left join identity.user_profiles lp on lp.user_id = lm.sender_user_id`;

const toListItem = (row: ListRow, portal: Portal): ConversationListItem => ({
  id: row.id,
  kind: row.kind,
  subject: row.subject,
  propertyName: row.property_name,
  unitNumber: row.unit_number,
  household: portal === "manager" ? row.household : null,
  lastMessageAt: new Date(row.last_message_at),
  lastMessage: row.last_body ? row.last_body.replace(/\s+/g, " ").slice(0, MAX_SNIPPET) : null,
  lastSenderName: row.last_sender_name,
  unread: row.unread,
  starred: row.starred,
});

export interface ListConversationsOptions {
  portal: Portal;
  /** "all" ignores the caller's own archive (e.g. a work order's conversations). */
  view?: InboxView | "all";
  search?: string;
  workOrderId?: string;
  limit?: number;
}

export async function listConversations(tx: Transaction, context: AccessContext, options: ListConversationsOptions): Promise<ConversationListItem[]> {
  const conditions: SQL[] = [visibleCondition(context, options.portal)];
  const view = options.view ?? "inbox";
  if (view === "inbox") conditions.push(sql`me.archived_at is null`);
  if (view === "starred") conditions.push(sql`me.starred_at is not null`);
  if (view === "archived") conditions.push(sql`me.archived_at is not null`);
  if (options.workOrderId !== undefined) {
    if (options.portal !== "manager" || !isUuid(options.workOrderId)) return [];
    conditions.push(sql`c.work_order_id = ${options.workOrderId}::uuid`);
  }
  const search = options.search?.trim().slice(0, 100);
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    conditions.push(sql`(c.subject ilike ${pattern} or exists (
      select 1 from messaging.messages m where m.conversation_id = c.id and m.body ilike ${pattern}))`);
  }
  const result = await tx.execute<ListRow>(sql`
    select ${listColumns(context)}
    from messaging.conversations c ${listJoins(context)}
    where ${sql.join(conditions, sql` and `)}
    order by c.last_message_at desc, c.id
    limit ${options.limit ?? 200}`);
  return result.rows.map((row) => toListItem(row, options.portal));
}

/** Conversations in the caller's inbox with messages they haven't read (the nav badge). */
export async function unreadConversationCount(tx: Transaction, context: AccessContext, portal: Portal): Promise<number> {
  if (!canUseMessages(context, portal)) return 0;
  const result = await tx.execute<{ count: string }>(sql`
    select count(*) as count
    from messaging.conversations c
    left join messaging.conversation_participants me on me.conversation_id = c.id and me.user_id = ${context.userId}::uuid
    where ${visibleCondition(context, portal)} and me.archived_at is null
      and exists (
        select 1 from messaging.messages m
        where m.conversation_id = c.id and m.sender_user_id <> ${context.userId}::uuid
          and m.sent_at > coalesce(me.last_read_at, '-infinity'::timestamptz))`);
  return Number(result.rows[0]?.count ?? 0);
}

async function upsertParticipant(tx: Transaction, context: AccessContext, conversationId: string, side: ParticipantSide, changes: { readAt?: SQL; archived?: boolean; starred?: boolean }) {
  const readAt = changes.readAt ?? sql`null`;
  const archivedAt = changes.archived === undefined ? sql`null` : changes.archived ? sql`now()` : sql`null`;
  const starredAt = changes.starred === undefined ? sql`null` : changes.starred ? sql`now()` : sql`null`;
  const updates: SQL[] = [];
  if (changes.readAt) updates.push(sql`last_read_at = greatest(coalesce(conversation_participants.last_read_at, '-infinity'::timestamptz), excluded.last_read_at)`);
  if (changes.archived !== undefined) updates.push(sql`archived_at = excluded.archived_at`);
  if (changes.starred !== undefined) updates.push(sql`starred_at = excluded.starred_at`);
  await tx.execute(sql`
    insert into messaging.conversation_participants (organization_id, conversation_id, user_id, side, last_read_at, archived_at, starred_at)
    values (${context.organization.id}::uuid, ${conversationId}::uuid, ${context.userId}::uuid, ${side}, ${readAt}, ${archivedAt}, ${starredAt})
    on conflict (organization_id, conversation_id, user_id) do ${updates.length > 0 ? sql`update set ${sql.join(updates, sql`, `)}` : sql`nothing`}`);
}

/**
 * A conversation the caller may read, or null. Opening it marks its messages
 * (and the caller's notifications about it) read.
 */
export async function getConversation(tx: Transaction, context: AccessContext, portal: Portal, conversationId: string): Promise<ConversationDetail | null> {
  const row = await loadConversation(tx, conversationId);
  if (!row) return null;
  const side = conversationSide(context, "message.view", portal, facts(row));
  if (!side) return null;

  const listed = await tx.execute<ListRow & { work_order_id: string | null }>(sql`
    select ${listColumns(context)}, c.work_order_id
    from messaging.conversations c ${listJoins(context)}
    where c.id = ${row.id}::uuid`);
  const item = listed.rows[0]!;

  const messageRows = await tx.execute<{ id: string; sender_user_id: string; sender_side: ParticipantSide; body: string; sent_at: Date | string; sender_name: string | null }>(sql`
    select * from (
      select m.id, m.sender_user_id, m.sender_side, m.body, m.sent_at, up.display_name as sender_name
      from messaging.messages m
      left join identity.user_profiles up on up.user_id = m.sender_user_id
      where m.conversation_id = ${row.id}::uuid
      order by m.sent_at desc, m.id desc
      limit 500) recent
    order by sent_at, id`);
  const messages: MessageView[] = messageRows.rows.map((message) => ({
    id: message.id,
    senderName: message.sender_name,
    side: message.sender_side,
    mine: message.sender_user_id === context.userId,
    body: message.body,
    sentAt: new Date(message.sent_at),
  }));

  // Seen: the latest message is the caller's and someone on the other side (anyone else, in internal conversations) has read it.
  const latest = messages.at(-1);
  const lastMine = latest?.mine ? latest : undefined;
  let seen = false;
  if (lastMine) {
    const readers = await tx.execute<{ seen: boolean }>(sql`
      select exists (
        select 1 from messaging.conversation_participants p
        where p.conversation_id = ${row.id}::uuid and p.user_id <> ${context.userId}::uuid
          and ${row.kind === "internal" ? sql`true` : sql`p.side <> ${side}`}
          and p.last_read_at >= ${lastMine.sentAt.toISOString()}::timestamptz) as seen`);
    seen = readers.rows[0]?.seen ?? false;
  }

  let workOrder: ConversationDetail["workOrder"] = null;
  if (portal === "manager" && item.work_order_id && accessBasis(context, "work_order.view", { kind: "property", propertyId: row.property_id }) === "staff") {
    const found = await tx.execute<{ id: string; reference: string; title: string }>(sql`
      select w.id, w.reference, w.title from maintenance.work_orders w where w.id = ${item.work_order_id}::uuid`);
    workOrder = found.rows[0] ?? null;
  }

  const newest = messages.at(-1)?.sentAt;
  await upsertParticipant(tx, context, row.id, side, {
    readAt: newest ? sql`greatest(now(), ${newest.toISOString()}::timestamptz)` : sql`now()`,
  });
  await tx.execute(sql`
    update messaging.notifications set read_at = now()
    where organization_id = ${context.organization.id}::uuid and recipient_user_id = ${context.userId}::uuid
      and resource_type = 'conversation' and resource_id = ${row.id}::uuid and read_at is null`);

  return {
    ...toListItem(item, portal),
    unread: false,
    propertyId: row.property_id,
    workOrder,
    messages,
    seen,
    canSend: conversationSide(context, "message.send", portal, facts(row)) !== null,
    archived: item.archived,
  };
}

/** Properties and units a manager may start conversations about. */
export async function messageLocations(tx: Transaction, context: AccessContext, portal: Portal): Promise<MessageLocation[]> {
  if (portal === "tenant") {
    if (!holdsThrough(context, "occupancy", "message.send") || context.occupancies.size === 0) return [];
    const result = await tx.execute<{ unit_id: string; property_name: string; unit_number: string }>(sql`
      select u.id as unit_id, p.name as property_name, u.unit_number
      from portfolio.units u join portfolio.properties p on p.id = u.property_id
      where u.id = any(${uuidArray(context.occupancies.values())}::uuid[])
      order by p.name, u.unit_number`);
    return result.rows.map((row) => ({ value: `u:${row.unit_id}`, label: `${row.property_name} · ${row.unit_number}` }));
  }
  const result = await tx.execute<{ property_id: string; property_name: string; unit_id: string | null; unit_number: string | null }>(sql`
    select p.id as property_id, p.name as property_name, u.id as unit_id, u.unit_number
    from portfolio.properties p
    left join portfolio.units u on u.property_id = p.id and u.archived_at is null and ${portal === "manager" ? sql`true` : sql`false`}
    where p.archived_at is null
    order by p.name, p.id, u.unit_number nulls first`);
  const locations: MessageLocation[] = [];
  const seen = new Set<string>();
  for (const row of result.rows) {
    const allowed =
      portal === "manager"
        ? accessBasis(context, "message.send", { kind: "property", propertyId: row.property_id }) === "staff"
        : holdsThrough(context, "ownership", "message.send") && context.ownedPropertyIds.has(row.property_id);
    if (!allowed) continue;
    if (!seen.has(row.property_id)) {
      seen.add(row.property_id);
      locations.push({ value: `p:${row.property_id}`, label: row.property_name });
    }
    if (row.unit_id) locations.push({ value: `u:${row.unit_id}`, label: `${row.property_name} · ${row.unit_number}` });
  }
  return locations;
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

async function currentHousehold(tx: Transaction, context: AccessContext, unitId: string): Promise<string | null> {
  const result = await tx.execute<{ id: string }>(sql`
    select o.id from portfolio.occupancies o
    where o.unit_id = ${unitId}::uuid and o.status = 'active'
      and o.starts_on <= (now() at time zone ${context.organization.timezone})::date
      and (o.ends_on is null or o.ends_on > (now() at time zone ${context.organization.timezone})::date)
    order by o.starts_on desc limit 1`);
  return result.rows[0]?.id ?? null;
}

async function hasCurrentOwner(tx: Transaction, context: AccessContext, propertyId: string): Promise<boolean> {
  const result = await tx.execute<{ id: string }>(sql`
    select o.id from portfolio.property_ownerships o
    where o.property_id = ${propertyId}::uuid
      and o.starts_on <= (now() at time zone ${context.organization.timezone})::date
      and (o.ends_on is null or o.ends_on > (now() at time zone ${context.organization.timezone})::date)
    limit 1`);
  return result.rows.length > 0;
}

type Placement = { propertyId: string; unitId: string | null };

async function resolveLocation(tx: Transaction, location: string): Promise<Placement> {
  const [kind, id = ""] = location.split(":");
  if (!isUuid(id)) throw validationFailed("Choose a property.", { field: "location" });
  if (kind === "p") {
    const result = await tx.execute<{ id: string }>(sql`select p.id from portfolio.properties p where p.id = ${id}::uuid and p.archived_at is null`);
    if (result.rows[0]) return { propertyId: id, unitId: null };
  }
  if (kind === "u") {
    const result = await tx.execute<{ property_id: string }>(sql`select u.property_id from portfolio.units u where u.id = ${id}::uuid and u.archived_at is null`);
    if (result.rows[0]) return { propertyId: result.rows[0].property_id, unitId: id };
  }
  throw validationFailed("Choose a property.", { field: "location" });
}

const bodySchema = z.string().trim().min(1).max(4000);

const startInput = z.object({
  kind: z.enum(CONVERSATION_KINDS).optional(),
  subject: z.string().trim().max(120),
  body: z.string().trim().max(4000),
  location: z.string().trim().max(80).optional(),
  workOrderId: z.string().trim().max(64).optional(),
});

/** Starts a conversation with its first message. */
export async function startConversation(tx: Transaction, context: AccessContext, portal: Portal, raw: unknown): Promise<{ id: string }> {
  const parsed = startInput.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    if (field === "kind") throw validationFailed("Choose who to message.", { field });
    if (field === "subject") throw validationFailed("Use a shorter subject.", { field });
    if (field === "body") throw validationFailed("Use a shorter message.", { field });
    throw validationFailed("Check the message and try again.", { field });
  }
  const input = parsed.data;
  if (!input.body) throw validationFailed("Write a message.", { field: "body" });

  let kind: ConversationKind;
  let placement: Placement;
  let occupancyId: string | null = null;
  let workOrderId: string | null = null;
  let defaultSubject = "";

  if (portal === "manager") {
    if (!input.kind) throw validationFailed("Choose who to message.", { field: "kind" });
    kind = input.kind;
    if (input.workOrderId) {
      if (!isUuid(input.workOrderId)) throw notFoundError();
      const found = await tx.execute<{ property_id: string; unit_id: string | null; title: string }>(sql`
        select w.property_id, w.unit_id, w.title from maintenance.work_orders w where w.id = ${input.workOrderId}::uuid`);
      const workOrder = found.rows[0];
      if (!workOrder || accessBasis(context, "work_order.view", { kind: "property", propertyId: workOrder.property_id }) !== "staff") throw notFoundError();
      placement = { propertyId: workOrder.property_id, unitId: workOrder.unit_id };
      workOrderId = input.workOrderId;
      defaultSubject = workOrder.title;
    } else {
      placement = await resolveLocation(tx, input.location ?? "");
    }
    const target = { kind: "property" as const, propertyId: placement.propertyId };
    if (accessBasis(context, "message.send", target) !== "staff") {
      if (accessBasis(context, "message.view", target) === "staff") throw forbidden();
      throw notFoundError();
    }
    if (kind === "tenant") {
      if (!placement.unitId) throw validationFailed("Choose a unit.", { field: "location" });
      occupancyId = await currentHousehold(tx, context, placement.unitId);
      if (!occupancyId) throw validationFailed("This unit has no tenant.", { field: "location" });
    }
    if (kind === "owner" && !(await hasCurrentOwner(tx, context, placement.propertyId))) {
      throw validationFailed("This property has no landlord.", { field: "location" });
    }
  } else if (portal === "landlord") {
    kind = "owner";
    const owned = [...context.ownedPropertyIds];
    const location = input.location || (owned.length === 1 ? `p:${owned[0]}` : "");
    const [prefix, id = ""] = location.split(":");
    if (prefix !== "p" || !context.ownedPropertyIds.has(id)) throw validationFailed("Choose a property.", { field: "location" });
    placement = { propertyId: id, unitId: null };
  } else {
    kind = "tenant";
    const homes = [...context.occupancies.entries()];
    const unitId = input.location?.startsWith("u:") ? input.location.slice(2) : homes.length === 1 ? homes[0]![1] : "";
    const home = homes.find(([, unit]) => unit === unitId);
    if (!home) throw validationFailed("Choose a home.", { field: "location" });
    occupancyId = home[0];
    placement = { propertyId: context.occupiedUnits.get(home[1])!, unitId: home[1] };
  }

  const side = conversationSide(context, "message.send", portal, { kind, propertyId: placement.propertyId, occupancyId });
  if (!side) throw forbidden();

  const subject = (input.subject || defaultSubject || input.body.split("\n")[0]!.trim()).slice(0, 120);
  const organizationId = context.organization.id;
  const inserted = await tx.execute<{ id: string }>(sql`
    insert into messaging.conversations (organization_id, kind, subject, property_id, unit_id, occupancy_id, work_order_id, created_by, created_at, last_message_at)
    values (${organizationId}::uuid, ${kind}, ${subject}, ${placement.propertyId}::uuid, ${placement.unitId}::uuid, ${occupancyId}::uuid,
      ${workOrderId}::uuid, ${context.userId}::uuid, clock_timestamp(), clock_timestamp())
    returning id`);
  const id = inserted.rows[0]!.id;
  await recordAudit(tx, {
    organizationId,
    actorUserId: context.userId,
    action: "conversation.started",
    resourceType: "conversation",
    resourceId: id,
    outcome: "success",
    details: { kind, propertyId: placement.propertyId, unitId: placement.unitId, workOrderId },
  });
  await postMessage(tx, context, { id, kind, subject, property_id: placement.propertyId, unit_id: placement.unitId, occupancy_id: occupancyId }, side, input.body);
  return { id };
}

/** Adds a message to a conversation the caller may write in. */
export async function sendMessage(tx: Transaction, context: AccessContext, portal: Portal, raw: { conversationId: string; body: string }): Promise<void> {
  const body = bodySchema.safeParse(raw.body);
  if (!body.success) throw validationFailed(raw.body.trim() ? "Use a shorter message." : "Write a message.", { field: "body" });
  const { row, side } = await conversationFor(tx, context, portal, raw.conversationId, "message.send", true);
  await postMessage(tx, context, row, side, body.data);
}

async function postMessage(tx: Transaction, context: AccessContext, conversation: ConversationFacts, side: ParticipantSide, body: string): Promise<void> {
  const organizationId = context.organization.id;
  const sent = await tx.execute<{ id: string; sent_at: string }>(sql`
    insert into messaging.messages (organization_id, conversation_id, sender_user_id, sender_side, body, sent_at)
    values (${organizationId}::uuid, ${conversation.id}::uuid, ${context.userId}::uuid, ${side}, ${body}, clock_timestamp())
    returning id, sent_at::text`);
  const message = sent.rows[0]!;
  await tx.execute(sql`
    update messaging.conversations set last_message_at = ${message.sent_at}::timestamptz where id = ${conversation.id}::uuid`);
  await upsertParticipant(tx, context, conversation.id, side, { readAt: sql`${message.sent_at}::timestamptz` });
  // A new message brings the conversation back to everyone's inbox.
  await tx.execute(sql`
    update messaging.conversation_participants set archived_at = null
    where conversation_id = ${conversation.id}::uuid and archived_at is not null`);
  await enqueueEvent(tx, {
    organizationId,
    eventType: "messaging.message_sent",
    aggregateType: "conversation",
    aggregateId: conversation.id,
    actorUserId: context.userId,
    payload: { messageId: message.id },
  });
  await notifyParticipants(tx, context, conversation, side, message.id);
}

/**
 * Tells everyone else in a conversation about a new message. Staff hear about
 * it when they already take part, or, when no other staff member does yet,
 * every staff member who may answer at the property (internal conversations,
 * or a message from an owner or tenant). Owners and the household hear about
 * their own conversations. Someone who hasn't read the earlier messages yet
 * was already told, so isn't told again.
 */
async function notifyParticipants(tx: Transaction, context: AccessContext, conversation: ConversationFacts, senderSide: ParticipantSide, messageId: string): Promise<void> {
  const kinds: SQL[] = [sql`ro.relationship is null`];
  if (conversation.kind === "owner") kinds.push(sql`ro.relationship = 'ownership'`);
  if (conversation.kind === "tenant") kinds.push(sql`ro.relationship = 'occupancy'`);
  const result = await tx.execute<{ user_id: string }>(sql`
    select distinct m.user_id
    from identity.organization_memberships m
    join identity.users u on u.id = m.user_id
    join identity.role_assignments ra on ra.membership_id = m.id
    join identity.roles ro on ro.id = ra.role_id
    join identity.role_permissions rp on rp.role_id = ro.id
    where m.organization_id = ${context.organization.id}::uuid
      and m.status = 'active' and m.effective_from <= now() and (m.effective_until is null or m.effective_until > now())
      and u.status = 'active'
      and ra.revoked_at is null and ra.effective_from <= now() and (ra.effective_until is null or ra.effective_until > now())
      and m.user_id <> ${context.userId}::uuid
      and rp.permission_code = 'message.view'
      and (${sql.join(kinds, sql` or `)})
      and not exists (
        select 1 from messaging.messages earlier
        left join messaging.conversation_participants p on p.conversation_id = earlier.conversation_id and p.user_id = m.user_id
        where earlier.conversation_id = ${conversation.id}::uuid and earlier.id <> ${messageId}::uuid
          and earlier.sender_user_id <> m.user_id and earlier.sent_at > coalesce(p.last_read_at, '-infinity'::timestamptz))`);
  if (result.rows.length === 0) return;

  const participants = await tx.execute<{ user_id: string; side: ParticipantSide }>(sql`
    select p.user_id, p.side from messaging.conversation_participants p where p.conversation_id = ${conversation.id}::uuid`);
  const staffParticipants = new Set(participants.rows.filter((row) => row.side === "staff" && row.user_id !== context.userId).map((row) => row.user_id));
  const allStaff = staffParticipants.size === 0 && (conversation.kind === "internal" || senderSide !== "staff");

  const rows: (typeof notifications.$inferInsert)[] = [];
  for (const { user_id: userId } of result.rows) {
    const recipient = await loadAccessContext(tx, userId, context.organization.id);
    if (!recipient) continue;
    let side: ParticipantSide | null = null;
    if (conversationSide(recipient, "message.send", "manager", facts(conversation)) && (allStaff || staffParticipants.has(userId))) side = "staff";
    else if (conversation.kind === "owner" && conversationSide(recipient, "message.view", "landlord", facts(conversation))) side = "owner";
    else if (conversation.kind === "tenant" && conversationSide(recipient, "message.view", "tenant", facts(conversation))) side = "tenant";
    if (!side) continue;
    rows.push({
      organizationId: context.organization.id,
      recipientUserId: userId,
      portal: SIDE_PORTALS[side],
      eventType: "message.sent",
      title: "New Message",
      detail: conversation.subject.slice(0, MAX_DETAIL),
      resourceType: "conversation",
      resourceId: conversation.id,
      actorUserId: context.userId,
    });
  }
  if (rows.length > 0) await tx.insert(notifications).values(rows);
}

/** Stars or archives a conversation for the caller only. */
export async function setConversationFlag(
  tx: Transaction,
  context: AccessContext,
  portal: Portal,
  input: { conversationId: string; flag: "archived" | "starred"; on: boolean },
): Promise<void> {
  const { row, side } = await conversationFor(tx, context, portal, input.conversationId, "message.view");
  await upsertParticipant(tx, context, row.id, side, input.flag === "archived" ? { archived: input.on } : { starred: input.on });
}
