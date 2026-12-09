import type { PoolConfig } from "pg";
import { SUPABASE_ROOT_CA_2021 } from "./supabase-ca";

/** Connection-string parameters that would override the TLS settings chosen here. */
const SSL_URL_PARAMS = ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"];

function isSupabaseHost(hostname: string): boolean {
  return hostname.endsWith(".supabase.com") || hostname.endsWith(".supabase.co");
}

/**
 * Connection settings for a DATABASE_URL. Supabase hosts always use TLS with
 * the certificate and host name verified against Supabase's root CA, whatever
 * the URL says (node-postgres does not trust that CA by default, and lets URL
 * parameters override the `ssl` option, so they are removed). Other hosts,
 * such as a local database, keep whatever the URL specifies.
 */
export function connectionConfig(connectionString: string): Pick<PoolConfig, "connectionString" | "ssl"> {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("DATABASE_URL is not a valid postgres:// URL");
  }
  if (!isSupabaseHost(url.hostname)) {
    return { connectionString };
  }
  for (const param of SSL_URL_PARAMS) {
    url.searchParams.delete(param);
  }
  return {
    connectionString: url.toString(),
    ssl: { ca: SUPABASE_ROOT_CA_2021, rejectUnauthorized: true },
  };
}
