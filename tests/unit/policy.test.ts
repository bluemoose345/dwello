import { describe, expect, it } from "vitest";
import { getSystemRole, PERMISSION_CODES, SYSTEM_ROLES, type PermissionCode } from "@/server/authz/catalog";
import {
  accessBasis,
  actsForContractor,
  can,
  decideRoleAssignment,
  holdsAnywhere,
  holdsAsContractor,
  holdsAsStaff,
  propertyFilter,
  unitFilter,
  type AccessContext,
  type Grant,
} from "@/server/authz/policy";

const ORG = { id: "org-a", slug: "a", name: "A", timezone: "America/New_York", currency: "USD" };

function grant(roleKey: string, scope: Partial<Grant> = {}): Grant {
  const role = getSystemRole(roleKey);
  if (!role) throw new Error(`unknown role ${roleKey}`);
  return {
    assignmentId: `${roleKey}-${scope.propertyId ?? scope.propertyGroupId ?? "org"}`,
    roleKey,
    relationship: role.relationship,
    scopeType: "organization",
    propertyId: null,
    propertyGroupId: null,
    permissions: new Set(role.permissions),
    ...scope,
  };
}

function context(overrides: Partial<AccessContext> = {}): AccessContext {
  return {
    userId: "user-1",
    membershipId: "membership-1",
    organization: ORG,
    grants: [],
    groupProperties: new Map(),
    ownedPropertyIds: new Set(),
    occupiedUnits: new Map(),
    occupancies: new Map(),
    partyId: null,
    contractorIds: new Set(),
    contractorContactId: null,
    ...overrides,
  };
}

const P1 = { kind: "property", propertyId: "p1" } as const;
const P2 = { kind: "property", propertyId: "p2" } as const;

describe("catalog", () => {
  it("only uses known permission codes", () => {
    const known = new Set<string>(PERMISSION_CODES);
    for (const role of SYSTEM_ROLES) {
      for (const permission of role.permissions) expect(known.has(permission)).toBe(true);
    }
  });

  it("gives contractors only their portal and job permissions", () => {
    const contractor = getSystemRole("contractor")!;
    expect(contractor.relationship).toBe("contractor");
    for (const permission of contractor.permissions) expect(permission === "portal.contractor.access" || permission.startsWith("job.")).toBe(true);
    // No other role uses job permissions except the administrator, who grants the contractor role.
    for (const role of SYSTEM_ROLES) {
      if (role.key === "contractor" || role.key === "org_admin") continue;
      expect(role.permissions.some((permission) => permission.startsWith("job."))).toBe(false);
    }
  });

  it("gives tenants no security, write or audit permissions", () => {
    const tenant = getSystemRole("tenant")!;
    const forbidden: PermissionCode[] = ["property.create", "property.edit", "role.assign", "membership.view", "audit.view", "party.view"];
    for (const permission of forbidden) expect(tenant.permissions).not.toContain(permission);
  });
});

describe("default deny", () => {
  it("denies everything with no grants", () => {
    const ctx = context();
    for (const permission of PERMISSION_CODES) {
      expect(can(ctx, permission)).toBe(false);
      expect(can(ctx, permission, P1)).toBe(false);
      expect(holdsAnywhere(ctx, permission)).toBe(false);
    }
    expect(propertyFilter(ctx, "property.view")).toEqual({ all: false, propertyIds: new Set() });
  });

  it("denies permissions the role does not include", () => {
    const ctx = context({ grants: [grant("technician")] });
    expect(can(ctx, "property.view", P1)).toBe(true);
    expect(can(ctx, "property.create")).toBe(false);
    expect(can(ctx, "occupancy.view", P1)).toBe(false);
  });
});

describe("scoped role assignments", () => {
  it("organization scope covers every property", () => {
    const ctx = context({ grants: [grant("property_manager")] });
    expect(can(ctx, "property.edit", P1)).toBe(true);
    expect(can(ctx, "property.edit", P2)).toBe(true);
    expect(propertyFilter(ctx, "property.view")).toEqual({ all: true });
  });

  it("property scope covers only that property and not organization-level actions", () => {
    const ctx = context({ grants: [grant("property_manager", { scopeType: "property", propertyId: "p1" })] });
    expect(can(ctx, "property.edit", P1)).toBe(true);
    expect(can(ctx, "property.edit", P2)).toBe(false);
    expect(can(ctx, "property.create")).toBe(false);
    expect(propertyFilter(ctx, "property.view")).toEqual({ all: false, propertyIds: new Set(["p1"]) });
  });

  it("property group scope follows group membership", () => {
    const ctx = context({
      grants: [grant("maintenance_coordinator", { scopeType: "property_group", propertyGroupId: "g1" })],
      groupProperties: new Map([["g1", new Set(["p1", "p3"])]]),
    });
    expect(can(ctx, "unit.view", { kind: "unit", propertyId: "p3", unitId: "u9" })).toBe(true);
    expect(can(ctx, "unit.view", P2)).toBe(false);
  });
});

