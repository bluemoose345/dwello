# Dwello — Product and Technical Specification

**Version:** 0.1 | **Date:** 2026-12-09 | **Status:** Design proposal for technical review

**Brand:** Dwello — Property care, simplified.

## 0. Review brief

Dwello is a responsive web platform for rental maintenance management. The confirmed product requirements are separate individual logins for tenants, landlords and managers; a central contractor directory shared across the portfolio; contractor information accessible to all three roles with appropriately limited visibility; and a single reusable stylesheet rather than duplicate screen-specific component rules. The designs below consolidate stages 1–13 and propose stage 14 technical choices and stage 15 implementation. No working application, deployed database, tested security controls or provider contracts exist yet. All mockup data is fictional/illustrative; images are design references, not authoritative data or functional screens. Where mockups conflict with this specification, this specification takes precedence.

Reviewers should approve the stack, hosting and jurisdiction, release scope, authorization model, financial rules, data retention, accessibility, operational targets and estimated implementation effort before development. Commercial property support, contractor accounts, advanced automation, asset forecasting and SaaS subscriptions are proposed extensions, not confirmed launch requirements.

## 1. Product objectives and boundaries

- Tenant reports a problem in under two minutes, attaches photos, tracks progress, confirms appointments and gives feedback.
- Manager triages, obtains quotes, coordinates contractors, authorizes work within limits, schedules visits, verifies completion and invoices, records payments and monitors exceptions.
- Landlord sees owned properties, maintenance expenditure, approval requests, contractor performance and budgets.
- Preserve property, occupancy, asset, contractor rate and work history independently of current relationships.
- Enter data once; use shared services, components, validation and reporting definitions. Do not duplicate records by role or dashboard.
- Initially record payments, not move money. Full rent collection, lease accounting, payroll and general ledger are outside initial scope. Do not store card data or bank credentials unnecessarily.

## 2. Visual system and screen inventory

Navy sidebar, teal/blue actions, white cards, light gray page, DM Sans body and Manrope headings. Desktop sidebar and top search/header; responsive mobile navigation; keyboard-accessible forms, tables, tabs, status text, timelines and dialogs. Use WCAG 2.2 AA as target. Status must not depend on color alone. All screens use `styles.css` (full source in Appendix A and separate file). New reusable components are added once, not per portal. Icons should come from one library (proposed Lucide). Mockups are included in the review package.

| Screen group | Screens and key functions |
|---|---|
| Shared | Sign in, invitation acceptance, verification, password reset, MFA/passkey, workspace switcher, account preferences, active sessions, help, global search, notification center, error/empty/loading states |
| Tenant | Dashboard; report problem (details, photos/access, review); request list/detail/timeline; appointments; messages; own property; limited contractor directory; documents; completion feedback/reopen; emergency contacts |
| Manager | Dashboard; Action Center; maintenance queue; work order board/table/calendar/timeline; work order detail; scheduling; properties/buildings/floors/units/rooms/common areas; tenants/occupancies; landlords; contractors; quotes; approvals; invoices/payments; budgets; assets; preventive maintenance; inspections; documents; reports; automation; settings |
| Landlord | Dashboard; portfolio/property/unit detail; maintenance/work orders; approvals and quote comparison; delegated authority; contractors; expenditure/budgets; invoices/payments; asset register; reports; messages; documents; settings |
| Contractor (optional) | Company profile; assigned jobs; accept/decline; quotes; appointments; time/materials; progress/photos; change orders; completion; own invoices; messages |
| Administration | Organization dashboard; user directory; invite/profile; roles and permission matrix; property access; temporary grants; security settings; login/session history; audit; platform organization administration |
| Communications | Inbox/thread; sent/drafts/starred/archive; announcements; templates; preferences; delivery history; rule builder; on-call schedules; scheduled reports |

### Visual references

![02-overview.png](mockups/02-overview.png)

![03-contractors.png](mockups/03-contractors.png)

![04-contractor-profile.png](mockups/04-contractor-profile.png)

![05-lifecycle.png](mockups/05-lifecycle.png)

![06-work-order.png](mockups/06-work-order.png)

![07-tenant.png](mockups/07-tenant.png)

![08-landlord.png](mockups/08-landlord.png)

![09-manager.png](mockups/09-manager.png)

![10-property-assets.png](mockups/10-property-assets.png)

![11-administration.png](mockups/11-administration.png)

![12-communications.png](mockups/12-communications.png)

## 3. Identity, roles and authorization

One global identity per person; organization memberships and scoped role assignments, not a single role field on users. A person may be a tenant, landlord and manager in different workspaces. Explicit workspace switching; never merge privileges across organizations. Parties represent people or companies without requiring login accounts. Invite-only initial registration, verified email, expiring single-use invitations, revocation and resend. Account states invited, pending verification, active, suspended, locked, deactivated, archived. Deactivation preserves business history and revokes affected sessions/access. Move-out revokes current unit access; new occupants never inherit private records. Temporary delegation has start/end, reason and automatic expiry.

| Role | Scope and authority |
|---|---|
| Platform administrator | Platform operations, organization lifecycle, subscriptions; no routine customer data access; audited time-limited support access |
| Organization administrator | Organization configuration, membership, roles, authorized properties; cannot grant beyond delegated authority |
| Senior/property manager | Assigned portfolio; operational records, contractor coordination, scheduling, tenant communication, spending within authority |
| Maintenance coordinator | Assigned requests/jobs, quotes, scheduling and follow-up |
| Technician | Assigned jobs, time/materials, progress and completion; no unrelated financial data |
| Administrative assistant | Delegated records and communications |
| Accounts officer | Authorized quotes/invoices, verification, payments and financial reports |
| Landlord/representative | Owned or delegated properties; approvals, budgets, financial reports; optional operational editing |
| Tenant/household member | Own authorized occupancy, requests, appointments, relevant contractor contacts, permitted documents and feedback; no commercial rates, quotes or invoices |
| Contractor administrator/technician | Own company and assigned work only; own quotes/invoices; no competing bids or private notes |
| Inspector/auditor/read-only | Explicitly scoped inspections or authorized historical/reporting access |

Authorization = authenticated identity + active membership + role permission + record relationship + applicable field restrictions + financial/workflow conditions. Default deny. Apply to API, UI, search, exports, background jobs, file downloads, notifications and reporting. Role editor supports view/create/edit/archive/assign/approve/export/security actions; no unrestricted historical deletion. Property groups and time-limited grants supported. Separate financial permissions and optional separation of requester, approver, verifier and payer. Prevent self-escalation and unauthorized self-approval. Tenant directory access exposes only approved relevant contractor information; landlord statistics are scoped to authorized properties even though the directory is shared. Sensitive entry instructions, tax records, bank details and internal notes require separate access. Audit grants and revocations.

## 4. Contractor management

Central organization directory; one company record, multiple contacts (dispatch, technician, billing, emergency), trades, service areas, business hours, availability exceptions, preferred status per property, active/inactive/do-not-use status, notes, website/address and agreements. Categories include plumbing, electrical, HVAC, handyman, roofing, landscaping, pest control, cleaning, painting, flooring, appliances, locksmith, windows/doors, restoration, fire/safety and snow removal. Search/filter by trade, property, availability, geography, compliance, rating, cost and preference; duplicate detection and merge with audit.

Rates: standard/emergency/weekend/holiday hourly, call-out, minimum, diagnostic, travel, material markup, flat rate, discounts, currency/tax and effective dates. Never overwrite historical rates. Quotes and invoices snapshot agreed prices. Compliance: insurance, workers compensation, licenses, W-9, contracts, certifications, warranty paperwork, verification and expiry reminders; configurable assignment blocks. Restrict tax documents. Track work history, response/quote/arrival/completion time, punctuality, repeat visits, callbacks, complaints, claims, quality, communication, price and reliability. Separate tenant feedback from private manager reviews. Contractor suggestions explain trade, coverage, prior experience, price, compliance and availability; manager decides. Optional contractor portal later; managers can record external updates without it.

