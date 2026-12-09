import { apiRoute, json, organizationAccess } from "@/server/http/api";
import { inWorkspace } from "@/server/auth/workspace";
import { notFoundError } from "@/server/http/errors";
import { listUnits } from "@/modules/portfolio/service";
import { unitListQuery } from "@/modules/portfolio/validation";

type Params = { orgId: string };

/** GET /api/v1/organizations/{orgId}/units?propertyId= */
export const GET = apiRoute<Params>(async ({ request, user, correlationId }, { orgId }) => {
  const context = await organizationAccess(user, orgId);
  const { propertyId } = unitListQuery.parse(Object.fromEntries(request.nextUrl.searchParams));
  const items = await inWorkspace(context, (tx) => listUnits(tx, context, propertyId));
  // Properties the caller cannot see are indistinguishable from missing ones.
  if (items === null) throw notFoundError();
  return json({ data: items }, { correlationId });
});
