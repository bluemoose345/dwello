import { defineConfig } from "drizzle-kit";

// drizzle-kit only generates SQL from the TypeScript schema. Migrations are
// applied by database/migrate.ts with MIGRATION_DATABASE_URL (owner credentials),
// never with the runtime DATABASE_URL.
export default defineConfig({
  dialect: "postgresql",
  schema: ["./modules/*/schema.ts", "./server/*/schema.ts"],
  out: "./database/migrations",
  schemaFilter: ["identity", "portfolio", "maintenance", "contractors", "documents", "messaging", "finance", "assets", "preventive", "inspections", "audit", "automation", "reference"],
  strict: true,
  verbose: true,
});
