# On-screen text

These rules come from the product owner and apply to every screen. `tests/unit/ui-copy.test.ts` checks them on every test run.

- **No explanatory text.** No hints under fields, page subtitles, card descriptions, empty-state sentences, "coming soon" notices, role descriptions or "(optional)". There are no `<p>` elements on screens, and `Field`, `SelectField` and `PageHeader` have no hint or subtitle props.
- **Title Case** for every label, heading, button, link, table header, badge, navigation item and option.
- **As few words as possible.** Labels and headings have at most four words, and usually one to three: "Email Address", not "Their email address".
- **No record numbers.** Record numbers (PROP-, MR-, WO-, QT-, CTR-, AST-, INV-, INS-, APR-) and other internal ids are never shown, in screens, timelines, notifications, reminders or labels. Name a record by its name or title. Numbers people type in, such as a contractor's invoice number, are fine.
- **Messages** are for errors and essential status only: one short sentence of at most ten words.
- **Role names** are short: Administrator, Property Manager, Maintenance Coordinator, Technician, Administrative Assistant, Accounts Officer, Auditor, Landlord, Tenant.
- Password fields use `PasswordField`, which has a show/hide (eye) button.
