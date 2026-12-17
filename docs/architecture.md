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
- Public sign-up is off in Supabase; accounts come from invitations (below).
- Still to do from the spec: multi-factor sign-in for privileged roles.

## Invitations

Invite-only registration with expiring, single-use links (spec 3). **Dwello never emails an invitation**: the
administrator copies the link and sends it themselves.

- **Create** (Manager portal > People, `modules/identity/invitations.ts`): needs `membership.invite`. The role and
  scope go through the same `decideRoleAssignment` rule as any grant, so nobody can invite themselves or give access
  they do not hold. Landlord and tenant invitations name the owner or occupant record (`party_id`) the login will
  stand for. The token is 32 random bytes; only its SHA-256 hash is stored, and the link is shown once. Links expire
  after 7 days. One waiting invitation per address per organization; an expired one is replaced automatically.
- **New link** replaces the token (the old link stops working) and restarts the expiry. **Cancel** revokes it.
  Both are audited, and the rows are kept.
- **Accept** (`/invite/[token]`, `modules/identity/invitation-acceptance.ts`). The invitee has no membership yet, so
  two SECURITY DEFINER functions (migration 0004) do the work, each checking the token, expiry and single use itself:
  `identity.lookup_invitation` (read only) and `identity.redeem_invitation`. Redemption locks the invitation, links
  or creates the one Dwello user for that email, activates the membership (a suspension stands), grants the role,
  links the party, marks the invitation used and writes the audit entry in one transaction. Before redeeming, the
  server re-checks the inviter's current authority with the normal policy code; the database also refuses if the
  inviter is no longer an active member.
  - New person: chooses a name and password. The server creates the Supabase login with the secret key
    (`createUser`, no email), redeems, and signs them in. If redemption is refused, the new login is deleted again.
  - Someone with a login already: signs in (the sign-in page returns them to the link) and accepts with one click.
    The signed-in address must match the invited one.
- The invited address counts as verified: the administrator chose it and sent the link there. A stricter check (a
  code sent by email) can be added once Dwello sends email.
- `/invite/*` responses send `Referrer-Policy: no-referrer`, so the token never leaks to another site.

## Email addresses and member details

