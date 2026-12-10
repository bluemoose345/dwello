/**
 * Permission and system-role catalog.
 *
 * This file is the single source of truth for permission codes and the system
 * roles that bundle them. `database/seeds/reference.ts` writes it to
 * identity.permissions / identity.roles / identity.role_permissions, and the
 * policy engine reads the same codes. Anything not granted here is denied.
 */

export const PERMISSIONS = {
  // Portal entry. Holding one of these is what lets a person open that portal.
  "portal.manager.access": { category: "portal", description: "Open the manager portal" },
  "portal.landlord.access": { category: "portal", description: "Open the landlord portal" },
  "portal.tenant.access": { category: "portal", description: "Open the tenant portal" },
  "portal.contractor.access": { category: "portal", description: "Open the contractor portal" },

  // Organization and security administration
  "organization.view": { category: "organization", description: "View organization profile" },
  "organization.manage": { category: "organization", description: "Edit organization settings", security: true },
  "organization.export": { category: "organization", description: "Download a backup of all workspace data", security: true },
  "organization.import": { category: "organization", description: "Import contacts and work orders from spreadsheets", security: true },
  "membership.view": { category: "security", description: "View members of the organization" },
  "membership.invite": { category: "security", description: "Invite people to the organization", security: true },
  "membership.manage": { category: "security", description: "Suspend, reactivate or end memberships", security: true },
  "role.view": { category: "security", description: "View roles and assignments" },
  "role.assign": { category: "security", description: "Grant and revoke scoped role assignments", security: true },
  "audit.view": { category: "security", description: "View the audit log", security: true },

  // Portfolio
  "property.view": { category: "portfolio", description: "View properties" },
  "property.create": { category: "portfolio", description: "Create properties" },
  "property.edit": { category: "portfolio", description: "Edit properties" },
  "property.archive": { category: "portfolio", description: "Archive properties" },
  "unit.view": { category: "portfolio", description: "View units" },
  "unit.create": { category: "portfolio", description: "Create units" },
  "unit.edit": { category: "portfolio", description: "Edit units" },
  "unit.archive": { category: "portfolio", description: "Archive units" },
  "occupancy.view": { category: "portfolio", description: "View occupancies and household members" },
  "occupancy.manage": { category: "portfolio", description: "Start, change and end occupancies" },
  "party.view": { category: "portfolio", description: "View people and companies (parties)" },
  "party.manage": { category: "portfolio", description: "Create and edit parties" },

  // Maintenance
  "request.view": { category: "maintenance", description: "View maintenance requests" },
  "request.create": { category: "maintenance", description: "Report maintenance problems" },
  "request.comment": { category: "maintenance", description: "Reply on maintenance requests" },
  "request.triage": { category: "maintenance", description: "Triage requests: priority, status and internal notes" },

  "work_order.view": { category: "maintenance", description: "View work orders" },
  "work_order.manage": { category: "maintenance", description: "Create, assign and progress work orders" },
  "appointment.respond": { category: "maintenance", description: "Confirm visits or ask for another time" },

  // Contractor directory (organization-wide)
  "contractor.view": { category: "contractors", description: "View the contractor directory" },
  "contractor.manage": { category: "contractors", description: "Add and edit contractors, contacts and compliance" },

  // Finance (spec 6). Never held by tenants or technicians.
  "quote.view": { category: "finance", description: "View contractor quotes" },
  "quote.manage": { category: "finance", description: "Request, record, select and decline quotes" },
  "work_order.authorize": { category: "finance", description: "Authorize work within the property's approval limits" },
  "approval.view": { category: "finance", description: "View approval requests" },
  "approval.request": { category: "finance", description: "Ask for approval of work above the limits" },
  "approval.decide": { category: "finance", description: "Approve, decline or question work", security: true },
  "approval.policy.manage": { category: "finance", description: "Set a property's approval limits", security: true },
  "invoice.view": { category: "finance", description: "View contractor invoices" },
  "invoice.manage": { category: "finance", description: "Record and void contractor invoices" },
  "invoice.verify": { category: "finance", description: "Verify or dispute contractor invoices" },
  "budget.view": { category: "finance", description: "View property budgets and spend" },
  "budget.manage": { category: "finance", description: "Set and revise property budgets" },
  "payment.manage": { category: "finance", description: "Record and reverse payments and credits" },
  "rent.view": { category: "finance", description: "View rent charges and payments" },
  "rent.import": { category: "finance", description: "Import rent charges and payments" },

  // Documents (spec 11). Owners and tenants also need a grant on each document.
  "document.view": { category: "documents", description: "View documents" },
  "document.manage": { category: "documents", description: "Upload, share and archive documents" },

  // Conversations (spec 11). Owners and tenants only reach conversations of their own kind.
  "message.view": { category: "messaging", description: "Read conversations" },
  "message.send": { category: "messaging", description: "Start conversations and send messages" },

  // Assets and warranties (spec 10). Owners see the assets of their properties.
  "asset.view": { category: "assets", description: "View assets, warranties and claims" },
  "asset.manage": { category: "assets", description: "Add and change assets, warranties and claims" },

  // Preventive maintenance (spec 10). Owners see the schedules of their properties.
  "preventive.view": { category: "preventive", description: "View service schedules and what is due" },
  "preventive.manage": { category: "preventive", description: "Add and change service schedules; create their work orders" },

  // Inspections (spec 10). Owners see their properties' inspections; tenants their own home's finished ones.
  "inspection.view": { category: "inspections", description: "View inspections and their results" },
  "inspection.manage": { category: "inspections", description: "Schedule and record inspections; change templates" },

  // Contractor portal (spec 3, Phase 6). Only ever reach jobs of the contractor
  // company the login is linked to; staff hold them only to grant the role.
  "job.view": { category: "contractor_portal", description: "See your company's jobs and visits" },
  "job.update": { category: "contractor_portal", description: "Confirm visits and report progress and completion" },
  "job.quote": { category: "contractor_portal", description: "Send quotes for your company" },
  "job.invoice": { category: "contractor_portal", description: "Send invoices for your company" },

  // Automation (spec 11). Rules and their history are organization-wide.
  "automation.view": { category: "automation", description: "View reminder rules and history" },
  "automation.manage": { category: "automation", description: "Change reminder rules and run them" },
} as const satisfies Record<string, { category: string; description: string; security?: boolean }>;

