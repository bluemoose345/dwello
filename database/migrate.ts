/**
 * Applies versioned SQL migrations from database/migrations in order.
 *
 * Uses MIGRATION_DATABASE_URL: the owner credentials (Supabase "postgres"),
 * which must have BYPASSRLS. The runtime DATABASE_URL is never used here.
 * Applied migrations are recorded in drizzle.__drizzle_migrations; never edit
 * a migration after it has been applied anywhere. Add a new one instead.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { requireEnv } from "../server/config/env";
import { connectionConfig } from "../server/db/tls";

async function main() {
  const pool = new Pool({ ...connectionConfig(requireEnv("MIGRATION_DATABASE_URL")), max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "database/migrations" });
    console.log("Migrations applied.");
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Migration failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
