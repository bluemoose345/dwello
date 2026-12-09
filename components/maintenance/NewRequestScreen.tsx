import { notFound } from "next/navigation";
import { Wrench } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { RequestForm } from "@/components/maintenance/RequestForm";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { requestTargets } from "@/modules/maintenance/requests";

/** Report a problem (tenant portal) or log a new request (manager portal). */
export async function NewRequestScreen({ slug, portal }: { slug: string; portal: Portal }) {
  const { context } = await requirePortal(slug, portal);
  const staff = portal === "manager";
  const targets = await inWorkspace(context, (tx) => requestTargets(tx, context, staff ? "staff" : "occupant"));
  if (targets.length === 0) notFound();
  const base = portalBase(slug, portal);
  const title = staff ? "New Request" : "Report Problem";

  return (
    <>
      <PageHeader
        title={title}
        breadcrumbs={[
          { label: staff ? "Dashboard" : "My Home", href: base },
          { label: "Requests", href: `${base}/requests` },
          { label: title },
        ]}
      />
      <Card title="Request" icon={<Wrench size={16} aria-hidden="true" />}>
        <RequestForm orgSlug={slug} portal={portal} targets={targets} staff={staff} />
      </Card>
    </>
  );
}
