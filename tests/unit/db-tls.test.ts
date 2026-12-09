import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SUPABASE_ROOT_CA_2021 } from "@/server/db/supabase-ca";
import { connectionConfig } from "@/server/db/tls";

describe("database TLS", () => {
  it("verifies Supabase hosts against the Supabase root CA, ignoring URL ssl settings", () => {
    const config = connectionConfig(
      "postgres://dwello_web.ref:secret@aws-1-us-east-1.pooler.supabase.com:6543/postgres?sslmode=no-verify&application_name=web",
    );
    expect(config.ssl).toEqual({ ca: SUPABASE_ROOT_CA_2021, rejectUnauthorized: true });
    const url = new URL(config.connectionString!);
    expect(url.searchParams.has("sslmode")).toBe(false);
    expect(url.searchParams.get("application_name")).toBe("web");
    expect(url.password).toBe("secret");
  });

  it("covers direct Supabase hosts too", () => {
    expect(connectionConfig("postgres://postgres:x@db.ref.supabase.co:5432/postgres").ssl).toBeTruthy();
  });

  it("leaves other hosts as configured", () => {
    const local = "postgres://owner:pw@localhost:5432/dwello_dev?sslmode=disable";
    expect(connectionConfig(local)).toEqual({ connectionString: local });
    expect(connectionConfig("postgres://u:p@supabase.com.evil.example/db").ssl).toBeUndefined();
  });

  it("rejects a malformed URL without echoing it", () => {
    expect(() => connectionConfig("not a url with secret")).toThrow(/^DATABASE_URL is not a valid postgres:\/\/ URL$/);
  });

  it("bundles the real Supabase Root 2021 CA", () => {
    const cert = new X509Certificate(SUPABASE_ROOT_CA_2021);
    expect(cert.subject).toContain("CN=Supabase Root 2021 CA");
    expect(cert.fingerprint256).toBe(
      "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA",
    );
    expect(cert.ca).toBe(true);
  });
});
