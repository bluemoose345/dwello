import { describe, expect, it } from "vitest";
import { getSystemRole } from "@/server/authz/catalog";
import type { AccessContext, Grant } from "@/server/authz/policy";
import { memberEditRights } from "@/modules/identity/member-profile";

const ORG = { id: "org-a", slug: "a", name: "A", timezone: "America/New_York", currency: "USD" };

function grant(roleKey: string, scope: Partial<Grant> = {}): Grant {
  const role = getSystemRole(roleKey);
  if (!role) throw new Error(`unknown role ${roleKey}`);
  return {
    assignmentId: `${roleKey}-${scope.propertyId ?? "org"}`,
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
    userId: "viewer",
    membershipId: "m-viewer",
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

const admin = context({ grants: [grant("org_admin")] });
const pmP1 = context({ grants: [grant("property_manager", { scopeType: "property", propertyId: "p1" })] });
const pmAll = context({ grants: [grant("property_manager")] });
const coordinator = context({ grants: [grant("maintenance_coordinator")] });

const tenantP1 = context({ userId: "t", grants: [grant("tenant")], occupiedUnits: new Map([["u1", "p1"]]) });
const tenantP1P2 = context({ userId: "t", grants: [grant("tenant")], occupiedUnits: new Map([["u1", "p1"], ["u2", "p2"]]) });
const landlordP1 = context({ userId: "l", grants: [grant("landlord")], ownedPropertyIds: new Set(["p1"]) });
const movedOut = context({ userId: "t", grants: [grant("tenant")] });
const technician = context({ userId: "s", grants: [grant("technician", { scopeType: "property", propertyId: "p1" })] });
const tenantAndStaff = context({ userId: "x", grants: [grant("tenant"), grant("technician")], occupiedUnits: new Map([["u1", "p1"]]) });

const facts = { isYou: false, ended: false, otherWorkspaces: false };

describe("who may change a member's name, phone and email", () => {
  it("lets administrators change anyone", () => {
    for (const target of [tenantP1, landlordP1, technician, movedOut, null]) {
      expect(memberEditRights(admin, target, facts)).toEqual({ phone: true, profile: true });
    }
  });

  it("lets property managers change tenants and landlords of their own properties only", () => {
    expect(memberEditRights(pmP1, tenantP1, facts)).toEqual({ phone: true, profile: true });
    expect(memberEditRights(pmP1, landlordP1, facts)).toEqual({ phone: true, profile: true });
    expect(memberEditRights(pmAll, tenantP1P2, facts)).toEqual({ phone: true, profile: true });
    // Renting somewhere else too: every property must be covered.
    expect(memberEditRights(pmP1, tenantP1P2, facts)).toEqual({ phone: false, profile: false });
    expect(memberEditRights(pmP1, movedOut, facts)).toEqual({ phone: false, profile: false });
    expect(memberEditRights(pmAll, technician, facts)).toEqual({ phone: false, profile: false });
    expect(memberEditRights(pmAll, tenantAndStaff, facts)).toEqual({ phone: false, profile: false });
    expect(memberEditRights(pmAll, null, facts)).toEqual({ phone: false, profile: false });
  });

  it("gives other roles nothing", () => {
    expect(memberEditRights(coordinator, tenantP1, facts)).toEqual({ phone: false, profile: false });
    expect(memberEditRights(tenantP1, landlordP1, facts)).toEqual({ phone: false, profile: false });
  });

  it("keeps the name and email of people in other workspaces with them", () => {
    expect(memberEditRights(admin, tenantP1, { ...facts, otherWorkspaces: true })).toEqual({ phone: true, profile: false });
    expect(memberEditRights(pmP1, tenantP1, { ...facts, otherWorkspaces: true })).toEqual({ phone: true, profile: false });
  });

  it("leaves your own name and email to Account, and ended memberships alone", () => {
    expect(memberEditRights(admin, admin, { ...facts, isYou: true })).toEqual({ phone: true, profile: false });
    expect(memberEditRights(admin, tenantP1, { ...facts, ended: true })).toEqual({ phone: false, profile: false });
  });
});
