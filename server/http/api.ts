import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { getCurrentUser, type CurrentUser } from "@/server/auth/current-user";
import { loadAccessContext } from "@/server/authz/access-context";
import type { AccessContext } from "@/server/authz/policy";
import { withScope } from "@/server/db/scope";
import { AppError } from "@/server/http/errors";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CORRELATION_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ApiContext {
  request: NextRequest;
  correlationId: string;
  user: CurrentUser;
}

function errorBody(code: string, message: string, correlationId: string, details?: unknown) {
  return { error: { code, message, correlationId, ...(details === undefined ? {} : { details }) } };
}

export function json(body: unknown, init: { status?: number; correlationId: string }) {
  return NextResponse.json(body, {
    status: init.status ?? 200,
    headers: { "x-correlation-id": init.correlationId, "cache-control": "no-store" },
  });
}

/**
 * Rejects cross-site mutations. Session cookies are SameSite=Lax; this adds an
 * explicit Origin / Sec-Fetch-Site check for every non-GET request (CSRF).
 */
function isSameOrigin(request: NextRequest): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite === "same-origin";
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

/**
 * Wraps a route handler: correlation id, authentication, CSRF protection,
 * and mapping errors to stable codes. Unexpected errors are logged with the
 * correlation id and returned without internals.
 */
export function apiRoute<Params>(
  handler: (api: ApiContext, params: Params) => Promise<Response>,
): (request: NextRequest, route: { params: Promise<Params> }) => Promise<Response> {
  return async (request, route) => {
    const incoming = request.headers.get("x-correlation-id");
    const correlationId = incoming && CORRELATION_PATTERN.test(incoming) ? incoming : randomUUID();
    try {
      if (!SAFE_METHODS.has(request.method) && !isSameOrigin(request)) {
        throw new AppError("csrf_rejected", "Cross-site request rejected.");
      }
      const user = await getCurrentUser();
      if (!user) throw new AppError("unauthenticated", "Sign in to continue.");
      return await handler({ request, correlationId, user }, await route.params);
    } catch (error) {
      if (error instanceof AppError) {
        return json(errorBody(error.code, error.message, correlationId, error.details), {
          status: error.status,
          correlationId,
        });
      }
      if (error instanceof ZodError) {
        const issues = error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
        return json(errorBody("validation_failed", "The request is not valid.", correlationId, issues), {
          status: 400,
          correlationId,
        });
      }
      console.error(JSON.stringify({ level: "error", correlationId, message: "Unhandled API error", error: String(error) }));
      return json(errorBody("internal_error", "Something went wrong.", correlationId), { status: 500, correlationId });
    }
  };
}

/**
 * Loads the caller's access to an organization named in the URL. Unknown
 * organizations and organizations without an active membership both answer
 * 404, so ids cannot be probed.
 */
export async function organizationAccess(user: CurrentUser, organizationId: string): Promise<AccessContext> {
  if (!UUID_PATTERN.test(organizationId)) throw new AppError("not_found", "Not found.");
  const context = await withScope({ userId: user.id, organizationId }, (tx) =>
    loadAccessContext(tx, user.id, organizationId),
  );
  if (!context) throw new AppError("not_found", "Not found.");
  return context;
}

export async function readJson(request: NextRequest): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new AppError("validation_failed", "Send application/json.");
  }
  try {
    return await request.json();
  } catch {
    throw new AppError("validation_failed", "Body is not valid JSON.");
  }
}