- **Changing an email** (`modules/identity/email-change.ts`): a person changes their own on Account (their password
  is asked again), or a manager changes a member's on the member page. A link (32 random bytes, SHA-256 hash stored in
  `identity.email_changes`, 24 hours) goes from Dwello's Resend address to the new address only. Opening
  `/confirm-email/<token>` changes nothing; its Confirm Email button (a POST, so mail scanners can't use it) runs
  `identity.confirm_email_change`, which switches `identity.users.email` with the change and user rows locked, and the
  server changes the Supabase sign-in address (admin API, no Supabase email) in the same transaction, so a refusal
  there rolls everything back. A new link cancels the earlier one; at most 5 links per person per hour.
- **Who may change a member's name, phone and email** (`memberEditRights`, deny by default): Administrators, anyone;
  holders of `party.manage` as staff (Property Managers), tenants and landlords only, and only when their grant covers
  every property the person rents or owns now. Name and email belong to the person across workspaces, so managers
  change them only for someone in no other workspace (`identity.set_member_display_name` and the confirm step check
  this again). Everyone changes their own phone on the member page and their own name and email on Account.

## Authorization model

- Permissions and system roles live in `server/authz/catalog.ts` and are seeded from it (`npm run db:seed`).
- Portal entry is itself a permission (`portal.manager.access`, `portal.landlord.access`, `portal.tenant.access`,
  `portal.contractor.access`).
- **Scoped role assignments** (`identity.role_assignments`): scope is the organization, a property group or a single
  property, held in typed foreign-key columns with a check constraint (no polymorphic ids).
- **Relationship roles**: `landlord` applies only to properties the user's party currently owns
  (`portfolio.property_ownerships`); `tenant` applies only to the unit(s) of the user's current occupancy and their
  property. Move-out (occupancy end) removes access automatically, and a new occupant never inherits it.
  `contractor` applies only to jobs of the company whose contact is linked to the login (`contractors.contact_users`);
  retiring the contact removes access. Contractor grants never give a property basis (`grantBasis` returns null), so
  every staff, owner and tenant check ignores them; contractor screens use `holdsAsContractor` / `actsForContractor`.
- **Temporary access** is an assignment with `effective_until` and a required reason; it expires on its own.
- **No self-escalation**: granting needs `role.assign` covering the scope, the grantor must already hold every
  permission of the role at that scope, nobody can grant to their own membership, and relationship access cannot be
  delegated. Grants, revocations and denied attempts are audited. The landlord and tenant portal-entry permissions
  are the one exception to "hold it yourself": opening those portals is not authority over records, so staff can
  give those logins; every record permission in the role is still compared.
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
| Idempotency keys on mutations | Not yet; planned with the first tenant-facing mutations in Phase 2. |
| Backups and PITR | Not available on the Supabase free plan; required before real tenant data (see the hosting notes). |

## Files and photos (spec 16)

- Storage is private. Only the server writes to it (`server/storage`): a private Supabase Storage bucket
  (`dwello-files`, no storage policies, so only the secret key reaches it) in production, a local folder in
  development and tests. Keys are generated by the app (`<org>/<file>/full.jpg`) and checked against a pattern.
- Uploads: the browser shrinks photos (max edge 1600) to stay under Vercel's 4.5 MB request limit; the server then
  decodes and re-encodes every photo with sharp (JPEG only, EXIF and other metadata dropped, 50 MP decode limit, 8 MB
  per photo, 6 per upload, 30 per request). Re-encoding stands in for malware scanning, which is not available yet.
- Rows: `documents.files` holds the file record; `maintenance.request_files` links it to a request with a
  visibility (`shared`, `internal`). Both are append-only for the runtime role. Storage writes happen inside the
  database transaction, so a failed write rolls back the rows (an orphan object can remain, never an orphan row).
- Downloads go through `/o/<org>/files/<id>`, which re-checks the caller's access to the request on every call and
  answers 404 for both missing and forbidden. Responses are `private` cache, `nosniff` and sandboxed by CSP.
- Profile photos are not files: the server turns each upload into a 96 px WebP square (a few KB, no metadata) and
  keeps it on `identity.user_profiles.photo`, so a new photo overwrites the old one and nothing is left in storage.
  RLS lets a person change only their own; `/account/photo?v=<stamp>` serves the signed-in person's own photo.

## Documents (spec 11, 13.1)

- Tables (`documents` schema): `documents` (title, category, optional property and unit, current version, archive),
  insert-only `document_versions` (each version is its own `files` row), insert-only `document_links` (exactly one of
  work order, quote, invoice, contractor, asset or inspection), and `document_access_grants` (owners, or one tenant household; revoking
  stamps the row). The current version is held by a deferred foreign key, like budgets.
- Who sees what: staff with `document.view` on the property; a document with no property is organization-wide and
  needs an organization-wide grant. Landlords see a document only while it has an active owners grant and isn't
  archived; tenants only through a grant fixed to their occupancy when it was made, so the next household never
  inherits a lease. Owners and tenants get the current version only. `documentFileAccess` re-checks this on every
  download through `/o/<org>/files/<id>`.
- Tenant scope on a shared property (0073): a tenant grant must name the household of the document's own unit (trigger
  `documents.check_access_grant`), and tenants only see a document whose unit is their own home, so a lease filed on a
  neighbour's unit never shows. The upload form and the Sharing card name that household ("Share With <names>"), and
  the tenant choice only appears for a unit with a household.
- Row level security adds a restrictive SELECT policy on `documents`, `document_versions`, `document_links` and
  `document_access_grants`: logins without a staff role (landlords, tenants, contractors) read only rows shared with
  them (`documents.reader_is_staff()`, `documents.shared_with_reader()`), even through a raw query.
- Move (staff with `document.manage` on both places): files a document under another property or unit. A new unit
  stops the tenant grant and a new property the owners grant (trigger `documents.check_document_placement` refuses a
  move under an active grant), so sharing never follows a document by accident. Documents filed against a record stay
  with it. An inspection report is shared with the household the inspection was for, never the next one.