## 5. Maintenance and work order lifecycle

Maintenance request = original issue; work order = repair assignment; invoice = actual charge. Many-to-many request/work order links support multiple trades or consolidated repairs. A request may target a property, building, unit, common area, room or asset. Record reporter, occupancy, source, original and assessed priority, title, description, attachments, access preferences, deadlines and history. Managers can create requests from phone calls, inspections or preventive work. Detect duplicates without silently merging. Emergency priority triggers immediate on-call escalation and directs tenant to appropriate emergency services when needed; portal is not emergency dispatch.

```mermaid
flowchart TD
 A[Request submitted] --> B[Manager triage]
 B --> C[Draft work order]
 C --> D[Collect quotes or authorized exception]
 D --> E{Authorization required?}
 E -->|Yes| F[Approval decision]
 E -->|No additional approval| G[Record delegated authorization]
 F -->|Approved| H[Assign and schedule]
 F -->|Declined| D
 G --> H
 H --> I[Work in progress]
 I --> J{Additional scope?}
 J -->|Yes| K[Change order and authorization]
 K --> I
 J -->|No| L[Work completed and verified]
 L --> M[Invoice review and payment record]
 L --> N[Tenant feedback]
 N -->|Unresolved| O[Reopen or linked follow-up]
 N -->|Resolved| P[Close operational request]
 O --> B
```

Work order detail: header/reference, property/unit, priority/status, target date; overview, timeline, quotes/contractor, scheduling, costs/invoice, photos/documents, messages, internal notes. Actions edit, assign, reschedule, change priority, hold, cancel, request change approval, complete, verify, reopen. Record before/during/after photos, actual arrival/departure, labour, breaks, billable time, parts, warranty and completion notes. Multiple appointments, dependencies, checklists, return visits, disputes and repeat-problem alerts. Operational status (draft, awaiting quote, awaiting authorization, authorized, assigned, scheduled, in progress, completed, verified, closed, on hold, cancelled, reopened) is separate from request, appointment, quote, invoice and payment states. Enforce valid transitions and required authorization on server; status and history saved atomically. Closure policy must define tenant confirmation timeout and unresolved feedback; payment may remain outstanding after operational closure.

## 6. Financial controls

Quote requests to multiple contractors; retain rejected and expired bids. Quotes have reference, contractor, work order, version, receipt/expiry, scope, exclusions, start date, duration, labour/materials/equipment/travel/tax/discount, warranty and original document. Compare side-by-side; record selection rationale. Approval references exact immutable quote version, authorized maximum, currency, actor, timestamp, conditions and authority snapshot. Configurable property/owner/category routine and emergency limits, multi-quote requirements and permitted overrun; emergency exceptions documented without delaying essential safety work. Additional scope requires change order and approval as applicable. Purchase orders optional. Invoice verification checks contractor, duplicate reference, completion, agreed scope, authorization and attachments. Record partial payments, deposits, credits, refunds, disputes, due dates and allocation to invoices/work orders/properties. Do not double count commitments, invoices and payments. No direct payment processing initially.

Authorized = approved base + approved changes; variance = actual invoiced − authorized; outstanding = invoice − allocated payments − allocated credits (with reversals/refunds handled explicitly). Use exact decimal arithmetic, currency-specific rounding, transaction locks and idempotency. Example $285 + $25 = $310 authorized; $310 invoice − $200 payment = $110 outstanding. Preserve historical financial facts and correct posted records through controlled adjustments. Reports: property/unit/category/contractor spending, quote variance, budget variance, unpaid invoices, annual statements, export PDF/CSV/XLSX; distinguish cash versus invoiced basis and date filters.

## 7. Tenant experience

Dashboard: welcome/property, report problem primary action, open requests, appointments, unread messages, emergency contacts. Three-step form: category/location/title/description/urgency; optional photos/video, entry permission, preferred dates/times, pets, accessibility and contact preference; review and submit with reference. Mobile camera upload, draft save, duplicate warning, accessible touch targets. Request tracking shows understandable status, authorized contractor contact, appointment window, updates, photos and thread; no quotes, internal notes or repair costs. Confirm/reschedule appointment, add calendar entry, receive delay/cancellation reminders. Completion asks resolved/partial/not resolved and optional rating/comments; unresolved triggers manager review. Own occupancy history and authorized common-area reports; household accounts, property documents, notifications and emergency instructions. No previous occupant private data.

## 8. Landlord experience

Dashboard filters by owned property/date; open/overdue jobs, pending approvals, maintenance spend, budget utilization, on-time completion and action items. Portfolio drill-down to property/unit/asset. Compare quotes, approve/decline/request information, set maximum and conditions; configure delegated authority and budgets. View invoices, allocations, payments, contractor compliance/performance, manager performance and tenant satisfaction. Track response/assignment/completion times, repeat repairs, quote variance and delay attribution. Reports and scheduled summaries. Asset replacement analysis and preventive maintenance; no automatic replacement decision. Optional contractor assignment, property edits and tenant communication require explicit permission. Historical access respects ownership periods and privacy.

## 9. Manager experience

Daily command center with clickable metrics, saved filters and configurable widgets. Action Center creates tasks for emergencies, unreviewed requests, overdue work, unanswered quotes, pending approvals, invoices and compliance. Tasks have assignee, due date, priority, history, dependencies, reminders and escalation. Maintenance queue searchable/sortable with controlled bulk actions; board/table/calendar/timeline share records. Scheduling day/week/month/agenda, availability/conflict checks, tenant entry permission, confirmations, travel planning, recurring visits, missed appointments and calendar export/integration. Manage properties, occupants, landlord profiles/agreements, contractors, budgets, assets, inspections and documents. Staff roles and assignment history. Global search by names, addresses, unit, phone, reference, serial and description; authorization before results. Reporting includes workload, backlog aging, response/completion, costs, staff and contractor performance, recurring problems, satisfaction and preventive work. Automation rules and communication templates shared with other modules.

## 10. Properties, units, assets and inspections

Flexible hierarchy: organization → property → optional building/floor → unit or common area → room/location → asset. A single house need not have building/floor records. Support residential types (house, townhouse, condo, duplex, apartment, student/vacation/manufactured housing) and proposed commercial types (office, retail, warehouse, mixed use). Property record: permanent reference, address, type, year, area, ownership/management effective dates, utilities, emergency contacts, shutoff locations, budgets, approval policies, photos, documents, status. Units: number, building/floor, layout, area, operational status, occupancy periods and members, rooms, meters, access, assets, inspections and costs. Common areas independent maintenance locations. Keys/cards/remotes issue/return history; sensitive codes encrypted/restricted, never in reports.

Asset register: shared model specifications/manuals; individual tag, serial, location, purchase/install dates and costs, supplier/installer, condition, operational status, lifespan, replacement estimate, photos and notes. Categories HVAC, plumbing, appliances, electrical, safety, security, structure, exterior, mechanical, recreation, furnishings, utilities. Separate condition, operational state, warranty and service due. Track transfers, retirement and replacement links without overwriting history. Warranty provider, parts/labour coverage, dates, registration, exclusions, claim instructions and claim history; flag potential coverage before paid work. Optional QR labels use opaque identifiers and authenticated access, never secrets. Repair versus replacement considers future costs, remaining life, safety, efficiency and warranty; past costs are sunk. Forecast capital replacement by year with uncertainty.