describe("relationship roles", () => {
  it("landlords see only properties they currently own", () => {
    const ctx = context({ grants: [grant("landlord")], ownedPropertyIds: new Set(["p1"]) });
    expect(accessBasis(ctx, "property.view", P1)).toBe("owner");
    expect(can(ctx, "property.view", P2)).toBe(false);
    expect(can(ctx, "property.view")).toBe(false);
    expect(unitFilter(ctx, "unit.view", "p1")).toEqual({ all: true });
  });

  it("a landlord role without ownership sees nothing", () => {
    const ctx = context({ grants: [grant("landlord")] });
    expect(propertyFilter(ctx, "property.view")).toEqual({ all: false, propertyIds: new Set() });
  });

  it("tenants see their own unit and building only", () => {
    const ctx = context({ grants: [grant("tenant")], occupiedUnits: new Map([["u204", "p1"]]) });
    expect(accessBasis(ctx, "property.view", P1)).toBe("occupant");
    expect(can(ctx, "unit.view", { kind: "unit", propertyId: "p1", unitId: "u204" })).toBe(true);
    expect(can(ctx, "unit.view", { kind: "unit", propertyId: "p1", unitId: "u101" })).toBe(false);
    expect(unitFilter(ctx, "unit.view", "p1")).toEqual({ all: false, unitIds: new Set(["u204"]) });
    expect(can(ctx, "property.view", P2)).toBe(false);
  });

  it("a unit id from another property does not match", () => {
    const ctx = context({ grants: [grant("tenant")], occupiedUnits: new Map([["u204", "p1"]]) });
    expect(can(ctx, "unit.view", { kind: "unit", propertyId: "p2", unitId: "u204" })).toBe(false);
  });

  it("staff access outranks relationship access", () => {
    const ctx = context({
      grants: [grant("tenant"), grant("auditor", { scopeType: "property", propertyId: "p1" })],
      occupiedUnits: new Map([["u204", "p1"]]),
    });
    expect(accessBasis(ctx, "property.view", P1)).toBe("staff");
  });
});

describe("granting roles", () => {
  const admin = () => context({ grants: [grant("org_admin")] });
  const propertyManager = getSystemRole("property_manager")!;
  const orgAdmin = getSystemRole("org_admin")!;
  const tenant = getSystemRole("tenant")!;

  it("lets an organization admin grant a property-scoped manager role", () => {
    expect(decideRoleAssignment(admin(), propertyManager, { scopeType: "property", propertyId: "p1" }, "membership-2")).toEqual({
      allowed: true,
    });
  });

  it("prevents self-escalation", () => {
    expect(decideRoleAssignment(admin(), propertyManager, { scopeType: "organization" }, "membership-1")).toEqual({
      allowed: false,
      reason: "self_assignment",
    });
  });

  it("requires role.assign", () => {
    const manager = context({ grants: [grant("property_manager")] });
    expect(decideRoleAssignment(manager, getSystemRole("technician")!, { scopeType: "organization" }, "m2")).toEqual({
      allowed: false,
      reason: "missing_role_assign",
    });
  });

  it("never grants beyond the grantor's own authority", () => {
    // A hypothetical delegated admin who may assign roles for one property but lacks portal/permission breadth.
    const limited = context({
      grants: [
        {
          ...grant("auditor", { scopeType: "property", propertyId: "p1" }),
          permissions: new Set<PermissionCode>(["role.assign", "property.view", "unit.view"]),
        },
      ],
    });
    expect(decideRoleAssignment(limited, propertyManager, { scopeType: "property", propertyId: "p1" }, "m2")).toEqual({
      allowed: false,
      reason: "exceeds_authority",
    });
  });

  it("does not let a property-scoped grant cover an organization-wide assignment", () => {
    const scopedAdmin = context({
      grants: [{ ...grant("org_admin"), scopeType: "property", propertyId: "p1" }],
    });
    expect(decideRoleAssignment(scopedAdmin, propertyManager, { scopeType: "organization" }, "m2")).toEqual({
      allowed: false,
      reason: "missing_role_assign",
    });
    expect(decideRoleAssignment(scopedAdmin, propertyManager, { scopeType: "property", propertyId: "p1" }, "m2")).toEqual({
      allowed: true,
    });
  });

  it("rejects scopes the role does not allow", () => {
    expect(decideRoleAssignment(admin(), orgAdmin, { scopeType: "property", propertyId: "p1" }, "m2")).toEqual({
      allowed: false,
      reason: "scope_not_assignable",
    });
    expect(decideRoleAssignment(admin(), tenant, { scopeType: "property", propertyId: "p1" }, "m2")).toEqual({
      allowed: false,
      reason: "scope_not_assignable",
    });
  });

  it("rejects malformed scopes", () => {
    expect(decideRoleAssignment(admin(), propertyManager, { scopeType: "property" }, "m2")).toEqual({
      allowed: false,
      reason: "invalid_scope",
    });
    expect(
      decideRoleAssignment(admin(), propertyManager, { scopeType: "organization", propertyId: "p1" }, "m2"),
    ).toEqual({ allowed: false, reason: "invalid_scope" });
  });

  it("lets an organization admin give landlord and tenant logins without using those portals", () => {
    expect(decideRoleAssignment(admin(), tenant, { scopeType: "organization" }, "m2")).toEqual({ allowed: true });
    expect(decideRoleAssignment(admin(), getSystemRole("landlord")!, { scopeType: "organization" }, "m2")).toEqual({ allowed: true });
  });

  it("still compares every record permission in a landlord or tenant role", () => {
    const narrowAdmin = context({
      grants: [
        {
          ...grant("org_admin"),
          permissions: new Set<PermissionCode>(["role.assign", "property.view", "unit.view"]),
        },
      ],
    });
    expect(decideRoleAssignment(narrowAdmin, tenant, { scopeType: "organization" }, "m2")).toEqual({
      allowed: false,
      reason: "exceeds_authority",
    });
  });

  it("does not let relationship access be delegated", () => {
    const landlordWithAssign = context({
      grants: [{ ...grant("landlord"), permissions: new Set<PermissionCode>([...getSystemRole("landlord")!.permissions, "role.assign"]) }],
      ownedPropertyIds: new Set(["p1"]),
    });
    expect(decideRoleAssignment(landlordWithAssign, getSystemRole("technician")!, { scopeType: "property", propertyId: "p1" }, "m2")).toEqual({
      allowed: false,
      reason: "missing_role_assign",
    });
  });
});

