import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { actorColumns, archiveColumns, timestamps } from "@/server/db/columns";
import { properties, propertyGroups } from "@/modules/portfolio/schema";

/**
 * Identity schema (spec 3, 12.1): one global identity per person, organization
 * memberships, and scoped role assignments. There is deliberately no role
 * column on users.
 */
export const identity = pgSchema("identity");

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/** Profile photos are tiny WebP squares kept on the profile row (spec 12.1 "avatar"); replacing one overwrites it. */
export const MAX_PROFILE_PHOTO_BYTES = 20_000;

export const ORGANIZATION_STATUSES = ["active", "suspended", "archived"] as const;
export const USER_STATUSES = [
  "invited",
  "pending_verification",
  "active",
  "suspended",
  "locked",
  "deactivated",
  "archived",
] as const;
export const MEMBERSHIP_STATUSES = ["invited", "active", "suspended", "ended"] as const;
export const SCOPE_TYPES = ["organization", "property_group", "property"] as const;
export const PARTY_TYPES = ["person", "company"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const organizations = identity.table(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    legalName: text("legal_name"),
    slug: text("slug").notNull(),
    timezone: text("timezone").notNull().default("America/New_York"),
    currency: char("currency", { length: 3 }).notNull().default("USD"),
    status: text("status", { enum: ORGANIZATION_STATUSES }).notNull().default("active"),
    ...actorColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("organizations_slug_key").on(t.slug),
    check("organizations_slug_format", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(${t.slug}) <= 63`),
    check("organizations_currency_format", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("organizations_status_check", sql`${t.status} in (${inList(ORGANIZATION_STATUSES)})`),
    foreignKey({ name: "organizations_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "organizations_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
  ],
);

export const users = identity.table(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Stored normalized (trimmed, lower case); unique across the platform. */
    email: text("email").notNull(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    status: text("status", { enum: USER_STATUSES }).notNull().default("invited"),
    /** Identity provider and its stable subject id (e.g. supabase + auth user id). */
    authProvider: text("auth_provider"),
    authSubject: text("auth_subject"),
    lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique("users_email_key").on(t.email),
    unique("users_auth_subject_key").on(t.authProvider, t.authSubject),
    check("users_email_normalized", sql`${t.email} = lower(btrim(${t.email})) and position('@' in ${t.email}) > 1`),
    check("users_status_check", sql`${t.status} in (${inList(USER_STATUSES)})`),
    check(
      "users_auth_pair",
      sql`(${t.authProvider} is null) = (${t.authSubject} is null)`,
    ),
    check(
      "users_active_requires_verified_email",
      sql`${t.status} <> 'active' or ${t.emailVerifiedAt} is not null`,
    ),
  ],
);

export const userProfiles = identity.table("user_profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id),
  displayName: text("display_name").notNull(),
  givenName: text("given_name"),
  familyName: text("family_name"),
  phone: text("phone"),
  timezone: text("timezone"),
  locale: text("locale"),
  photo: bytea("photo"),
  photoUpdatedAt: timestamp("photo_updated_at", { withTimezone: true }),
  ...timestamps(),
}, (t) => [
  check("user_profiles_photo_size", sql`${t.photo} is null or octet_length(${t.photo}) <= ${sql.raw(String(MAX_PROFILE_PHOTO_BYTES))}`),
  check("user_profiles_photo_stamp", sql`(${t.photo} is null) = (${t.photoUpdatedAt} is null)`),
]);

export const organizationMemberships = identity.table(
  "organization_memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    status: text("status", { enum: MEMBERSHIP_STATUSES }).notNull().default("invited"),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    /** How to reach this person about this workspace's work: digits only. */
    phone: text("phone"),
    ...actorColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("organization_memberships_org_user_key").on(t.organizationId, t.userId),
    unique("organization_memberships_org_id_key").on(t.organizationId, t.id),
    index("organization_memberships_user_idx").on(t.userId),
    check("organization_memberships_status_check", sql`${t.status} in (${inList(MEMBERSHIP_STATUSES)})`),
    check(
      "organization_memberships_interval",
      sql`${t.effectiveUntil} is null or ${t.effectiveUntil} > ${t.effectiveFrom}`,
    ),
    check("organization_memberships_phone_digits", sql`${t.phone} is null or ${t.phone} ~ '^[0-9]{7,15}$'`),
    foreignKey({ name: "organization_memberships_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "organization_memberships_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
  ],
);

/** Reference data, seeded from server/authz/catalog.ts. */
export const permissions = identity.table("permissions", {
  code: text("code").primaryKey(),
  category: text("category").notNull(),
  description: text("description").notNull(),
  isSecurity: boolean("is_security").notNull().default(false),
});

/**
 * System roles, seeded from server/authz/catalog.ts. Organization-defined
 * custom roles (role editor) are a later expansion.
 */
export const roles = identity.table(
  "roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    portal: text("portal").notNull(),
    relationship: text("relationship"),
    assignableScopes: text("assignable_scopes").array().notNull(),
    isSystem: boolean("is_system").notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    unique("roles_key_key").on(t.key),
    check("roles_portal_check", sql`${t.portal} in ('manager', 'landlord', 'tenant', 'contractor')`),
    check("roles_relationship_check", sql`${t.relationship} is null or ${t.relationship} in ('ownership', 'occupancy', 'contractor')`),
    check(
      "roles_assignable_scopes_check",
      sql`cardinality(${t.assignableScopes}) > 0 and ${t.assignableScopes} <@ array['organization', 'property_group', 'property']::text[]`,
    ),
  ],
);

export const rolePermissions = identity.table(
  "role_permissions",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionCode: text("permission_code")
      .notNull()
      .references(() => permissions.code),
  },
  (t) => [primaryKey({ name: "role_permissions_pkey", columns: [t.roleId, t.permissionCode] })],
);

const scopeColumns = () => ({
  scopeType: text("scope_type", { enum: SCOPE_TYPES }).notNull(),
  propertyGroupId: uuid("property_group_id"),
  propertyId: uuid("property_id"),
});

const scopeShape = (t: { scopeType: unknown; propertyGroupId: unknown; propertyId: unknown }) => sql`
  (${t.scopeType} = 'organization' and ${t.propertyGroupId} is null and ${t.propertyId} is null)
  or (${t.scopeType} = 'property_group' and ${t.propertyGroupId} is not null and ${t.propertyId} is null)
  or (${t.scopeType} = 'property' and ${t.propertyId} is not null and ${t.propertyGroupId} is null)`;

/**
 * A role granted to a membership at a scope, for a period. Temporary access is
 * an assignment with an end time and a reason; it expires automatically
 * because every check compares against now(). Revocation is recorded, never
 * deleted.
 */
export const roleAssignments = identity.table(
  "role_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    ...scopeColumns(),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
    effectiveUntil: timestamp("effective_until", { withTimezone: true }),
    reason: text("reason"),
    grantedBy: uuid("granted_by").references(() => users.id),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id),
    revokeReason: text("revoke_reason"),
    ...actorColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("role_assignments_org_id_key").on(t.organizationId, t.id),
    index("role_assignments_membership_idx").on(t.membershipId).where(sql`${t.revokedAt} is null`),
    check("role_assignments_scope_shape", scopeShape(t)),
    check("role_assignments_interval", sql`${t.effectiveUntil} is null or ${t.effectiveUntil} > ${t.effectiveFrom}`),
    check("role_assignments_temporary_reason", sql`${t.effectiveUntil} is null or ${t.reason} is not null`),
    check("role_assignments_revocation", sql`(${t.revokedAt} is null) = (${t.revokedBy} is null)`),
    foreignKey({
      name: "role_assignments_membership_fk",
      columns: [t.organizationId, t.membershipId],
      foreignColumns: [organizationMemberships.organizationId, organizationMemberships.id],
    }),
    foreignKey({
      name: "role_assignments_property_fk",
      columns: [t.organizationId, t.propertyId],
      foreignColumns: [properties.organizationId, properties.id],
    }),
    foreignKey({
      name: "role_assignments_property_group_fk",
      columns: [t.organizationId, t.propertyGroupId],
      foreignColumns: [propertyGroups.organizationId, propertyGroups.id],
    }),
    foreignKey({ name: "role_assignments_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "role_assignments_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
  ],
);

/**
 * Invite-only registration. Only a SHA-256 hash of the token is stored; the
 * raw token exists only in the invitation link, which the inviter copies and
 * sends themselves. Dwello does not email invitations. sent_count and
 * last_sent_at count the links issued (a new link replaces the old one).
 *
 * party_id links the new login to the person or company the organization
 * already records (an owner or an occupant). Relationship roles (landlord,
 * tenant) need it; staff roles leave it empty.
 */
export const invitations = identity.table(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull(),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    ...scopeColumns(),
    partyId: uuid("party_id"),
    /** Contractor contact the login is for (contractor role). Its foreign key is declared in migration 0059 (contractors imports identity). */
    contractorContactId: uuid("contractor_contact_id"),
    /** How to address the person until they accept (they confirm their own name then). */
    displayName: text("display_name"),
    /** Copied to the membership when the invitation is redeemed (migration 0071 trigger). */
    phone: text("phone"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    invitedBy: uuid("invited_by").references(() => users.id),
    sentCount: integer("sent_count").notNull().default(1),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }).notNull().defaultNow(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
    redeemedBy: uuid("redeemed_by").references(() => users.id),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id),
    ...actorColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("invitations_token_hash_key").on(t.tokenHash),
    unique("invitations_org_id_key").on(t.organizationId, t.id),
    uniqueIndex("invitations_open_per_email_idx")
      .on(t.organizationId, t.email)
      .where(sql`${t.redeemedAt} is null and ${t.revokedAt} is null`),
    check("invitations_email_normalized", sql`${t.email} = lower(btrim(${t.email})) and position('@' in ${t.email}) > 1`),
    check("invitations_token_hash_format", sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("invitations_scope_shape", scopeShape(t)),
    check("invitations_single_outcome", sql`not (${t.redeemedAt} is not null and ${t.revokedAt} is not null)`),
    check("invitations_one_record", sql`${t.partyId} is null or ${t.contractorContactId} is null`),
    check("invitations_phone_digits", sql`${t.phone} is null or ${t.phone} ~ '^[0-9]{7,15}$'`),
    check("invitations_expiry_after_creation", sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      "invitations_display_name_length",
      sql`${t.displayName} is null or char_length(btrim(${t.displayName})) between 1 and 200`,
    ),
    foreignKey({
      name: "invitations_party_fk",
      columns: [t.organizationId, t.partyId],
      foreignColumns: [parties.organizationId, parties.id],
    }),
    foreignKey({
      name: "invitations_property_fk",
      columns: [t.organizationId, t.propertyId],
      foreignColumns: [properties.organizationId, properties.id],
    }),
    foreignKey({
      name: "invitations_property_group_fk",
      columns: [t.organizationId, t.propertyGroupId],
      foreignColumns: [propertyGroups.organizationId, propertyGroups.id],
    }),
    foreignKey({ name: "invitations_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "invitations_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
  ],
);

/**
 * Parties are people or companies known to an organization (owners,
 * occupants, later contractor contacts). They do not need a login.
 */
export const parties = identity.table(
  "parties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    partyType: text("party_type", { enum: PARTY_TYPES }).notNull(),
    displayName: text("display_name").notNull(),
    legalName: text("legal_name"),
    email: text("email"),
    phone: text("phone"),
    ...actorColumns(),
    ...archiveColumns(),
    ...timestamps(),
  },
  (t) => [
    unique("parties_org_id_key").on(t.organizationId, t.id),
    index("parties_org_name_idx").on(t.organizationId, t.displayName),
    check("parties_type_check", sql`${t.partyType} in (${inList(PARTY_TYPES)})`),
    foreignKey({ name: "parties_created_by_fk", columns: [t.createdBy], foreignColumns: [users.id] }),
    foreignKey({ name: "parties_updated_by_fk", columns: [t.updatedBy], foreignColumns: [users.id] }),
    foreignKey({ name: "parties_archived_by_fk", columns: [t.archivedBy], foreignColumns: [users.id] }),
  ],
);

/** Links a party to the login of the person it represents (at most one per org). */
export const partyUsers = identity.table(
  "party_users",
  {
    partyId: uuid("party_id").primaryKey(),
    organizationId: uuid("organization_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
    linkedBy: uuid("linked_by").references(() => users.id),
  },
  (t) => [
    unique("party_users_org_user_key").on(t.organizationId, t.userId),
    foreignKey({
      name: "party_users_party_fk",
      columns: [t.organizationId, t.partyId],
      foreignColumns: [parties.organizationId, parties.id],
    }),
  ],
);

/** "revoked": Google refused the token (the person removed access); they connect again. */
export const GOOGLE_STATUSES = ["active", "revoked"] as const;
export const CALENDAR_SOURCE_TYPES = ["visit", "inspection", "service"] as const;

/**
 * A person's own Google connection (one per person, across workspaces): send
 * email from their Gmail and keep a Dwello calendar in their Google Calendar.
 * The refresh token is AES-256-GCM ciphertext bound to the user id; the key
 * lives only in the app's environment, never in the database.
 */
/** A person's own email settings (self only; no other member reads them). */
export const emailSettings = identity.table("email_settings", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id),
  /** Daily email of new notifications to the person's own address. Off until they turn it on. */
  dailyEmail: boolean("daily_email").notNull().default(false),
  dailyEmailSentAt: timestamp("daily_email_sent_at", { withTimezone: true }),
  ...timestamps(),
});

export const googleConnections = identity.table(
  "google_connections",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id),
    googleSubject: text("google_subject").notNull(),
    googleEmail: text("google_email").notNull(),
    scopes: text("scopes").array().notNull(),
    refreshToken: bytea("refresh_token").notNull(),
    status: text("status", { enum: GOOGLE_STATUSES }).notNull().default("active"),
    calendarId: text("calendar_id"),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    syncError: text("sync_error"),
    /** Daily email of new notifications, from and to the person's own Gmail. Off until they turn it on. */
    emailDigest: boolean("email_digest").notNull().default(false),
    digestSentAt: timestamp("digest_sent_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    check("google_connections_status_check", sql`${t.status} in (${inList(GOOGLE_STATUSES)})`),
    check("google_connections_token_size", sql`octet_length(${t.refreshToken}) between 29 and 4096`),
    check("google_connections_error_length", sql`${t.syncError} is null or char_length(${t.syncError}) <= 200`),
  ],
);

/** Which Google Calendar event mirrors which visit, inspection or service occurrence, per person. */
export const googleCalendarEvents = identity.table(
  "google_calendar_events",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => googleConnections.userId, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    sourceType: text("source_type", { enum: CALENDAR_SOURCE_TYPES }).notNull(),
    sourceId: uuid("source_id").notNull(),
    googleEventId: text("google_event_id").notNull(),
    contentHash: text("content_hash").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "google_calendar_events_pkey", columns: [t.userId, t.sourceType, t.sourceId] }),
    check("google_calendar_events_source_check", sql`${t.sourceType} in (${inList(CALENDAR_SOURCE_TYPES)})`),
  ],
);

/** How long an email change link works. */
export const EMAIL_CHANGE_LIFETIME_HOURS = 24;

/**
 * Email address changes (spec 3: verified email). The person or a manager
 * asks for one; a link goes to the new address only, and the address changes
 * when that link is used. Only the SHA-256 hash of the link's token is kept.
 * Rows stay as history once confirmed or cancelled.
 */
export const emailChanges = identity.table(
  "email_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    newEmail: text("new_email").notNull(),
    tokenHash: text("token_hash").notNull(),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("email_changes_token_hash_key").on(t.tokenHash),
    unique("email_changes_org_id_key").on(t.organizationId, t.id),
    index("email_changes_user_idx").on(t.userId),
    check(
      "email_changes_new_email_normalized",
      sql`${t.newEmail} = lower(btrim(${t.newEmail})) and position('@' in ${t.newEmail}) > 1 and char_length(${t.newEmail}) <= 320`,
    ),
    check("email_changes_token_hash_format", sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("email_changes_one_outcome", sql`${t.confirmedAt} is null or ${t.cancelledAt} is null`),
  ],
);
