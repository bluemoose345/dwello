import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, date, foreignKey, index, pgSchema, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { actorColumns, timestamps } from "@/server/db/columns";
import { organizations, users } from "@/modules/identity/schema";

/**
 * Contractor directory (spec 4): one company record per contractor, shared by
 * every property in the organization, with its contacts and compliance items.
 *
 * Tax identifiers are never stored: a W-9 is tracked only as received and
 * verified. Every table has UNIQUE (organization_id, id) and children use
 * composite keys that include organization_id.
 */
export const contractorsSchema = pgSchema("contractors");

export const CONTRACTOR_TRADES = [
  "plumbing",
  "electrical",
  "hvac",
  "handyman",
  "roofing",
  "masonry",
  "landscaping",
  "pest_control",
  "cleaning",
  "painting",
  "flooring",
  "appliances",
  "locksmith",
  "windows_doors",
  "restoration",
  "fire_safety",
  "snow_removal",
] as const;
export const CONTRACTOR_STATUSES = ["active", "inactive", "do_not_use"] as const;
export const CONTACT_ROLES = ["dispatch", "technician", "billing", "emergency", "other"] as const;
export const COMPLIANCE_TYPES = ["insurance", "workers_comp", "license", "w9", "contract", "certification"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

const actorForeignKeys = (prefix: string, t: { createdBy: AnyPgColumn; updatedBy: AnyPgColumn }) => [
  foreignKey({ name: `${prefix}_created_by_fk`, columns: [t.createdBy], foreignColumns: [users.id] }),
  foreignKey({ name: `${prefix}_updated_by_fk`, columns: [t.updatedBy], foreignColumns: [users.id] }),
];

export const contractors = contractorsSchema.table(
  "contractors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    reference: text("reference").notNull(),
    name: text("name").notNull(),
    trades: text("trades").array().notNull().default(sql`'{}'::text[]`),
    status: text("status").notNull().default("active"),
    phone: text("phone"),
    email: text("email"),
    website: text("website"),
    addressLine1: text("address_line1"),
    city: text("city"),
    region: text("region"),
    postalCode: text("postal_code"),
    /** Takes emergency call-outs. */
    emergencyService: boolean("emergency_service").notNull().default(false),
    /** Staff only. */
    notes: text("notes"),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("contractors_org_id_key").on(t.organizationId, t.id),
    unique("contractors_org_reference_key").on(t.organizationId, t.reference),
    ...actorForeignKeys("contractors", t),
    check("contractors_status_check", sql`${t.status} in (${inList(CONTRACTOR_STATUSES)})`),
    check("contractors_trades_check", sql`${t.trades} <@ array[${inList(CONTRACTOR_TRADES)}]::text[]`),
    check("contractors_name_length", sql`char_length(btrim(${t.name})) between 1 and 200`),
    check("contractors_email_format", sql`${t.email} is null or (${t.email} = lower(btrim(${t.email})) and position('@' in ${t.email}) > 1)`),
    check(
      "contractors_text_lengths",
      sql`coalesce(char_length(${t.phone}), 0) <= 40 and coalesce(char_length(${t.email}), 0) <= 320
        and coalesce(char_length(${t.website}), 0) <= 300 and coalesce(char_length(${t.addressLine1}), 0) <= 200
        and coalesce(char_length(${t.city}), 0) <= 100 and coalesce(char_length(${t.region}), 0) <= 100
        and coalesce(char_length(${t.postalCode}), 0) <= 20 and coalesce(char_length(${t.notes}), 0) <= 4000`,
    ),
    index("contractors_org_status_idx").on(t.organizationId, t.status, t.name),
  ],
);

export const contractorContacts = contractorsSchema.table(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    contractorId: uuid("contractor_id").notNull(),
    name: text("name").notNull(),
    role: text("role").notNull(),
    phone: text("phone"),
    email: text("email"),
    isPrimary: boolean("is_primary").notNull().default(false),
    /** Contacts are retired, never deleted, so history keeps its names. */
    active: boolean("active").notNull().default(true),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("contacts_org_id_key").on(t.organizationId, t.id),
    foreignKey({
      name: "contacts_contractor_fk",
      columns: [t.organizationId, t.contractorId],
      foreignColumns: [contractors.organizationId, contractors.id],
    }),
    ...actorForeignKeys("contacts", t),
    check("contacts_role_check", sql`${t.role} in (${inList(CONTACT_ROLES)})`),
    check("contacts_name_length", sql`char_length(btrim(${t.name})) between 1 and 200`),
    check("contacts_email_format", sql`${t.email} is null or (${t.email} = lower(btrim(${t.email})) and position('@' in ${t.email}) > 1)`),
    check("contacts_text_lengths", sql`coalesce(char_length(${t.phone}), 0) <= 40 and coalesce(char_length(${t.email}), 0) <= 320`),
    uniqueIndex("contacts_one_primary").on(t.organizationId, t.contractorId).where(sql`${t.isPrimary} and ${t.active}`),
    index("contacts_contractor_idx").on(t.organizationId, t.contractorId),
  ],
);

export const complianceItems = contractorsSchema.table(
  "compliance_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    contractorId: uuid("contractor_id").notNull(),
    itemType: text("item_type").notNull(),
    /** Policy or license number. Never a tax identifier. */
    identifier: text("identifier"),
    issuer: text("issuer"),
    expiresOn: date("expires_on"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    verifiedBy: uuid("verified_by").references(() => users.id),
    /** Superseded items stay for history. */
    active: boolean("active").notNull().default(true),
    ...timestamps(),
    ...actorColumns(),
  },
  (t) => [
    unique("compliance_items_org_id_key").on(t.organizationId, t.id),
    foreignKey({
      name: "compliance_items_contractor_fk",
      columns: [t.organizationId, t.contractorId],
      foreignColumns: [contractors.organizationId, contractors.id],
    }),
    ...actorForeignKeys("compliance_items", t),
    check("compliance_items_type_check", sql`${t.itemType} in (${inList(COMPLIANCE_TYPES)})`),
    check("compliance_items_no_w9_number", sql`${t.itemType} <> 'w9' or ${t.identifier} is null`),
    check("compliance_items_verified_pair", sql`(${t.verifiedAt} is null) = (${t.verifiedBy} is null)`),
    check("compliance_items_text_lengths", sql`coalesce(char_length(${t.identifier}), 0) <= 100 and coalesce(char_length(${t.issuer}), 0) <= 200`),
    index("compliance_items_contractor_idx").on(t.organizationId, t.contractorId),
    index("compliance_items_expiry_idx").on(t.organizationId, t.expiresOn),
  ],
);

/**
 * A Dwello login for a contractor contact (contractor portal). One login per
 * contact and one contact per login in an organization; the login reaches
 * only that contact's company's jobs. Written when a contractor invitation is
 * accepted (identity.redeem_invitation).
 */
export const contactUsers = contractorsSchema.table(
  "contact_users",
  {
    contactId: uuid("contact_id").primaryKey(),
    organizationId: uuid("organization_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
    linkedBy: uuid("linked_by").references(() => users.id),
  },
  (t) => [
    unique("contact_users_org_user_key").on(t.organizationId, t.userId),
    foreignKey({
      name: "contact_users_contact_fk",
      columns: [t.organizationId, t.contactId],
      foreignColumns: [contractorContacts.organizationId, contractorContacts.id],
    }),
  ],
);
