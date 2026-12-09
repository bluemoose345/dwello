import { NextResponse } from "next/server";

/** Liveness only: no database or configuration details are exposed. */
export function GET() {
  return NextResponse.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}