- Filing against a record takes the property (and unit) from the record and needs staff access to it. Contractor
  documents have no property, so only organization-wide staff file them. Asset documents default to Manual and
  inspection documents to Inspection; an inspection report can be shared with the inspected household.
- Intake (`server/storage/documents.ts`): PDFs and images only, recognised by content; 4 MB, the Vercel request limit.
  Images are re-encoded as JPEG without metadata; PDFs are stored as sent but refused when they name scripts, launch
  actions, embedded files, XFA or form submission (hex-escaped names included). This stands in for a malware scanner.
  PDFs are served without a sandbox CSP (browser viewers refuse one), images with it.
- Invoice verification checks that a copy is filed: a document linked to the invoice that isn't archived.

## Messaging (spec 11)

- Tables (`messaging` schema): `conversations` (kind, subject, property, optional unit, work order and household),
  insert-only `messages`, and `conversation_participants` (one row per person who has opened or written in it, with
  their own read, star and archive state). The runtime role may only bump `last_message_at` and those three columns.
- The kind fixes who takes part: `tenant` conversations belong to one household (occupancy, fixed when started, so the
  next household never sees them), `owner` conversations to the property's current owners, `internal` ones to staff
  only. Staff with `message.view` on the property see every kind in the manager portal; landlords and tenants see only
  their own kind in their portal. Every read and write re-checks this for the portal it comes from.
- Read receipts come from `last_read_at`: opening a conversation marks it read and clears the reader's notices about
  it. "Seen" shows under the reader's own latest message once someone on the other side (anyone else, when internal)
  has read it. This replaces the spec's per-message `message_read_receipts`.
- A new message returns the conversation to everyone's inbox and sends a "New Message" notice: to the other side, and
  to staff who already take part (or, when none do, every staff member who may answer at the property). Someone who
  hasn't read the earlier messages isn't notified again.
- Contact log (`messaging.communication_logs`): calls, emails, texts and visits outside Dwello, for staff only, using
  the messaging permissions on a staff grant (view to read, send to add). Entries without a property are
  organization-wide. Entries are insert-only apart from closing their follow-up; a follow-up may go only to staff who
  can see the entry. Work orders and requests show their entries; Messages has Contact Log and Follow Ups tabs.
- Deferred: drafts, attachments, contractor threads (Phase 6 portal) and announcements.

## Automation (spec 11)

- Built-in reminder rules, run once a day by Vercel Cron (`vercel.json`, 11:00 UTC) calling `/api/cron/daily` with
  `Authorization: Bearer $CRON_SECRET`; without the secret the route refuses every call. Administrators can also run
  them from Automation.
- The sweep takes `dwello_scheduler`, whose only privilege is `automation.scheduled_members()` (active member ids),
  then runs as each member through `withScope`, so a reminder goes only to someone who may act on the record, in the
  portal they'd use, with text they may see. Rules: unreviewed requests and overdue work orders (staff with triage or
  manage), overdue quotes, pending approvals (staff or owners who may decide), overdue invoices (payment staff),
  contact-log follow-ups (their assignee) and visit reminders (the household).
- `automation.reminders` records each reminder once per state (`due_key`: the target date, due date or visit time),
  so moving a date brings a fresh reminder and anything resolved before the sweep is simply not found. It is also the
  history shown on the Automation screen. `automation.rule_settings` holds each organization's on/off and days; with no
  row a rule uses its defaults. Viewing needs `automation.view` and changing `automation.manage`, both on an
  organization-wide staff grant.
- Deferred to Phase 6: custom rules, escalation chains, on-call rotas and quiet hours.

## Reports (spec 9, 12.3)

- Manager and landlord portals (`/reports`), one screen: requests, average response (created to triaged), jobs
  completed and on time, invoiced, paid and outstanding, by property; contractors; open requests and work orders by age;
  top categories and repeat problems (same unit and category twice or more in the period).