export type PermissionCode = keyof typeof PERMISSIONS;

export const PERMISSION_CODES = Object.keys(PERMISSIONS) as PermissionCode[];

export function isPermissionCode(value: string): value is PermissionCode {
  return Object.prototype.hasOwnProperty.call(PERMISSIONS, value);
}

/** Where a role assignment applies. Typed columns back each scope in the database. */
export type ScopeType = "organization" | "property_group" | "property";

/**
 * A relationship role only applies to records the person is related to:
 * - "ownership": properties owned by a party linked to the user, during the ownership period
 * - "occupancy": units (and their property) in a current occupancy the user's party belongs to
 * - "contractor": jobs, visits, quotes and invoices of the contractor company whose contact is linked to the user
 * Relationship roles are assigned at organization scope; the relationship narrows them.
 */
export type RoleRelationship = "ownership" | "occupancy" | "contractor";

export type Portal = "manager" | "landlord" | "tenant" | "contractor";

export interface SystemRoleDefinition {
  key: string;
  name: string;
  description: string;
  portal: Portal;
  assignableScopes: readonly ScopeType[];
  relationship: RoleRelationship | null;
  permissions: readonly PermissionCode[];
}

const PORTFOLIO_READ: PermissionCode[] = ["property.view", "unit.view", "occupancy.view", "party.view"];
// appointment.respond only acts for occupants (the service requires an occupancy basis); staff
// hold it so they can grant the tenant role without exceeding their own authority.
const MAINTENANCE_ALL: PermissionCode[] = ["request.view", "request.create", "request.comment", "request.triage", "work_order.view", "work_order.manage", "appointment.respond"];
const CONTRACTORS_ALL: PermissionCode[] = ["contractor.view", "contractor.manage"];
const QUOTES_ALL: PermissionCode[] = ["quote.view", "quote.manage"];
const APPROVALS_STAFF: PermissionCode[] = ["approval.view", "approval.request"];
const INVOICES_ALL: PermissionCode[] = ["invoice.view", "invoice.manage", "invoice.verify", "payment.manage"];
const BUDGETS_ALL: PermissionCode[] = ["budget.view", "budget.manage"];
const RENT_ALL: PermissionCode[] = ["rent.view", "rent.import"];
const DOCUMENTS_ALL: PermissionCode[] = ["document.view", "document.manage"];
const MESSAGES_ALL: PermissionCode[] = ["message.view", "message.send"];
// Held by staff who grant the contractor role (a grantor must hold every record permission they hand out).
const JOBS_ALL: PermissionCode[] = ["job.view", "job.update", "job.quote", "job.invoice"];
const ASSETS_ALL: PermissionCode[] = ["asset.view", "asset.manage", "preventive.view", "preventive.manage", "inspection.view", "inspection.manage"];

const PORTFOLIO_WRITE: PermissionCode[] = [
  "property.create",
  "property.edit",
  "property.archive",
  "unit.create",
  "unit.edit",
  "unit.archive",
  "occupancy.manage",
  "party.manage",
];