Preventive schedules target property/location/asset; fixed calendar, seasonal or last-completion recurrence, due dates, contractor, checklist, estimate, reminders and generated service occurrences/work orders. Inspection templates versioned; move-in/out, routine, safety, annual, post-repair, pre-rental, common area and custom. Results pass/issue/N/A/pending, notes, photos, condition, corrective action, deadlines; findings convert to requests. Compare move-in/out photos, record acknowledgment/disagreement; no automatic deposit liability. Frequencies configurable to manufacturer and local requirements. Ownership and management transfers retain business history subject to lawful access and retention.

## 11. Communications and automation

Separate messages, notifications, Action Center tasks and announcements, linked to source records. Conversation participants explicitly authorized; separate tenant, contractor, landlord and internal threads per work order. Inbox search/filter, drafts, archive/star, attachments, read receipts, replies. Internal notes visibly distinct and never externally delivered. Log phone/email/SMS/in-person contacts, direction, outcome, follow-up and assignee. Announcements target authorized portfolio/property/building/units/group; preview recipient count, channels and restrictions; schedule, cancel/correct, acknowledgment and delivery reports; no exposed recipient lists.

Initial channels in-app and email; SMS, browser push and two-way external replies proposed later. Per-event preferences, verified endpoints, consent/opt-out, quiet hours with authorized emergency exceptions, time zones. Tenant notifications: submission, review, assignment, appointments, progress/completion, feedback. Manager: all operational exceptions, quotes, approvals, invoices, compliance, service/warranty. Landlord: approval requests/decisions, emergencies as configured, expenditure and summaries. Contractor: own quote/job/appointment/invoice updates. No sensitive prices in tenant messages. Secure links require authentication and explicit approval; no GET approval actions. Templates versioned with allowlisted recipient-safe variables, subject/body/channel/language, preview and branding. Examples welcome, request received, quote request/decision, appointment/reminder, delay, completion, feedback, payment, insurance renewal, planned maintenance, monthly summary.

Emergency acknowledgment distinct from read; example escalation immediately, 5/15/30 minutes to on-call/backup/senior staff, configurable and monitored. On-call rota with substitutions and holidays. Appointment reminders on creation, optional 48h, 24h, optional 2h; cancel stale reminders on reschedule/cancel. Follow-up after completion if feedback missing. Automation trigger/condition/delay/action, recipients, max attempts, escalation, cancellation when resolved, execution history. Examples unreviewed requests, unanswered quotes, approval delays, quote expiry, overdue jobs, unresolved repairs, invoice overdue, compliance/warranty/service due. Daily manager briefing, weekly portfolio summary, monthly spend and annual statement. Delivery states draft/scheduled/queued/sending/accepted/delivered/read/acknowledged/failed/bounced/cancelled/suppressed; provider acceptance is not confirmed receipt. Retry transient errors, suppress permanent failures, create critical follow-up tasks. External replies verified and quarantined if unknown; never execute privileged actions from reply text.

## 12. Database architecture

Proposed PostgreSQL, one relational database with logical schemas identity, portfolio, contractors, maintenance, finance, scheduling, assets, communications, documents, automation, audit, reporting, reference. UUID primary keys; organization-scoped human references (MR, WO, QT, CTR, PROP, AST, INV, INS, APR); snake_case plural tables; TEXT for identifiers/phones/ZIPs; NUMERIC(19,4) money, NUMERIC(10,2) hours, DATE calendar dates, TIMESTAMPTZ events, IANA time zone, CHAR(3) currency, JSONB for bounded metadata not core relationships. Common organization-owned fields: id, organization_id, created_at/by, updated_at/by, archived_at/by as applicable, row_version. All FK relationships enforce organization consistency; use composite unique (organization_id,id) and composite FKs. Global identities/reference tables are exceptions. Effective-dated relationships use validated non-overlapping intervals where business rules require it. Use typed association tables for documents and other relationships rather than unenforced polymorphic IDs.

### 12.1 Logical table inventory and key fields

Notation: all business tables inherit applicable common fields above; `*_id` denotes FK unless noted. This is a logical data dictionary, not executable DDL. Supporting fields and constraints must be finalized in migrations.

| Table(s) | Key domain fields / relationships |
|---|---|
| organizations, organization_settings | name, legal_name, slug unique, contact, timezone, currency, status, logo, policies |
| users, user_profiles | normalized unique email, name, phone, verification timestamps, avatar, status; avoid duplicate profile fields; auth provider subject |
| organization_memberships | user_id, organization_id, status, effective dates; unique membership |
| roles, permissions, role_permissions, role_assignments | role name/scope, permission code, role_id, permission_id, membership_id, scoped assignment |
| property_access, property_groups, property_group_members, temporary_access | membership_id, property/group_id, grant, effective dates, reason |
| invitations, user_preferences, approval_authorities | token hash, expiry, intended membership/role, redeemed_at; preferences; authority amount/currency/scope/dates |
| parties, party_contacts, party_users | person/company, contact endpoints, linked user; organization-scoped identity |
| properties, property_types | reference, name, type, address, country, year, area/unit, timezone, description, status |
| buildings, floors, units | property_id, building_id optional, floor_id optional, unit_number, reference, bedrooms/bathrooms, area, operational_status |
| locations, location_types | property_id, optional building/floor/unit, parent_location_id, type, name; validate hierarchy and no cycles |
| property_ownerships, management_assignments | property_id, party/membership_id, start/end, agreement reference |
| occupancies, occupancy_members | unit_id, start/end, status, inspection links; occupancy_id, party_id, member_type, primary_contact, dates |
| property_utilities, emergency_contacts, property_settings | property_id, provider/contact, authorized instructions, policies |
| access_devices, access_device_assignments | property/unit, device type/reference, holder, issue/return/expiry; secrets separately protected |
| contractors, contractor_contacts | company/reference, legal name, contact/address, website, emergency flag, status; multiple contact roles |
| trade_categories, contractor_trades, contractor_service_areas | category, contractor_id, trade_id, coverage |
| contractor_rates | contractor_id, trade_id optional, rate_type, description, amount, currency, billing_unit, minimum_quantity, tax_inclusive, effective_from/until |
| contractor_availability, contractor_availability_exceptions | contractor_id, local hours/timezone, exceptions |
| contractor_compliance, contractor_property_preferences, contractor_agreements | type, verification, expiry, document; property preference; agreement terms/dates |
| contractor_reviews, contractor_notes, contractor_user_assignments | contractor/work_order/author, rating dimensions, visibility; company membership |
| maintenance_categories, maintenance_requests | reference, property/unit/location/asset/occupancy, reporter user/party, category, title, description, reported/assigned priority, status, source, reported/reviewed/due/resolved/closed timestamps |
| request_status_history, request_relationships | request, previous/new status, actor/time/reason; related request and relation type |
| work_orders, work_order_requests | reference, property/unit/location, scope, priority, status, responsible membership, target/authorized/started/completed/verified/closed timestamps, completion/cancel notes; request junction |
| work_order_assignments, work_order_assets | contractor/staff assignment dates; asset junction |
| work_order_status_history, work_order_tasks, work_order_checklists, work_order_dependencies | transition history; tasks/checklist results; dependency edges |
| work_order_time_entries, work_order_materials | worker/contractor contact, appointment, start/end, breaks, billable minutes, rate snapshot/currency, verification; parts/quantity/cost |
| work_order_change_orders, work_order_feedback, maintenance_notes | scope delta, requested/approved amount, status; resolved/rating/comment; restricted notes |
| quote_requests, quotes | work_order_id, contractor_id, request date/status; reference, external quote reference |
| quote_versions, quote_line_items | quote_id, version, received/valid dates, currency, estimated hours/duration/start, scope/warranty/exclusions, total; item type, quantity, unit price, discount, tax, line total |
| approval_policies, approval_requests, approval_decisions, work_authorizations | scoped limits/rules; exact quote version/change order, requested amount, due/status; actor/decision/approved amount/conditions/authority snapshot; authorization ledger |
| purchase_orders, purchase_order_items | authorized scope, supplier, amount, line items |
| invoices, invoice_line_items, invoice_allocations, invoice_verifications | contractor, external reference, dates, currency, status, totals; itemized charges; allocated work order/property/asset amounts; verifier/time/outcome |
| payments, payment_allocations, credit_notes, credit_allocations | transaction reference, method, amount, currency, date, reversal links; invoice allocations; credit adjustments |
| budgets, budget_lines, budget_revisions | property/period/currency, category amounts, revision history |
| appointments, appointment_participants, appointment_responses, appointment_history | work order/contractor, start/end/timezone, status, confirmation, cancellation; participant responses and changes |
| attendance_records, entry_permissions | actual arrival/departure, actor/source; occupancy/work order, scope, validity, consent |
| tasks, task_assignments, task_dependencies, task_history, on_call_schedules | source record, priority/due/status, assignee, history, dependencies; primary/backup coverage |
| asset_categories, asset_models, assets | shared model/manufacturer/specs; asset reference, serial, location, purchase/install dates/costs, currency, condition, operational status, lifespan, retired_at |
| asset_movements, asset_condition_history, asset_relationships | effective location, condition assessment, component/replacement links |
| warranties, warranty_claims, asset_replacement_plans | provider/coverage/dates/terms; claim status/cost; replacement year/estimate/confidence |
| service_schedules, service_occurrences | target location/asset, recurrence/timezone, due rule, contractor, checklist; individual due date/status/work order |
| inspection_templates, inspection_template_versions, inspection_template_items, inspections, inspection_results, inspection_findings | versioned checklist, target, inspector, dates, item result/notes/photos, corrective request |
| conversations, conversation_participants, messages, message_read_receipts | scoped thread, participant membership/party, sender, body, reply_to, sent/edited timestamps, channel/external ref; read state |
| communication_logs, notifications, notification_preferences, notification_deliveries, notification_acknowledgments | source, contact, outcome/follow-up; recipient/event/read; channel preferences; delivery attempt/provider status; explicit acknowledgment |
| message_templates, template_versions, announcements, announcement_recipients | category/channel/language, versioned subject/body; audience snapshot, schedule, status, individual recipient |
| contact_endpoints, communication_consents, provider_webhook_events, report_subscriptions | verified destination, consent/opt-out, provider event unique ID, schedule/report scope |
| documents, document_versions, document_categories, document_links, document_access_grants, document_scan_results | logical document; version, filename, private storage key, MIME, bytes, SHA256, uploader/time, scan status; typed links and grants |
| automation_rules, automation_rule_versions, automation_executions, scheduled_jobs, outbox_events, delivery_queue | trigger/condition/action, version, execution, due/lease/retry/idempotency, transactional event, delivery state |
| escalation_policies, escalation_steps, escalation_instances | scoped policy, delay/recipient, acknowledgment and active state |
| audit_logs, security_events, record_access_logs, data_export_logs, retention_policies, legal_holds | actor/action/resource/time/outcome/correlation, redacted before/after, access/export events, retention and holds |
| authenticators, sessions | provider/framework-managed credential references, session expiry/revocation; never raw passwords or tokens in business logs |
| reference_number_sequences | organization, record type, atomic next number; no reuse |