describe("contractor logins", () => {
  const contractor = (contractorIds: string[] = ["c1"]) => context({ grants: [grant("contractor")], contractorIds: new Set(contractorIds), contractorContactId: "k1" });

  it("never reach properties, units or staff screens", () => {
    const ctx = contractor();
    for (const permission of getSystemRole("contractor")!.permissions) {
      expect(accessBasis(ctx, permission, { kind: "property", propertyId: "p1" })).toBeNull();
      expect(accessBasis(ctx, permission, { kind: "unit", propertyId: "p1", unitId: "u1" })).toBeNull();
      expect(can(ctx, permission)).toBe(false);
      expect(holdsAsStaff(ctx, permission)).toBe(false);
      expect(propertyFilter(ctx, permission)).toEqual({ all: false, propertyIds: new Set() });
    }
    expect(holdsAnywhere(ctx, "portal.contractor.access")).toBe(true);
    expect(holdsAnywhere(ctx, "work_order.view")).toBe(false);
  });

  it("act only for their own company, and only while linked", () => {
    expect(holdsAsContractor(contractor(), "job.view")).toBe(true);
    expect(actsForContractor(contractor(), "job.view", "c1")).toBe(true);
    expect(actsForContractor(contractor(), "job.view", "c2")).toBe(false);
    expect(actsForContractor(contractor(), "job.view", null)).toBe(false);
    expect(holdsAsContractor(contractor([]), "job.view")).toBe(false);
    expect(actsForContractor(contractor([]), "job.view", "c1")).toBe(false);
  });

  it("are not reached by staff who hold the job permissions to grant the role", () => {
    const admin = context({ grants: [grant("org_admin")], contractorIds: new Set(["c1"]) });
    expect(holdsAsContractor(admin, "job.view")).toBe(false);
    expect(actsForContractor(admin, "job.view", "c1")).toBe(false);
  });

  it("can be given by an administrator but not by a property manager", () => {
    const role = getSystemRole("contractor")!;
    expect(decideRoleAssignment(context({ grants: [grant("org_admin")] }), role, { scopeType: "organization" }, "m2")).toEqual({ allowed: true });
    const managerWithAssign = context({
      grants: [{ ...grant("property_manager"), permissions: new Set<PermissionCode>([...getSystemRole("property_manager")!.permissions, "role.assign"]) }],
    });
    expect(decideRoleAssignment(managerWithAssign, role, { scopeType: "organization" }, "m2")).toEqual({ allowed: false, reason: "exceeds_authority" });
    expect(decideRoleAssignment(context({ grants: [grant("org_admin")] }), role, { scopeType: "property", propertyId: "p1" }, "m2")).toEqual({
      allowed: false,
      reason: "scope_not_assignable",
    });
  });
});
