import "server-only";
import { after } from "next/server";
import { googleDeps, syncCalendars } from "@/modules/google/service";

/**
 * After a visit, inspection or preventive change commits, brings the Dwello
 * calendars of everyone connected in that workspace up to date, each with
 * their own access. Runs after the response; the daily run catches anything
 * this misses.
 */
export function requestCalendarSync(organizationId: string): void {
  const deps = googleDeps();
  if (!deps) return;
  after(async () => {
    try {
      await syncCalendars({ organizationId }, deps);
    } catch (error) {
      console.error("google: calendar sync after a change failed", { error: error instanceof Error ? error.message : "unknown" });
    }
  });
}