- Every figure is an aggregate over what the caller may see with the permission that guards it: staff grants in the
  manager portal, owned properties in the landlord portal (owners never see drafts). A section the caller has no
  permission for is left out, not shown as zero. Periods are calendar ranges in the organization's time zone.
- Deferred: CSV export, scheduled summaries and budget variance (budgets have their own screen).

## Assets and warranties (spec 10)

- `assets.assets` (AST reference) is one item at a property, optionally in a unit, with a free-text spot. Condition,
  status (in service, out of service, retired) and warranty are separate. Every change worth keeping (moved, condition,
  status, retired, warranty, claim, work order link) is also written to the insert-only `assets.asset_events`. An asset
  never moves to another property; retiring it can name the current asset at the same property that replaced it.
- `assets.warranties` and `assets.warranty_claims` (open, approved, denied, paid; optional work order and amount).
  The warranty that matters is the one in force today, else the next, else the latest; "expiring" is within 60 days.
- `assets.work_order_assets` links work orders to assets (unlink stamps `removed_at`). The work order screen lists
  linked assets with any warranty in force, and approval and invoice pages show a Warranty row for them
  (`coveringWarranties`), so coverage is seen before anyone approves or pays.
- Staff with `asset.view` see the assets of the properties their grants cover; `asset.manage` changes them. Owners
  see their own properties' assets read-only in the landlord portal, without notes, claim notes or work orders.
  Tenants never see the register.
- `assets.replacement_plans` (insert-only) holds the planned year, estimate and confidence; the latest row is the
  plan and each change is a `replacement_planned` event. Planning never retires anything. The forecast groups current
  assets by planned year, else install year plus expected life, and widens each estimate by its confidence
  (`CONFIDENCE_SPREAD`: high ±10%, medium ±25%, low ±50%; unplanned assets count as low) into a range.
- Repair or Replace (`modules/assets/analysis.ts`, pure, run in the browser) compares cost per year from today: the
  repair over the years it buys plus upkeep, against the new asset over its life plus upkeep less savings. Past
  spending is sunk and not an input; safety and warranty show beside the figures. Nothing is saved or decided.
- Asset photos (`asset_files`) and documents (manuals, warranty paperwork) through `document_links`.
- `assets.asset_models` (`modules/assets/models.ts`) is one manufacturer and model, organization-wide: category,
  specifications, expected life, replacement cost, and manuals filed against it (`document_links.model_id`; these
  documents have no property, so only organization-wide document staff see them). Assets belong to a model by the same
  manufacturer and model text, case and spacing ignored, so there is no link to keep in step. A new asset with a blank
  life or replacement cost takes the model's. Staff with `asset.view` see models; organization-wide `asset.manage`
  changes them; a model's asset count and list cover only the viewer's properties. Owners and tenants never see models.
- Deferred: QR labels.

## Preventive maintenance (spec 10)

