import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { runReminders } from "@/modules/automation/service";
import { sendDigests } from "@/modules/google/digest";
import { syncCalendars } from "@/modules/google/service";

export const maxDuration = 300;

const NO_STORE = { "cache-control": "no-store" };

/** Compares digests so neither the length nor the content of the secret leaks through timing. */
function matches(header: string | null, secret: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return header !== null && timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

/**
 * Daily sweep, called by Vercel Cron with `Authorization: Bearer $CRON_SECRET`.
 * Denies by default: without a configured secret nobody can run it. Returns
 * counts only.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < 32 || !matches(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const summary = await runReminders();
  // New preventive dates first, then everyone's Dwello calendar.
  const calendars = await syncCalendars();
  // Then each opted-in person's Daily Email, from and to their own Gmail.
  const emails = await sendDigests();
  const failed = summary.failed + calendars.failed + emails.failed;
  return NextResponse.json({ status: failed > 0 ? "partial" : "ok", ...summary, calendars, emails }, { headers: NO_STORE });
}
