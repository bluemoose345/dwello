# Architecture notes (Phase 1 foundation)

This records how the foundation implements the specification and where it deliberately narrows or interprets the
logical model. The specification remains the source of truth.

## Request path

1. **Identity provider** (`server/auth/provider.ts`) proves who the person is and returns a stable subject id.
   Production uses Supabase Auth (`server/auth/supabase.ts`): the session lives in httpOnly cookies, `proxy.ts`
   refreshes it on each request, and every server read verifies the token signature with `getClaims()` (never the
   unverified `getSession()`). Anonymous Supabase sessions are rejected. The local-only development provider
   (`AUTH_PROVIDER=dev`) is disabled in production builds. With neither configured, nobody can sign in.
2. **Dwello identity** (`identity.users`) maps the provider subject to one global user. A SECURITY DEFINER function,
   `identity.resolve_auth_subject`, is the only lookup that runs without a user context. Only `active` users proceed.
3. **Workspace** (`server/auth/workspace.ts`): the URL names one organization. The user must hold an active, in-period
   membership; otherwise the response is 404 so organization ids and slugs cannot be probed. Workspaces are switched
   explicitly and privileges are never merged across organizations.
4. **Database scope** (`server/db/scope.ts`): every query runs in a transaction that does `SET LOCAL ROLE dwello_app`
   (NOBYPASSRLS) and sets `app.user_id` / `app.organization_id` transaction-locally. Row level security is enabled and
   forced on every organization-owned table, so a statement only sees the current organization and only while the
   user's membership is active. Pooled connections cannot carry context between requests.
5. **Policy** (`server/authz/policy.ts`, pure and unit-tested): default deny. A decision needs a role permission from
   an active, unrevoked, in-period assignment whose scope covers the record, or a record relationship.
6. **Services** (`modules/*/service.ts`) apply the policy, return only the fields the caller's access basis allows
   (staff, owner or occupant), write the audit entry and outbox event in the same transaction.
7. **Worker** (`worker/`) leases committed outbox events with `FOR UPDATE SKIP LOCKED`, retries with backoff,
   dead-letters after `max_attempts`, and handlers re-check the actor's access before acting.

## Sign-in and password reset

- **Sign-in** (`app/sign-in/actions.ts`): Supabase checks the password; Dwello then requires an `active`
  `identity.users` row for that Supabase user id, otherwise the Supabase session is ended at once. Errors never say
  whether an email has an account. `identity.record_sign_in` (SECURITY DEFINER, `dwello_app` only) stamps
  `last_sign_in_at`.
- **Reset**: `/forgot-password` always answers "if an account exists, we sent a link". The emailed link lands on
  `/auth/confirm`, which only accepts `type=recovery` and only redirects to same-site paths. `/reset-password` only
  works within 15 minutes of that link being used (the token's `amr` claim), requires 12+ characters, and signs out
  every other session afterwards.
- **Deactivation** takes effect on the next request: every page re-reads the user's status and memberships.
- Public sign-up is off in Supabase; accounts come from administrators (invitations, next pull request).
- Still to do from the spec: multi-factor sign-in for privileged roles.

## Authorization model

- Permissions and system roles live in `server/authz/catalog.ts` and are seeded from it (`npm run db:seed`).
- Portal entry is itself a permission (`portal.manager.access`, `portal.landlord.access`, `portal.tenant.access`).
- **Scoped role assignments** (`identity.role_assignments`): scope is the organization, a property group or a single
  property, held in typed foreign-key columns with a check constraint (no polymorphic ids).
- **Relationship roles**: `landlord` applies only to properties the user's party currently owns
  (`portfolio.property_ownerships`); `tenant` applies only to the unit(s) of the user's current occupancy and their
  property. Move-out (occupancy end) removes access automatically, and a new occupant never inherits it.
- **Temporary access** is an assignment with `effective_until` and a required reason; it expires on its own.
- **No self-escalation**: granting needs `role.assign` covering the scope, the grantor must already hold every
  permission of the role at that scope, nobody can grant to their own membership, and relationship access cannot be
  delegated. Grants, revocations and denied attempts are audited.
- **Field restrictions**: tenants receive a reduced property view (name and address only) and no occupancy status of
  other units.

## Data model notes (spec 12)

- Logical schemas: `identity`, `portfolio`, `audit`, `automation`, `reference` (plus `app` for request-context
  functions). Later phases add `contractors`, `maintenance`, `finance`, and so on.
- Every organization-owned table has `UNIQUE (organization_id, id)` and children reference parents with composite
  foreign keys that include `organization_id`, so cross-organization links are rejected by the database. Buildings and
  floors also key on `property_id`, so a unit's building and floor must belong to its own property; a trigger checks
  that a unit's floor sits in the unit's building.
- Effective-dated intervals use exclusion constraints (`btree_gist`): no overlapping non-cancelled occupancies of a
  unit, and no overlapping ownership periods for the same owner and property. `ends_on` is exclusive, so same-day
  turnover is allowed.
- `row_version` and `updated_at` are maintained by a trigger for optimistic concurrency. History is archived, not
  deleted: the runtime role has no `DELETE` privilege (except removing a property from a group).
- `audit.audit_logs` is append-only, enforced by triggers that also bind the table owner.
- Reference numbers (`PROP-000001`) come from `reference.next_reference`, atomic and never reused.

### Narrowed or deferred in Phase 1

| Spec item | Phase 1 decision |
|---|---|
| `property_access`, `temporary_access` | Folded into scoped `role_assignments` (scope + effective dates + reason). |
| `roles` per organization (role editor) | System roles only; organization-defined roles are a later expansion. |
| `organization_settings`, `user_preferences`, `approval_authorities` | Deferred to the phases that use them. |
| `party_contacts`, `locations`, `property_utilities`, `emergency_contacts`, `access_devices` | Deferred; `locations` arrives with maintenance requests in Phase 2. |
| Invitations | Table and constraints exist (hashed single-use tokens, expiry, revocation); the flow is the next pull request. Until then the first administrator is created by hand (see the database runbook). |
| Idempotency keys on mutations | Not yet; planned with the first tenant-facing mutations in Phase 2. |
| Backups and PITR | Not available on the Supabase free plan; required before real tenant data (see the hosting notes). |

## Styles

`styles/styles.css` is the single stylesheet. New shared components (focus ring, skip link, visually-hidden text,
auth layout, details list, nav button, topbar workspace label) were added once in its "Additions" section. Inline
`style` props are blocked by lint. The original Google Fonts import is unchanged; self-hosting the fonts is an open
review item from spec 14.