- `preventive.service_schedules` targets a property, unit or asset and repeats on a fixed interval from its first due
  date, in chosen months (on the start date's day), or a set time after the last one was done
  (`modules/preventive/recurrence.ts`, pure and unit-tested). Missed periods are not back-filled: the latest due date
  that has passed becomes one overdue occurrence.
- `preventive.service_occurrences` is one due date, unique per schedule and date. The daily run (the same cron as the
  reminders) creates occurrences once they are within the schedule's days ahead, running as each member who holds
  `preventive.manage` for the property; the unique key makes the first one win. When the schedule asks, that member
  also creates the work order, if they hold `work_order.manage` there (a savepoint keeps a refused work order from
  stopping the run). A work order's completion completes its occurrence; a cancelled one reopens it.
- Staff act on what is due: Create Work Order, Done or Skip. Owners see their properties' schedules read-only, without
  draft work orders. Reminder rules `service_due` (no work order yet) and `warranties_expiring` join the automation set.

## Inspections (spec 10)

- `inspections.templates` are organization-wide; changing them needs an organization-wide `inspection.manage` grant.
  A changed checklist becomes a new `template_versions` row with its `template_items`; renaming does not. A line ending
  in ":" starts a section.
- Scheduling copies the current version's items into `inspections.results`, so later template edits never change an
  inspection. An inspection at a unit records the household living there on the date (`occupancy_id`); only that
  household sees it, and only once it is completed.
- The inspector saves results while it is open (Pass, Issue, N/A, condition, note; action and deadline for issues) and
  completes it once nothing is pending, with an overall condition. Completing tells the household in-app (no email).
- Staff turn an issue into a maintenance request (source `inspection`), linked one-to-one. A move-out lines each item up
  with the unit's last completed move-in by section and label.
- The household may agree or disagree once (a disagreement needs a comment); the inspector is told in-app. Owners see
  their properties' inspections read-only, without corrective actions or request links.
- Photos: `inspections.result_files` links photos to a checklist item while the inspection is open; whoever may see the
  inspection may see them, and a move-out shows the move-in photos of the same item. `assets.asset_files` does the same
  for assets (staff who manage the asset add them; staff and owners see them). Both are insert-only and reuse the
  request photo pipeline (`modules/documents/photos.ts`); the file route checks the record on every request.

## Notifications (spec 10)

- In-app only for now (`messaging.notifications`). There is no worker on Vercel Hobby, so notifications are written in
  the same transaction as the change they report (`modules/notifications/service.ts`): never lost, never sent for a
  change that rolled back. Outbox events are still recorded for email and other channels later.
- Recipients are chosen per change, then each candidate's access is loaded and checked with the same policy the
  screens use (`requestBasis`, `accessBasis`): staff who hold the permission for the property, the owner (emergencies
  only), the household of the request's home. Never the person who made the change; never internal notes or costs.
- Rows are append-only apart from `read_at` (column grant). RLS adds restrictive policies so a session can read and mark
  only its own user's rows, even with a raw query.
- Nav badges live in the shared layout, which client navigation keeps, so the sidebar re-reads them from
  `/o/<org>/nav-counts` after navigating, on focus and every two minutes.

## Quotes (spec 6)

- `finance.quotes` is one bid per contractor per work order (QT reference); `finance.quote_versions` holds each set of
  figures received. Versions are insert-only (no UPDATE grant), so a selection always points at the exact figures
  chosen. Money is `numeric(12,2)`, handled as integer cents in TypeScript and read back as text; a check constraint
  keeps `total = labour + materials + equipment + travel - discount + tax`.
- Staff with `quote.manage` for the property request, record, select (reason required) and decline. Selecting moves
  the work order to Awaiting Authorization; the selection can change until the work is authorized, and the other open
  quotes are declined only then. Expired versions (past Valid Until in the organization's time zone) can't be
  selected until a new version is recorded.
- Quotes can change only while the work order is Draft, Awaiting Quote or Awaiting Authorization and not yet
  authorized, and not while an approval request is open.
- `quote.view`: managers, accounts, auditors and owners of the property. Tenants and technicians never see quotes.

## Approvals and authorization (spec 6)

- `finance.approval_policies` holds one row per property: approval limit, emergency limit and quotes required. A
  property without a row has no limits. Owners (landlord with `approval.policy.manage`) and administrators set them.
- Work is authorized before a contractor is assigned or the work order moves to Authorized. Every authorization is a
  row in the insert-only `finance.work_authorizations` ledger with its kind (delegated, emergency or approved), the
  exact quote version, the amount and a JSON snapshot of the authority used (permission, basis, limits). The
  authorized total is the sum of the ledger.
- Delegated: staff with `work_order.authorize` within the limit. Emergency: emergency priority within the emergency
  limit, reason required, owners notified. Anything else needs an approval request (APR reference, one open per work
  order, quotes required enforced) decided by `approval.decide` holders: approve (maximum at least the amount, quote
  version unchanged), decline (reason; the quote is declined and the work order goes back to Awaiting Quote) or ask a
  question (status Info Requested until staff answer). Requests and decisions are insert-only apart from the
  request's status.
- Assigning someone other than the selected quote's contractor, or using an expired quote, is refused.
- Change orders (`finance.change_orders`, numbered per work order) add scope to authorized work. Staff with
  `work_order.authorize` approve one themselves when the new authorized total stays within the limit (emergency work
  over it with a documented reason); otherwise it becomes an approval request carrying `change_order_id`. Approving
  adds a ledger row, so authorized = approved base + approved changes. Scope and amount can't be updated by the app;
  only the status moves. Cancelling the work order withdraws an open request and its change.
- Amounts (the Authorization and Changes cards, and timeline entries with amounts) need `approval.view`; staff who can
  open work orders without it (Administrative Assistants) don't see them.
- The Approvals page lists requests for decision makers in the manager and landlord portals; the nav badge counts
  open requests.

## Invoices (spec 6)

- `finance.invoices` (INV reference) holds the contractor's charge: invoice number, dates, subtotal, tax and total.
  `invoice_line_items` itemize it (quantity x unit price, rounded like Postgres `round(numeric, 2)`), and
  `invoice_allocations` spread it over work orders. In this version an invoice is recorded from one work order and
  allocated to it in full; every invoice belongs to one property, so owners see only their own.
- Posted invoices are never edited: lines, allocations and `invoice_verifications` are insert-only and the invoice
  changes only its status (Received, Verified, Disputed, Void). A wrong invoice is voided with a reason and recorded
  again; the contractor's invoice number is unique per contractor among invoices that aren't void.
- Verification checks, recorded with each decision: the work orders are the contractor's, no other live invoice from
  the contractor has the same number or the same date and total, the work is complete, invoiced is within
  authorized, and a copy is filed (see Documents). Verifying while a check fails needs a reason. Variance = invoiced -
  authorized.
- `invoice.view`: administrators, property managers, accounts officers, auditors and owners. `invoice.manage`
  (record, void) and `invoice.verify`: administrators, property managers and accounts officers.

## Payments and credits (spec 6)

- Dwello records payments made outside it; it never moves money. `finance.payments` (with `payment_allocations`)
  and `finance.credit_notes` (with `credit_allocations`) settle invoices. Outstanding = total - payments that aren't
  reversed - credits that aren't void, computed in one place (`modules/finance/balances.ts`) for every screen.
- Payments are insert-only. A bounced or mistaken payment is reversed by a new `reversal` row that points at it, with
  a reason; a credit note entered in error is voided with a reason. Nothing is deleted.
- A payment needs a verified invoice; a credit can be recorded on any invoice that isn't void. Neither may exceed what
  is outstanding. Each change locks the invoice row and bumps its row_version, so concurrent or repeated forms can't
  overpay or record twice. An invoice with live payments or credits can't be voided.
- Invoice lists show the balance; an invoice is open while it awaits review or still has a balance, and overdue only
  while something is outstanding. Verified invoices show Paid or Part Paid.
- `payment.manage`: administrators, property managers and accounts officers, in scope. Owners see payments on their
  own properties' invoices, read-only.

## Budgets (spec 6)

- `finance.budgets` covers one property for one period (no overlaps per property; creation is serialized per
  property with an advisory lock). Amounts per maintenance category live in `budget_lines`, grouped by
  `budget_revisions`. Revisions and lines are insert-only; a change is a new revision with a reason and
  `budgets.current_revision` (deferred FK) points at the one in force.
- Spend is computed, never stored (`modules/finance/budgets.ts`). Spent: non-void invoices dated in the period, by
  the category of the work order each allocation is for. Committed: work orders first authorized in the period, not
  cancelled or closed, authorized minus everything invoiced on them (floor zero). Invoicing moves an amount from
  Committed to Spent, so nothing is counted twice. Remaining = budget - spent - committed. Categories with spend but no
  budget appear as Unbudgeted.
- `budget.view`: administrators, property managers, accounts officers, auditors and owners. `budget.manage`:
  administrators, property managers, accounts officers and owners (their own properties).

## Landlord portal (spec 7)

- Owners hold `work_order.view` through their ownership grant, but every staff screen and query still requires a staff
  basis. Owner views opt in explicitly (`owners: true` in `listWorkOrders` and `workOrderSummary`,
  `getOwnerWorkOrder`): drafts stay hidden, and the owner detail leaves out access notes, contractor contacts, internal
  notes and note text.
- Dashboard: pending approvals, open and overdue work orders, on-time completion (completed this year by the target
  date), spent this year (invoice date), outstanding, current budget and budget used, then the matching lists.
  Every figure is limited to the owner's own properties by the same property filters as the lists.

## Contractor portal (spec 3, Phase 6)

- An administrator invites a contractor contact (role Contractor, Contact picker). Accepting the link writes
  `contractors.contact_users` inside `identity.redeem_invitation` (one login per contact, one contact per login per
  organization, retired contacts refused); the app can only read the link.
- `/o/<slug>/contractor` lists the company's work orders (never drafts, never another company's); a job shows the
  address, unit, scope, access instructions and the company's own visits. No costs, quotes, notes, tenants or other
  contractors. `job.*` permissions are held by the contractor role, and by administrators only so they can grant it.
- The contractor confirms a visit or asks for another time (`appointments.contractor_response`, reset when staff move
  the visit), starts work and marks it complete with a note (staff then verify). Staff with `work_order.manage` at the
  property are notified of each reply; contractor logins are notified of new jobs, visit changes and jobs cancelled,
  reopened or put on hold (portal `contractor`, checked with `actsForContractor` per recipient).
- Quotes: `/contractor/quotes` lists quote requests sent to the company; the contractor sends figures as the next
  quote version (received today; same rules as staff-recorded versions) and sees only its own versions and status
  (Requested, Sent, Selected, Declined), never other bids or decision notes. Staff with `quote.manage` are notified;
  the contractor is notified when a quote is requested or declined (notification resource `quote`).
- Invoices: once work has started, the contractor sends an invoice for its own job (same checks as staff-recorded
  invoices, received today). The job page lists the company's invoices on that job with status only; verifiers are
  notified, and the contractor hears when an invoice is verified, disputed or voided (never the note).

## Data tables (Administrators)

- The manager portal's Data page lists every table of the workspace (the Backup's tables, minus personal Google
  connections, secret token hashes and bytea photos) with its row count. Export gives one table, or Export All gives
  every table, as an Excel workbook: one sheet per table, named after it, with raw column names in a frozen heading
  row. Cells are text except plain numbers, so Excel keeps ids, dates and leading zeros and never runs a formula.
  Dates and times are written in the workspace's time zone. `server/backup/tables.ts`, `server/files/xlsx-write.ts`.