### 12.2 Relationships

```mermaid
erDiagram
 ORGANIZATIONS ||--o{ MEMBERSHIPS : contains
 USERS ||--o{ MEMBERSHIPS : joins
 MEMBERSHIPS ||--o{ ROLE_ASSIGNMENTS : grants
 ORGANIZATIONS ||--o{ PROPERTIES : owns_records
 PROPERTIES ||--o{ UNITS : contains
 PROPERTIES ||--o{ LOCATIONS : contains
 UNITS ||--o{ OCCUPANCIES : hosts
 OCCUPANCIES ||--o{ OCCUPANCY_MEMBERS : includes
 PROPERTIES ||--o{ ASSETS : locates
 ORGANIZATIONS ||--o{ CONTRACTORS : maintains
 CONTRACTORS ||--o{ CONTRACTOR_RATES : prices
 PROPERTIES ||--o{ MAINTENANCE_REQUESTS : receives
 MAINTENANCE_REQUESTS ||--o{ WORK_ORDER_REQUESTS : links
 WORK_ORDERS ||--o{ WORK_ORDER_REQUESTS : links
 WORK_ORDERS ||--o{ QUOTES : receives
 CONTRACTORS ||--o{ QUOTES : submits
 QUOTES ||--o{ QUOTE_VERSIONS : versions
 QUOTE_VERSIONS ||--o{ QUOTE_LINE_ITEMS : itemizes
 WORK_ORDERS ||--o{ APPROVAL_REQUESTS : requires
 APPROVAL_REQUESTS ||--o{ APPROVAL_DECISIONS : records
 WORK_ORDERS ||--o{ APPOINTMENTS : schedules
 WORK_ORDERS ||--o{ INVOICE_ALLOCATIONS : allocates
 INVOICES ||--o{ INVOICE_ALLOCATIONS : allocates
 INVOICES ||--o{ PAYMENT_ALLOCATIONS : receives
 PAYMENTS ||--o{ PAYMENT_ALLOCATIONS : allocates
 ASSETS ||--o{ WARRANTIES : covers
 ASSETS ||--o{ SERVICE_SCHEDULES : schedules
 CONVERSATIONS ||--o{ MESSAGES : contains
 DOCUMENTS ||--o{ DOCUMENT_VERSIONS : versions
```

### 12.3 Integrity, indexing and reporting

Require valid status transitions, positive quantities, valid intervals, matching currency and organization, unique references, contractor invoice duplicate checks, allocation totals, immutable submitted quote versions and approval decisions. Validate property/unit/location/asset consistency and scope. Use optimistic row_version for edits, transaction locks for approvals/payments, idempotency for commands and jobs. Index organization/status/priority/due date for queues; property/reported date; unit/occupancy dates; contractor/work order; work order/quote; appointment start; invoice contractor/date; asset category/property; service due/status; recipient/read/time; conversation/time; audit organization/time. Add indexes from measured query plans. Reporting views: property/unit summary, current occupancy/rates, contractor performance, open requests, work order financials, pending approvals, invoice balances, property expenditure, budget variance, service due, expiring warranties/compliance, manager performance and notification delivery. Enforce invoker/record authorization in views and aggregates; do not expose cross-portfolio totals. Historical facts and source documents remain linked; archive or lawfully anonymize/delete under retention policy.

### 12.4 Migration and database security

Version-controlled migrations in dependency order: extensions, identity, portfolio, contractors, assets, maintenance, finance, scheduling, inspections, documents, communications, automation, audit, policies/indexes/views. Resolve circular references with later constraints. Seed roles/permissions, categories, priorities, payment methods, rate types, templates, currency and measurement units. Never edit deployed migrations; use expand/migrate/contract for breaking changes. Test fresh install and upgrade with realistic data. RLS enabled/forced on organization tables; application uses non-owner non-BYPASSRLS roles, transaction-local verified organization context, scoped membership/record checks; connection pool context cannot leak. Composite FKs prevent cross-org links. RLS alone is not full authorization; test direct IDs, joins, exports, storage, search and workers. Separate migration and runtime credentials.

## 13. Proposed technical architecture (stage 14)

Recommended baseline for review: TypeScript throughout; Next.js/React frontend and server-side API in a modular monolith, PostgreSQL managed service, SQL migrations with a typed query layer (e.g. Drizzle), private S3-compatible object storage, managed identity provider supporting OIDC/passkeys/MFA, separate Node worker using PostgreSQL-backed job queue/outbox, transactional email provider, later SMS/push. Use supported stable versions pinned in lockfile after review; no vendor or hosting commitment yet. Alternative stack acceptable if it meets the same constraints. Avoid microservices initially; split workers from request serving. Browser communicates via HTTPS; API validates identity and scope; service layer owns workflows and transactions; repository layer owns data access; workers process committed events. Use one shared UI component library and stylesheet; no duplicated tenant/manager/landlord business logic.

