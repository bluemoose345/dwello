/** Fictional demo identities for local development (AUTH_PROVIDER=dev). */
export const DEV_USERS = [
  { subject: "alex", name: "Alex Smith", email: "alex.smith@example.test", description: "Organization admin at Greenwood; landlord at Harbor Homes" },
  { subject: "pat", name: "Pat Rivera", email: "pat.rivera@example.test", description: "Property manager for Maple View only" },
  { subject: "jordan", name: "Jordan Lee", email: "jordan.lee@example.test", description: "Landlord of Greenwood Apartments and Maple View" },
  { subject: "emma", name: "Emma Chen", email: "emma.chen@example.test", description: "Tenant, Greenwood Apartments unit 204" },
  { subject: "sam", name: "Sam Ortiz", email: "sam.ortiz@example.test", description: "Organization admin at Harbor Homes" },
] as const;

export const DEV_SUBJECTS: ReadonlySet<string> = new Set(DEV_USERS.map((user) => user.subject));
