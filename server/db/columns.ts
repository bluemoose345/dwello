import { integer, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Common columns for organization-owned business tables (spec 12):
 * created/updated/archived actor and time, plus row_version for optimistic
 * concurrency. A database trigger (app.touch_row) bumps updated_at and
 * row_version on every update, so callers never set them by hand.
 *
 * Actor columns hold identity.users ids. Their foreign keys are declared in
 * each schema file so that this helper has no import cycle.
 */
export const timestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  rowVersion: integer("row_version").notNull().default(1),
});

export const actorColumns = () => ({
  createdBy: uuid("created_by"),
  updatedBy: uuid("updated_by"),
});

export const archiveColumns = () => ({
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  archivedBy: uuid("archived_by"),
});