```text
dwello/
  app/                  # routes, role-specific page composition
  components/           # shared UI, forms, tables, navigation
  styles/styles.css     # canonical application CSS
  modules/              # identity, portfolio, contractors, maintenance,
                        # finance, scheduling, assets, communications
  server/               # authorization, validation, repositories, services
  worker/               # outbox, delivery, scheduled jobs
  database/migrations/  # versioned SQL
  database/seeds/       # reference data
  tests/                # unit, integration, security, end-to-end
  docs/                 # specification, API, data dictionary, runbooks
```

API proposal: `/api/v1/organizations/{orgId}/properties`, `/units`, `/contractors`, `/maintenance-requests`, `/work-orders`, `/quotes`, `/approvals`, `/appointments`, `/invoices`, `/payments`, `/assets`, `/inspections`, `/conversations`, `/notifications`, `/documents`, `/users`, `/reports`. Use scoped resource endpoints, explicit commands such as `POST /work-orders/{id}/complete`, `POST /approvals/{id}/decisions`, `POST /appointments/{id}/responses`; no generic status bypass. Validate schema, pagination/filter/sort allowlists, stable error codes, correlation IDs, optimistic version and idempotency keys for mutations. OpenAPI contract and generated client types recommended. Return only authorized fields. No direct database access from browser.

### 13.1 Security and privacy

Use proven identity provider/framework; secure salted Argon2id if passwords managed locally; long passphrases, compromised password screening, no routine forced rotation, allow password managers. MFA required for privileged/financial roles, passkeys preferred; recovery codes, expiring single-use reset/invite tokens, rate limiting and progressive delays. Secure HttpOnly SameSite cookies, CSRF protection, session rotation/revocation, HTTPS/HSTS, CSP, output encoding, parameterized queries, strict input validation, SSRF protections, dependency scanning and secrets manager. Enforce authorization centrally at every request and job; do not trust client role/organization fields. Private file storage with short-lived authorized URLs, upload size/type limits, content sniffing, malware quarantine, image metadata privacy, checksum/versioning; no public buckets. Redact sensitive logs; append-only audit for significant actions, actor, scope, time, outcome, correlation and safe before/after. Limit platform support access and audit it. Define retention, lawful deletion/anonymization, legal holds, incident response, privacy notices and applicable housing/entry/SMS/accessibility requirements with legal review. No production personal data in test environments.

### 13.2 Reliability and deployment

Separate local/dev/staging/production environments, credentials and storage. CI runs lint/typecheck, unit/integration, migration and security tests, dependency scans, build and staging smoke tests; controlled production approval and rollback plan. Containerized web/worker or equivalent managed deployment; managed PostgreSQL, private storage, TLS, DNS, secrets and monitoring. Environment configuration: DATABASE_URL, identity issuer/client/secret, session secret, storage endpoint/bucket/credentials, email provider key/from, webhook signing secrets, app URL, queue settings; `.env.example` placeholders only, never commit secrets. Transactional outbox saves event with business mutation; worker leases jobs, retries with backoff, deduplicates, dead-letter queue, rechecks current authorization/consent, verifies signed provider webhooks. Monitor uptime, latency, errors, database saturation, queue lag, failed deliveries, emergency escalation and backups. Structured logs with correlation IDs, alert ownership and runbooks. Daily backups plus continuous WAL/PITR, encrypted isolated backups, object versioning and restoration drills. Proposed RPO 15 minutes, RTO 4 hours; validate against chosen infrastructure. Define availability/load targets with reviewers; no guarantees yet.

## 14. Shared CSS and reusable component contract

Existing stylesheet is supplied verbatim in Appendix A and as `styles.css`. Use `.dw-shell`, `.dw-sidebar`, `.dw-nav`, `.dw-topbar`, `.dw-page`, `.dw-grid`, `.dw-card`, `.dw-button`, `.dw-field`, `.dw-input`, `.dw-select`, `.dw-textarea`, `.dw-badge`, `.dw-priority`, `.dw-kpi`, `.dw-table`, `.dw-tabs`, `.dw-lifecycle`, `.dw-timeline`, `.dw-photo-grid`, `.dw-document`, `.dw-alert`. Use modifiers for variants and state; no screen-specific copies. Proposed additions (not implemented in original CSS): board/column, calendar, progress, chat/bubble/composer, inbox, upload, rating, tree, nav group, chart, auth, shared avatar (consolidate existing sidebar avatar), permission matrix extending table, workspace switcher, switch, verification code, password strength, unread indicator and rule builder. Add once and test responsive/keyboard behavior. Review original CSS mobile sticky header overlap, fixed six-step lifecycle, focus visibility, table overflow, small font sizes, contrast, external Google Fonts dependency and accessibility before production. Email templates need email-compatible styles but share brand tokens. Do not treat mockup imagery as production assets.

## 15. Implementation roadmap and acceptance criteria

Phase 1: identity, organization isolation, property/unit/occupancy, shared UI, audit and backups. Phase 2: tenant requests, manager triage, contractors, work orders, appointments. Phase 3: quote versions, approvals, change orders, invoices/payments/budgets, landlord portal. Phase 4: messaging, documents, in-app/email notifications, basic automation and reports. Phase 5: assets, warranties, preventive maintenance, inspections. Phase 6: optional contractor portal, SMS/push, two-way integrations, advanced automation/forecasting, commercial/SaaS features. Basic notifications, secure uploads and emergency handling must ship with any live maintenance intake, even if advanced communication features follow later.

### Acceptance tests (not executed)

- Identity: invitation expiry/reuse, verified account, MFA, session revocation, temporary access expiry, role switching, no self-escalation.
- Isolation: tenant cannot access other occupancy, former tenant cannot see new records, landlord cannot see another owner's costs, manager cannot access unassigned property, contractor cannot see competitors or unassigned jobs, cross-org IDs/FKs rejected, private files/search/export/worker scope enforced.
- Maintenance: multiple jobs per request and multiple requests per job; valid transitions; emergency acknowledgment/escalation; duplicate handling; rescheduling cancels stale reminders; unresolved repair reopens or links follow-up; complete history preserved.
- Finance: immutable quote version, approval limits and change authorization, concurrent approvals, exact rounding, partial payment/credit/refund, duplicate invoice, allocation reconciliation and no double-counted reporting.
- Assets: transfers and replacements retain history, warranty and condition independent, recurrence generates unique occurrences, inspection findings create linked requests.
- Communications: private notes never external, announcement recipients hidden, opt-outs honored, retries/idempotency, delivery vs acknowledgment distinguished, external replies verified, secure links cannot approve by GET, former occupants excluded.
- UI: desktop/tablet/mobile, keyboard navigation, focus, labels, screen reader status, contrast, loading/error/empty states, upload failure recovery, no duplicate component styling.
- Operations: fresh install and migration upgrade, restore database and documents, measured RPO/RTO, queue recovery, alert delivery, audit tamper resistance, security review and penetration test before launch.

## 16. Open decisions for technical review

Confirm launch scope and target users; organization ownership/transfer model; exact permission and approval policies; emergency staffing and escalation obligations; jurisdiction, retention and privacy requirements; identity/hosting/email/SMS providers; deployment region, cost budget, scale and SLA; accessibility testing; document limits; currency/tax/rounding and accounting export; contractor portal timing; domain/trademark availability; final database DDL and API contract; UI component implementation and CSS QA. No estimates or provider pricing have been verified. Stage 13 is logical architecture only; executable migrations, full field-level dictionary, API implementation, automated tests and production deployment remain outstanding.

## Appendix A — Original shared stylesheet (complete source)

The following is the existing stylesheet, included unchanged for review. Proposed components listed above are not yet implemented.