export const SYSTEM_ROLES = [
  {
    key: "org_admin",
    name: "Administrator",
    description: "Organization configuration, membership, roles and authorized properties.",
    portal: "manager",
    assignableScopes: ["organization"],
    relationship: null,
    permissions: [
      "portal.manager.access",
      "organization.view",
      "organization.manage",
      "organization.export",
      "organization.import",
      "membership.view",
      "membership.invite",
      "membership.manage",
      "role.view",
      "role.assign",
      "audit.view",
      ...PORTFOLIO_READ,
      ...PORTFOLIO_WRITE,
      ...MAINTENANCE_ALL,
      ...CONTRACTORS_ALL,
      ...QUOTES_ALL,
      ...APPROVALS_STAFF,
      "work_order.authorize",
      "approval.decide",
      "approval.policy.manage",
      ...INVOICES_ALL,
      ...RENT_ALL,
      ...BUDGETS_ALL,
      ...DOCUMENTS_ALL,
      ...MESSAGES_ALL,
      ...ASSETS_ALL,
      ...JOBS_ALL,
      "automation.view",
      "automation.manage",
    ],
  },
  {
    key: "property_manager",
    name: "Property Manager",
    description: "Assigned portfolio: operational records, contractor coordination and tenant communication.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: [
      "portal.manager.access",
      "organization.view",
      "membership.view",
      ...PORTFOLIO_READ,
      ...PORTFOLIO_WRITE,
      ...MAINTENANCE_ALL,
      ...CONTRACTORS_ALL,
      ...QUOTES_ALL,
      ...APPROVALS_STAFF,
      "work_order.authorize",
      ...INVOICES_ALL,
      ...RENT_ALL,
      ...BUDGETS_ALL,
      ...DOCUMENTS_ALL,
      ...MESSAGES_ALL,
      ...ASSETS_ALL,
      "automation.view",
    ],
  },
  {
    key: "maintenance_coordinator",
    name: "Maintenance Coordinator",
    description: "Assigned requests and jobs, quotes, scheduling and follow-up.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "organization.view", ...PORTFOLIO_READ, ...MAINTENANCE_ALL, ...CONTRACTORS_ALL, ...QUOTES_ALL, ...APPROVALS_STAFF, ...DOCUMENTS_ALL, ...MESSAGES_ALL, ...ASSETS_ALL],
  },
  {
    key: "technician",
    name: "Technician",
    description: "Assigned jobs only; no unrelated financial data.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "property.view", "unit.view", "contractor.view", "asset.view", "preventive.view", "inspection.view"],
  },
  {
    key: "admin_assistant",
    name: "Administrative Assistant",
    description: "Delegated records and communications.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: [
      "portal.manager.access",
      "organization.view",
      ...PORTFOLIO_READ,
      "request.view",
      "request.create",
      "request.comment",
      "work_order.view",
      "contractor.view",
      "asset.view",
      "preventive.view",
      "inspection.view",
      ...DOCUMENTS_ALL,
      ...MESSAGES_ALL,
    ],
  },
  {
    key: "accounts_officer",
    name: "Accounts Officer",
    description: "Authorized quotes, invoices, verification and payments.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "organization.view", "property.view", "unit.view", "work_order.view", "contractor.view", "quote.view", "approval.view", ...INVOICES_ALL, ...RENT_ALL, ...BUDGETS_ALL, ...DOCUMENTS_ALL, "asset.view", "preventive.view"],
  },
  {
    key: "auditor",
    name: "Auditor",
    description: "Explicitly scoped, read-only access to records and the audit log.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "organization.view", "audit.view", ...PORTFOLIO_READ, "request.view", "work_order.view", "contractor.view", "quote.view", "approval.view", "invoice.view", "rent.view", "budget.view", "document.view", "message.view", "automation.view", "asset.view", "preventive.view", "inspection.view"],
  },
  {
    key: "landlord",
    name: "Landlord",
    description: "Owned or delegated properties during the ownership period.",
    portal: "landlord",
    assignableScopes: ["organization"],
    relationship: "ownership",
    permissions: ["portal.landlord.access", "property.view", "unit.view", "occupancy.view", "request.view", "work_order.view", "quote.view", "approval.view", "approval.decide", "approval.policy.manage", "invoice.view", ...BUDGETS_ALL, "document.view", ...MESSAGES_ALL, "asset.view", "preventive.view", "inspection.view"],
  },
  {
    key: "tenant",
    name: "Tenant",
    description: "Own current occupancy only. No rates, quotes, invoices or other occupancies.",
    portal: "tenant",
    assignableScopes: ["organization"],
    relationship: "occupancy",
    permissions: ["portal.tenant.access", "property.view", "unit.view", "occupancy.view", "request.view", "request.create", "request.comment", "appointment.respond", "document.view", ...MESSAGES_ALL, "inspection.view"],
  },
  {
    key: "contractor",
    name: "Contractor",
    description: "Own company's jobs only. No other contractors, bids, notes or costs.",
    portal: "contractor",
    assignableScopes: ["organization"],
    relationship: "contractor",
    permissions: ["portal.contractor.access", ...JOBS_ALL],
  },
] as const satisfies readonly SystemRoleDefinition[];

export type SystemRoleKey = (typeof SYSTEM_ROLES)[number]["key"];

export function getSystemRole(key: string): SystemRoleDefinition | undefined {
  return SYSTEM_ROLES.find((role) => role.key === key);
}

export const PORTALS: Record<Portal, { label: string; permission: PermissionCode; path: string }> = {
  manager: { label: "Manager", permission: "portal.manager.access", path: "manager" },
  landlord: { label: "Landlord", permission: "portal.landlord.access", path: "landlord" },
  tenant: { label: "Tenant", permission: "portal.tenant.access", path: "tenant" },
  contractor: { label: "Contractor", permission: "portal.contractor.access", path: "contractor" },
};
