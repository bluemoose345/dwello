import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { requireEnv } from "@/server/config/env";
import * as schema from "@/server/db/schema";
import { connectionConfig } from "@/server/db/tls";

export type Database = NodePgDatabase<typeof schema>;

let pool: Pool | undefined;
let database: Database | undefined;

/**
 * Lazily created connection pool. DATABASE_URL should point at the Supabase
 * transaction pooler with the runtime login (see docs/runbooks/database.md).
 * Code must not query through this directly: use withScope() / withSystemScope()
 * from server/db/scope.ts so row level security always applies.
 */
export function getDatabase(): Database {
  if (!database) {
    pool = new Pool({
      ...connectionConfig(requireEnv("DATABASE_URL")),
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });
    // An idle connection the database or pooler closes (restart, failover)
    // reports here; without a listener it would crash the process. The pool
    // drops that connection and opens a new one on the next query.
    pool.on("error", (error) => {
      console.error("Idle database connection closed:", error.message);
    });
    database = drizzle(pool, { schema });
  }
  return database;
}

export async function closeDatabase(): Promise<void> {
  await pool?.end();
  pool = undefined;
  database = undefined;
}
