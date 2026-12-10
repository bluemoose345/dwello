import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const runReminders = vi.fn(async () => ({ members: 2, generated: 1, sent: 3, failed: 0 }));
vi.mock("@/modules/automation/service", () => ({ runReminders }));
const syncCalendars = vi.fn(async () => ({ users: 1, failed: 0 }));
vi.mock("@/modules/google/service", () => ({ syncCalendars }));
const sendDigests = vi.fn(async () => ({ users: 1, sent: 1, failed: 0 }));
vi.mock("@/modules/google/digest", () => ({ sendDigests }));

const { GET } = await import("@/app/api/cron/daily/route");

const SECRET = "a".repeat(64);
const call = (authorization?: string) =>
  GET(new NextRequest("http://localhost/api/cron/daily", { headers: authorization ? { authorization } : {} }));

describe("daily cron route", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    runReminders.mockClear();
    syncCalendars.mockClear();
    sendDigests.mockClear();
  });

  it("refuses every call when no secret is configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    expect((await call()).status).toBe(401);
    expect(runReminders).not.toHaveBeenCalled();
    expect(syncCalendars).not.toHaveBeenCalled();
    expect(sendDigests).not.toHaveBeenCalled();
  });

  it("refuses a short secret, a wrong secret and a missing header", async () => {
    vi.stubEnv("CRON_SECRET", "short-secret");
    expect((await call("Bearer short-secret")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", SECRET);
    expect((await call(`Bearer ${"b".repeat(64)}`)).status).toBe(401);
    expect((await call(SECRET)).status).toBe(401);
    expect((await call()).status).toBe(401);
    expect(runReminders).not.toHaveBeenCalled();
  });

  it("runs the sweep with the right secret and returns counts only", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const response = await call(`Bearer ${SECRET}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok", members: 2, generated: 1, sent: 3, failed: 0, calendars: { users: 1, failed: 0 }, emails: { users: 1, sent: 1, failed: 0 } });
    expect(runReminders).toHaveBeenCalledTimes(1);
    expect(syncCalendars).toHaveBeenCalledTimes(1);
    expect(sendDigests).toHaveBeenCalledTimes(1);
  });
});
