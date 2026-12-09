# Business modules

Each module owns its Drizzle schema (`schema.ts`), input validation and services. Modules call each other only
through exported service functions, never through another module's tables.

| Module | Phase | Status |
|---|---|---|
| identity | 1 | Users, memberships, scoped role assignments, parties, invitations (schema) |
| portfolio | 1 | Properties, buildings, floors, units, property groups, ownership, occupancy |
| maintenance | 2 | Requests, triage, work orders |
| contractors | 2 | Shared directory, trades, rates, compliance |
| scheduling | 2 | Appointments, entry permissions |
| finance | 3 | Quotes, approvals, change orders, invoices, payments, budgets |
| communications | 4 | Messages, notifications, announcements, templates |
| assets | 5 | Assets, warranties, preventive maintenance, inspections |
