/**
 * Seeds reference data from code: permissions and system roles
 * (server/authz/catalog.ts) and property types. Idempotent; run after every
 * migration with owner credentials:  npm run db:seed
 */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { requireEnv } from "../../server/config/env";
import { connectionConfig } from "../../server/db/tls";
import { PERMISSIONS, SYSTEM_ROLES } from "../../server/authz/catalog";
import { PROPERTY_TYPES } from "./property-types";

export async function seedReferenceData(connectionString: string): Promise<void> {
  const pool = new Pool({ ...connectionConfig(connectionString), max: 1 });
  const db = drizzle(pool);
  try {
    await db.transaction(async (tx) => {
      for (const [code, permission] of Object.entries(PERMISSIONS)) {
        const isSecurity = "security" in permission && permission.security === true;
        await tx.execute(sql`
          insert into identity.permissions (code, category, description, is_security)
          values (${code}, ${permission.category}, ${permission.description}, ${isSecurity})
          on conflict (code) do update
            set category = excluded.category, description = excluded.description, is_security = excluded.is_security`);
      }

      for (const role of SYSTEM_ROLES) {
        const scopes = `{${role.assignableScopes.join(",")}}`;
        await tx.execute(sql`
          insert into identity.roles (key, name, description, portal, relationship, assignable_scopes, is_system)
          values (${role.key}, ${role.name}, ${role.description}, ${role.portal}, ${role.relationship}, ${scopes}::text[], true)
          on conflict (key) do update
            set name = excluded.name, description = excluded.description, portal = excluded.portal,
                relationship = excluded.relationship, assignable_scopes = excluded.assignable_scopes`);
        const codes = `{${role.permissions.join(",")}}`;
        // Make the role's permissions exactly match the catalog.
        await tx.execute(sql`
          delete from identity.role_permissions rp
          using identity.roles r
          where rp.role_id = r.id and r.key = ${role.key} and not (rp.permission_code = any(${codes}::text[]))`);
        await tx.execute(sql`
          insert into identity.role_permissions (role_id, permission_code)
          select r.id, p.code from identity.roles r cross join unnest(${codes}::text[]) as p(code)
          where r.key = ${role.key}
          on conflict do nothing`);
      }

      for (const [index, type] of PROPERTY_TYPES.entries()) {
        await tx.execute(sql`
          insert into portfolio.property_types (code, label, category, sort_order)
          values (${type.code}, ${type.label}, ${type.category}, ${index + 1})
          on conflict (code) do update
            set label = excluded.label, category = excluded.category, sort_order = excluded.sort_order`);
      }
    });
  } finally {
    await pool.end();
  }
}

const isDirectRun = process.argv[1]?.endsWith("reference.ts");
if (isDirectRun) {
  seedReferenceData(requireEnv("MIGRATION_DATABASE_URL"))
    .then(() => console.log("Reference data seeded."))
    .catch((error) => {
      console.error("Seeding failed:", error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
