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

  // Organization and security administration
  "organization.view": { category: "organization", description: "View organization profile" },
  "organization.manage": { category: "organization", description: "Edit organization settings", security: true },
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
 * Relationship roles are assigned at organization scope; the relationship narrows them.
 */
export type RoleRelationship = "ownership" | "occupancy";

export type Portal = "manager" | "landlord" | "tenant";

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
    name: "Organization administrator",
    description: "Organization configuration, membership, roles and authorized properties.",
    portal: "manager",
    assignableScopes: ["organization"],
    relationship: null,
    permissions: [
      "portal.manager.access",
      "organization.view",
      "organization.manage",
      "membership.view",
      "membership.invite",
      "membership.manage",
      "role.view",
      "role.assign",
      "audit.view",
      ...PORTFOLIO_READ,
      ...PORTFOLIO_WRITE,
    ],
  },
  {
    key: "property_manager",
    name: "Senior / property manager",
    description: "Assigned portfolio: operational records, contractor coordination and tenant communication.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "organization.view", "membership.view", ...PORTFOLIO_READ, ...PORTFOLIO_WRITE],
  },
  {
    key: "maintenance_coordinator",
    name: "Maintenance coordinator",
    description: "Assigned requests and jobs, quotes, scheduling and follow-up.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "organization.view", ...PORTFOLIO_READ],
  },
  {
    key: "technician",
    name: "Technician",
    description: "Assigned jobs only; no unrelated financial data.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "property.view", "unit.view"],
  },
  {
    key: "admin_assistant",
    name: "Administrative assistant",
    description: "Delegated records and communications.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "organization.view", ...PORTFOLIO_READ],
  },
  {
    key: "accounts_officer",
    name: "Accounts officer",
    description: "Authorized quotes, invoices, verification and payments (financial permissions arrive in Phase 3).",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "organization.view", "property.view", "unit.view"],
  },
  {
    key: "auditor",
    name: "Inspector / auditor (read-only)",
    description: "Explicitly scoped, read-only access to records and the audit log.",
    portal: "manager",
    assignableScopes: ["organization", "property_group", "property"],
    relationship: null,
    permissions: ["portal.manager.access", "organization.view", "audit.view", ...PORTFOLIO_READ],
  },
  {
    key: "landlord",
    name: "Landlord / representative",
    description: "Owned or delegated properties during the ownership period.",
    portal: "landlord",
    assignableScopes: ["organization"],
    relationship: "ownership",
    permissions: ["portal.landlord.access", "property.view", "unit.view", "occupancy.view"],
  },
  {
    key: "tenant",
    name: "Tenant / household member",
    description: "Own current occupancy only. No rates, quotes, invoices or other occupancies.",
    portal: "tenant",
    assignableScopes: ["organization"],
    relationship: "occupancy",
    permissions: ["portal.tenant.access", "property.view", "unit.view", "occupancy.view"],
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
};
