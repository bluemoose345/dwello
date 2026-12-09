import { apiRoute, json, organizationAccess, readJson } from "@/server/http/api";
import { holdsAnywhere } from "@/server/authz/policy";
import { inWorkspace } from "@/server/auth/workspace";
import { forbidden } from "@/server/http/errors";
import { createProperty, listProperties } from "@/modules/portfolio/service";
import { createPropertyInput, listQuery } from "@/modules/portfolio/validation";

type Params = { orgId: string };

/** GET /api/v1/organizations/{orgId}/properties?limit=&after= */
export const GET = apiRoute<Params>(async ({ request, user, correlationId }, { orgId }) => {
  const context = await organizationAccess(user, orgId);
  if (!holdsAnywhere(context, "property.view")) throw forbidden();
  const query = listQuery.parse(Object.fromEntries(request.nextUrl.searchParams));
  const page = await inWorkspace(context, (tx) => listProperties(tx, context, query));
  return json({ data: page.items, page: { nextCursor: page.nextCursor } }, { correlationId });
});

/** POST /api/v1/organizations/{orgId}/properties */
export const POST = apiRoute<Params>(async ({ request, user, correlationId }, { orgId }) => {
  const context = await organizationAccess(user, orgId);
  const input = createPropertyInput.parse(await readJson(request));
  const property = await inWorkspace(context, (tx) => createProperty(tx, context, input, { correlationId }));
  return json({ data: property }, { status: 201, correlationId });
});