- Import (`server/backup/table-import.ts`) reads an .xlsx (the sheet named after the table, else the first) or .csv
  laid out like the export. A row whose key (usually `id`) exists updates only the columns whose values differ; a row
  without a key, or with a new one, is added; nothing is deleted; blank cells are empty values; columns left out are
  untouched. `organization_id`, created/updated stamps and `row_version` are filled in by the importer, and new rows
  that need a reference number get one. Each row runs in a savepoint as the runtime role, so RLS, column privileges,
  constraints and triggers decide what is allowed; refused rows are listed with a short reason. Choosing a file runs a
  check (the whole import, then rolled back); Import saves only if every row goes in. No one is notified.
- Export only: identity tables other than parties (sign-ins, memberships, roles, invitations), the audit log,
  reference counters, queued emails and reminders, notifications, messages and conversations, stored files and
  document versions, history entries (`*_events`) and sign-offs (approval decisions, work authorizations, invoice
  verifications). The app's own steps write those.
- Access: Data needs `organization.export` and imports also `organization.import`, both held organization-wide, so
  only Administrators see it. Exports and saved imports are audited (`organization.tables_exported`,
  `organization.table_imported`).

## Styles

`styles/styles.css` is the single stylesheet. New shared components (focus ring, skip link, visually-hidden text,
auth layout, details list, nav button) were added once in its "Additions" section. There is no top bar: the
account menu (photo, name, role) sits at the foot of the sidebar, and beside the brand on phones. Inline
`style` props are blocked by lint. The original Google Fonts import is unchanged; self-hosting the fonts is an open
review item from spec 14.