```css
/* Dwello — shared application styles
   One reusable component style per UI element, shared across all screens.
   Screen-specific differences should be handled with layout modifiers and data/state classes,
   not duplicate component rules.
*/

@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Manrope:wght@500;600;700;800&display=swap');

:root {
  color-scheme: light;
  --dwello-navy-950: #09243d;
  --dwello-navy-900: #103653;
  --dwello-navy-800: #174765;
  --dwello-blue-700: #176b9b;
  --dwello-blue-600: #1682b5;
  --dwello-blue-100: #e7f3fa;
  --dwello-teal-700: #147f83;
  --dwello-teal-100: #e3f4f2;

  --dwello-ink: #152b40;
  --dwello-muted: #647789;
  --dwello-subtle: #8a9aaa;
  --dwello-border: #dce5ec;
  --dwello-border-strong: #c7d5df;
  --dwello-surface: #ffffff;
  --dwello-surface-soft: #f5f8fb;
  --dwello-page: #edf2f6;

  --dwello-success: #198754;
  --dwello-success-bg: #e6f5ec;
  --dwello-warning: #a96708;
  --dwello-warning-bg: #fff3dc;
  --dwello-danger: #c43b43;
  --dwello-danger-bg: #fdebed;
  --dwello-info: #176b9b;
  --dwello-info-bg: #e7f3fa;
  --dwello-neutral-bg: #edf1f4;

  --dwello-radius-sm: 7px;
  --dwello-radius-md: 11px;
  --dwello-radius-lg: 16px;
  --dwello-radius-xl: 21px;
  --dwello-shadow-sm: 0 1px 3px rgb(12 39 61 / 7%);
  --dwello-shadow-md: 0 5px 18px rgb(12 39 61 / 8%);
  --dwello-shadow-lg: 0 12px 34px rgb(12 39 61 / 12%);

  --dwello-sidebar-width: 248px;
  --dwello-topbar-height: 72px;
  --dwello-space-1: 4px;
  --dwello-space-2: 8px;
  --dwello-space-3: 12px;
  --dwello-space-4: 16px;
  --dwello-space-5: 20px;
  --dwello-space-6: 24px;
  --dwello-space-8: 32px;

  font-family: "DM Sans", Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: var(--dwello-ink);
  background: var(--dwello-page);
  font-synthesis: none;
  text-rendering: optimizeLegibility;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  min-width: 320px;
  min-height: 100%;
  scroll-behavior: smooth;
}

body {
  min-width: 320px;
  min-height: 100vh;
  margin: 0;
  background: var(--dwello-page);
  color: var(--dwello-ink);
  font-size: 14px;
  line-height: 1.5;
}

button,
input,
select,
textarea {
  font: inherit;
}

button {
  cursor: pointer;
}

button:disabled,
input:disabled,
select:disabled,
textarea:disabled {
  cursor: not-allowed;
  opacity: 0.58;
}

a {
  color: var(--dwello-blue-700);
  text-decoration: none;
}

a:hover {
  text-decoration: underline;
}

img,
svg {
  max-width: 100%;
}

/* Application shell */

.dw-app {
  min-height: 100vh;
}

.dw-shell {
  display: grid;
  grid-template-columns: var(--dwello-sidebar-width) minmax(0, 1fr);
  min-height: 100vh;
}

.dw-sidebar {
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 600px;
  padding: 22px 14px 16px;
  overflow-y: auto;
  color: #fff;
  background: linear-gradient(180deg, var(--dwello-navy-950), var(--dwello-navy-900));
}

.dw-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 10px 24px;
  color: #fff;
  font-family: Manrope, sans-serif;
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -0.7px;
}

.dw-brand__mark {
  display: grid;
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  place-items: center;
  border: 2px solid rgb(255 255 255 / 88%);
  border-radius: 10px;
  color: #fff;
  font-size: 18px;
}

.dw-user {
  display: flex;
  align-items: center;
  gap: 11px;
  margin: 0 4px 22px;
  padding: 12px 10px;
  border: 1px solid rgb(255 255 255 / 12%);
  border-radius: var(--dwello-radius-md);
  background: rgb(255 255 255 / 7%);
}

.dw-user__avatar {
  display: grid;
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
  place-items: center;
  overflow: hidden;
  border-radius: 50%;
  background: #d8e9f2;
  color: var(--dwello-navy-900);
  font-weight: 700;
}

.dw-user__meta {
  min-width: 0;
}

.dw-user__name {
  display: block;
  overflow: hidden;
  color: #fff;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dw-user__role {
  display: block;
  color: #c3d4df;
  font-size: 12px;
}

.dw-nav {
  display: grid;
  gap: 5px;
}

.dw-nav__link {
  display: flex;
  min-height: 42px;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--dwello-radius-sm);
  color: #d8e5ed;
  font-weight: 600;
  transition: background 140ms ease, color 140ms ease;
}

.dw-nav__link:hover,
.dw-nav__link[aria-current="page"] {
  background: linear-gradient(90deg, #117da2, #12668d);
  color: #fff;
  text-decoration: none;
}

.dw-nav__icon {
  display: grid;
  width: 20px;
  flex: 0 0 20px;
  place-items: center;
  font-size: 17px;
}

.dw-nav__label {
  min-width: 0;
  flex: 1;
}

.dw-nav__count {
  display: inline-grid;
  min-width: 21px;
  height: 21px;
  place-items: center;
  padding: 0 5px;
  border-radius: 99px;
  background: var(--dwello-danger);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
}

.dw-sidebar__footer {
  margin-top: auto;
  padding-top: 18px;
  border-top: 1px solid rgb(255 255 255 / 16%);
}

.dw-main {
  min-width: 0;
  padding: 0 28px 32px;
}

.dw-topbar {
  position: sticky;
  z-index: 20;
  top: 0;
  display: flex;
  min-height: var(--dwello-topbar-height);
  align-items: center;
  gap: 16px;
  padding: 12px 0;
  background: rgb(237 242 246 / 94%);
  backdrop-filter: blur(12px);
}

.dw-topbar__search {
  width: min(620px, 100%);
  margin-right: auto;
}

.dw-topbar__actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.dw-page {
  display: grid;
  gap: var(--dwello-space-5);
  max-width: 1700px;
  margin: 0 auto;
}

.dw-page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  padding: 12px 0 2px;
}

.dw-page-header__content {
  min-width: 0;
}

.dw-breadcrumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  color: var(--dwello-muted);
  font-size: 12px;
}

.dw-page-title {
  margin: 0;
  color: var(--dwello-navy-950);
  font-family: Manrope, sans-serif;
  font-size: clamp(22px, 2vw, 30px);
  font-weight: 800;
  letter-spacing: -0.8px;
  line-height: 1.2;
}

.dw-page-subtitle {
  margin: 6px 0 0;
  color: var(--dwello-muted);
  font-size: 14px;
}

.dw-page-header__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px;
}

/* Reusable layout primitives */

.dw-grid {
  display: grid;
  gap: var(--dwello-space-4);
}

.dw-grid--2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.dw-grid--3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.dw-grid--4 {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.dw-grid--main-aside {
  grid-template-columns: minmax(0, 1.7fr) minmax(280px, 1fr);
}

.dw-grid--work-order {
  grid-template-columns: minmax(0, 1.35fr) minmax(260px, 0.8fr) minmax(300px, 1.25fr);
}

.dw-stack {
  display: flex;
  flex-direction: column;
  gap: var(--dwello-space-4);
}

.dw-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--dwello-space-2);
}

.dw-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.dw-span-2 {
  grid-column: span 2;
}

.dw-span-3 {
  grid-column: span 3;
}

/* Cards and content sections */

.dw-card {
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--dwello-border);
  border-radius: var(--dwello-radius-lg);
  background: var(--dwello-surface);
  box-shadow: var(--dwello-shadow-sm);
}

.dw-card__header {
  display: flex;
  min-height: 48px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--dwello-border);
}

.dw-card__title {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0;
  color: var(--dwello-navy-900);
  font-family: Manrope, sans-serif;
  font-size: 15px;
  font-weight: 800;
}

.dw-card__body {
  padding: 16px;
}

.dw-card__footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 9px;
  padding: 12px 16px;
  border-top: 1px solid var(--dwello-border);
  background: var(--dwello-surface-soft);
}

.dw-card--highlight {
  border-color: #b9d9e8;
  background: linear-gradient(145deg, #fff, #f1f8fc);
}

.dw-section-title {
  margin: 0 0 12px;
  color: var(--dwello-navy-900);
  font-family: Manrope, sans-serif;
  font-size: 16px;
  font-weight: 800;
}

/* Buttons */

.dw-button {
  display: inline-flex;
  min-height: 38px;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 9px 14px;
  border: 1px solid transparent;
  border-radius: var(--dwello-radius-sm);
  background: var(--dwello-blue-700);
  color: #fff;
  font-weight: 700;
  line-height: 1.2;
  transition: background 140ms ease, border-color 140ms ease, transform 140ms ease;
}

.dw-button:hover {
  background: var(--dwello-navy-800);
  color: #fff;
  text-decoration: none;
}

.dw-button:active {
  transform: translateY(1px);
}

.dw-button--secondary {
  border-color: var(--dwello-border-strong);
  background: #fff;
  color: var(--dwello-navy-900);
}

.dw-button--secondary:hover {
  border-color: #9bb9cb;
  background: var(--dwello-blue-100);
  color: var(--dwello-navy-950);
}

.dw-button--quiet {
  background: transparent;
  color: var(--dwello-blue-700);
}

.dw-button--quiet:hover {
  background: var(--dwello-blue-100);
  color: var(--dwello-navy-900);
}

.dw-button--danger {
  background: var(--dwello-danger);
}

.dw-button--danger:hover {
  background: #a92f37;
}

.dw-button--small {
  min-height: 30px;
  padding: 6px 10px;
  font-size: 12px;
}

.dw-button--icon {
  width: 38px;
  min-width: 38px;
  padding: 0;
}

/* Form controls */

.dw-field {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.dw-field__label {
  color: var(--dwello-ink);
  font-size: 12px;
  font-weight: 700;
}

.dw-field__hint {
  color: var(--dwello-muted);
  font-size: 11px;
}

.dw-input,
.dw-select,
.dw-textarea {
  width: 100%;
  min-height: 40px;
  padding: 9px 11px;
  border: 1px solid var(--dwello-border-strong);
  border-radius: var(--dwello-radius-sm);
  outline: none;
  background: #fff;
  color: var(--dwello-ink);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.dw-textarea {
  min-height: 104px;
  resize: vertical;
}

.dw-input:focus,
.dw-select:focus,
.dw-textarea:focus {
  border-color: var(--dwello-blue-600);
  box-shadow: 0 0 0 3px rgb(22 130 181 / 13%);
}

.dw-input::placeholder,
.dw-textarea::placeholder {
  color: #9aa9b6;
}

.dw-input--search {
  padding-left: 40px;
}

.dw-search {
  position: relative;
}

.dw-search__icon {
  position: absolute;
  top: 50%;
  left: 13px;
  color: var(--dwello-muted);
  pointer-events: none;
  transform: translateY(-50%);
}

.dw-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.dw-form-grid--3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.dw-check-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  color: var(--dwello-ink);
  font-size: 13px;
}

.dw-check-row input {
  margin-top: 3px;
  accent-color: var(--dwello-blue-700);
}

/* Status, priority and metadata */

.dw-badge {
  display: inline-flex;
  min-height: 23px;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 1px solid transparent;
  border-radius: 99px;
  background: var(--dwello-neutral-bg);
  color: #526575;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
}

.dw-badge--success {
  background: var(--dwello-success-bg);
  color: var(--dwello-success);
}

.dw-badge--warning {
  background: var(--dwello-warning-bg);
  color: var(--dwello-warning);
}

.dw-badge--danger {
  background: var(--dwello-danger-bg);
  color: var(--dwello-danger);
}

.dw-badge--info {
  background: var(--dwello-info-bg);
  color: var(--dwello-info);
}

.dw-badge--outline {
  border-color: var(--dwello-border-strong);
  background: #fff;
  color: var(--dwello-muted);
}

.dw-priority {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
}

.dw-priority::before {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #93a2af;
  content: "";
}

.dw-priority--low::before {
  background: #3c9a72;
}

.dw-priority--medium::before {
  background: #d69a27;
}

.dw-priority--high::before {
  background: #df7136;
}

.dw-priority--urgent::before {
  background: #c43b43;
}

.dw-meta {
  display: grid;
  gap: 3px;
}

.dw-meta__label {
  color: var(--dwello-muted);
  font-size: 11px;
  font-weight: 600;
}

.dw-meta__value {
  color: var(--dwello-navy-950);
  font-size: 14px;
  font-weight: 700;
}

.dw-muted {
  color: var(--dwello-muted);
}

.dw-small {
  font-size: 12px;
}

.dw-number {
  font-variant-numeric: tabular-nums;
}

/* KPI cards */

.dw-kpi {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 13px;
  padding: 16px;
  border: 1px solid var(--dwello-border);
  border-radius: var(--dwello-radius-lg);
  background: #fff;
  box-shadow: var(--dwello-shadow-sm);
}

.dw-kpi__icon {
  display: grid;
  width: 42px;
  height: 42px;
  flex: 0 0 42px;
  place-items: center;
  border-radius: 12px;
  background: var(--dwello-blue-100);
  color: var(--dwello-blue-700);
  font-size: 19px;
}

.dw-kpi__value {
  display: block;
  color: var(--dwello-navy-950);
  font-family: Manrope, sans-serif;
  font-size: 23px;
  font-weight: 800;
  line-height: 1.15;
}

.dw-kpi__label {
  display: block;
  margin-top: 3px;
  color: var(--dwello-muted);
  font-size: 11px;
  font-weight: 600;
}

/* Tables */

.dw-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.dw-table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}

.dw-table th,
.dw-table td {
  padding: 11px 13px;
  border-bottom: 1px solid var(--dwello-border);
  vertical-align: middle;
}

.dw-table th {
  background: var(--dwello-surface-soft);
  color: var(--dwello-muted);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.25px;
  white-space: nowrap;
}

.dw-table td {
  color: var(--dwello-ink);
  font-size: 12px;
}

.dw-table tbody tr:hover {
  background: #f7fafc;
}

.dw-table tbody tr:last-child td {
  border-bottom: 0;
}

.dw-table__primary {
  display: block;
  color: var(--dwello-navy-950);
  font-weight: 700;
}

.dw-table__secondary {
  display: block;
  margin-top: 2px;
  color: var(--dwello-muted);
  font-size: 11px;
}

/* Tabs */

.dw-tabs {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  padding: 5px;
  border: 1px solid var(--dwello-border);
  border-radius: var(--dwello-radius-md);
  background: #fff;
  scrollbar-width: thin;
}

.dw-tabs__item {
  display: inline-flex;
  min-height: 38px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 8px 13px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dwello-muted);
  font-size: 12px;
  font-weight: 700;
}

.dw-tabs__item:hover {
  background: var(--dwello-surface-soft);
  color: var(--dwello-navy-900);
}

.dw-tabs__item[aria-selected="true"] {
  background: var(--dwello-blue-100);
  color: var(--dwello-blue-700);
  box-shadow: inset 0 -2px 0 var(--dwello-blue-700);
}

/* Work-order lifecycle */

.dw-lifecycle {
  display: grid;
  grid-template-columns: repeat(6, minmax(100px, 1fr));
  gap: 8px;
  padding: 16px;
  border: 1px solid var(--dwello-border);
  border-radius: var(--dwello-radius-lg);
  background: #fff;
}

.dw-lifecycle__step {
  position: relative;
  display: grid;
  justify-items: center;
  gap: 7px;
  color: var(--dwello-muted);
  text-align: center;
  font-size: 11px;
  font-weight: 700;
}

.dw-lifecycle__step:not(:last-child)::after {
  position: absolute;
  top: 14px;
  left: calc(50% + 18px);
  width: calc(100% - 28px);
  height: 2px;
  background: var(--dwello-border);
  content: "";
}

.dw-lifecycle__marker {
  z-index: 1;
  display: grid;
  width: 29px;
  height: 29px;
  place-items: center;
  border: 2px solid var(--dwello-border-strong);
  border-radius: 50%;
  background: #fff;
  color: var(--dwello-muted);
}

.dw-lifecycle__step.is-complete {
  color: var(--dwello-success);
}

.dw-lifecycle__step.is-complete .dw-lifecycle__marker {
  border-color: var(--dwello-success);
  background: var(--dwello-success);
  color: #fff;
}

.dw-lifecycle__step.is-complete:not(:last-child)::after {
  background: var(--dwello-success);
}

.dw-lifecycle__step.is-current {
  color: var(--dwello-blue-700);
}

.dw-lifecycle__step.is-current .dw-lifecycle__marker {
  border-color: var(--dwello-blue-600);
  background: var(--dwello-blue-100);
  color: var(--dwello-blue-700);
  box-shadow: 0 0 0 4px rgb(22 130 181 / 10%);
}

/* Activity timeline */

.dw-timeline {
  display: grid;
  gap: 0;
}

.dw-timeline__item {
  position: relative;
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr);
  gap: 11px;
  padding-bottom: 18px;
}

.dw-timeline__item:not(:last-child)::before {
  position: absolute;
  top: 22px;
  bottom: 0;
  left: 10px;
  width: 2px;
  background: var(--dwello-border);
  content: "";
}

.dw-timeline__marker {
  z-index: 1;
  display: grid;
  width: 22px;
  height: 22px;
  place-items: center;
  border: 2px solid #fff;
  border-radius: 50%;
  background: var(--dwello-blue-600);
  color: #fff;
  box-shadow: 0 0 0 1px var(--dwello-blue-600);
  font-size: 10px;
}

.dw-timeline__content {
  min-width: 0;
}

.dw-timeline__title {
  color: var(--dwello-ink);
  font-size: 12px;
  font-weight: 700;
}

.dw-timeline__time {
  display: block;
  margin-top: 3px;
  color: var(--dwello-muted);
  font-size: 11px;
}

/* Photos and documents */

.dw-photo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(105px, 1fr));
  gap: 9px;
}

.dw-photo {
  aspect-ratio: 4 / 3;
  overflow: hidden;
  border: 1px solid var(--dwello-border);
  border-radius: var(--dwello-radius-sm);
  background: var(--dwello-surface-soft);
}

.dw-photo img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.dw-document {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px;
  border: 1px solid var(--dwello-border);
  border-radius: var(--dwello-radius-sm);
  background: #fff;
}

.dw-document__icon {
  display: grid;
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  place-items: center;
  border-radius: 8px;
  background: var(--dwello-blue-100);
  color: var(--dwello-blue-700);
}

.dw-document__name {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
  color: var(--dwello-ink);
  font-size: 12px;
  font-weight: 700;
}

/* Alerts, empty states and separators */

.dw-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--dwello-border);
  border-radius: var(--dwello-radius-md);
  background: var(--dwello-surface-soft);
  color: var(--dwello-ink);
  font-size: 12px;
}

.dw-alert--info {
  border-color: #c5e0ef;
  background: var(--dwello-info-bg);
}

.dw-alert--success {
  border-color: #c5e8d2;
  background: var(--dwello-success-bg);
}

.dw-alert--warning {
  border-color: #f0d9a8;
  background: var(--dwello-warning-bg);
}

.dw-alert--danger {
  border-color: #f1c8cb;
  background: var(--dwello-danger-bg);
}

.dw-divider {
  height: 1px;
  border: 0;
  background: var(--dwello-border);
}

.dw-empty {
  display: grid;
  min-height: 180px;
  align-content: center;
  justify-items: center;
  gap: 9px;
  padding: 24px;
  color: var(--dwello-muted);
  text-align: center;
}

.dw-empty__title {
  color: var(--dwello-navy-900);
  font-weight: 800;
}

/* Utility classes */

.dw-text-right {
  text-align: right;
}

.dw-text-center {
  text-align: center;
}

.dw-nowrap {
  white-space: nowrap;
}

.dw-truncate {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dw-hidden {
  display: none !important;
}

.dw-mt-0 { margin-top: 0; }
.dw-mt-2 { margin-top: 8px; }
.dw-mt-3 { margin-top: 12px; }
.dw-mt-4 { margin-top: 16px; }
.dw-mb-0 { margin-bottom: 0; }
.dw-mb-2 { margin-bottom: 8px; }
.dw-mb-3 { margin-bottom: 12px; }
.dw-mb-4 { margin-bottom: 16px; }

/* Tablet */

@media (max-width: 1180px) {
  :root {
    --dwello-sidebar-width: 218px;
  }

  .dw-main {
    padding-right: 20px;
    padding-left: 20px;
  }

  .dw-grid--4 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .dw-grid--work-order {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .dw-grid--work-order > :last-child {
    grid-column: span 2;
  }
}

/* Mobile */

@media (max-width: 760px) {
  :root {
    --dwello-sidebar-width: 0px;
    --dwello-topbar-height: 62px;
  }

  .dw-shell {
    display: block;
  }

  .dw-sidebar {
    position: sticky;
    z-index: 30;
    top: 0;
    display: block;
    width: 100%;
    height: auto;
    min-height: 0;
    padding: 8px 12px;
  }

  .dw-brand {
    padding: 2px 4px 8px;
    font-size: 20px;
  }

  .dw-brand__mark {
    width: 30px;
    height: 30px;
    flex-basis: 30px;
  }

  .dw-user,
  .dw-sidebar__footer {
    display: none;
  }

  .dw-nav {
    display: flex;
    gap: 5px;
    overflow-x: auto;
    padding-bottom: 2px;
    scrollbar-width: none;
  }

  .dw-nav::-webkit-scrollbar {
    display: none;
  }

  .dw-nav__link {
    min-height: 37px;
    flex: 0 0 auto;
    gap: 7px;
    padding: 8px 10px;
    font-size: 11px;
  }

  .dw-nav__icon {
    font-size: 15px;
  }

  .dw-main {
    padding: 0 14px 24px;
  }

  .dw-topbar {
    min-height: 56px;
  }

  .dw-page-header {
    flex-direction: column;
  }

  .dw-page-header__actions {
    width: 100%;
  }

  .dw-grid--2,
  .dw-grid--3,
  .dw-grid--4,
  .dw-grid--main-aside,
  .dw-grid--work-order,
  .dw-form-grid,
  .dw-form-grid--3 {
    grid-template-columns: minmax(0, 1fr);
  }

  .dw-grid--work-order > :last-child,
  .dw-span-2,
  .dw-span-3 {
    grid-column: auto;
  }

  .dw-kpi {
    padding: 12px;
  }

  .dw-kpi__value {
    font-size: 20px;
  }

  .dw-lifecycle {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    row-gap: 16px;
  }

  .dw-lifecycle__step:nth-child(3)::after {
    display: none;
  }

  .dw-card__body {
    padding: 13px;
  }

  .dw-card__header {
    padding: 11px 13px;
  }

  .dw-table {
    min-width: 650px;
  }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    scroll-behavior: auto !important;
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
  }
}

```
