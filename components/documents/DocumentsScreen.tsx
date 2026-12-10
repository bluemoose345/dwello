import { notFound } from "next/navigation";
import { Files } from "lucide-react";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAnywhere, holdsAsStaff } from "@/server/authz/policy";
import { canManageAnyDocuments, listDocuments, type DocumentViewer } from "@/modules/documents/service";
import type { Portal } from "@/server/authz/catalog";

type DocumentPortal = Exclude<Portal, "contractor">;
const VIEWERS: Record<DocumentPortal, DocumentViewer> = { manager: "staff", landlord: "owners", tenant: "tenants" };

/** Documents: all of them for staff, only those shared with them for landlords and tenants. */
export async function DocumentsScreen({ slug, portal, view }: { slug: string; portal: DocumentPortal; view?: string }) {
  const { context } = await requirePortal(slug, portal);
  const staff = portal === "manager";
  if (staff ? !holdsAsStaff(context, "document.view") : !holdsAnywhere(context, "document.view")) notFound();
  const archived = staff && view === "archived";
  const items = await inWorkspace(context, (tx) => listDocuments(tx, context, { viewer: VIEWERS[portal], archived }));
  const base = portalBase(slug, portal);
  const listPath = `${base}/documents`;
  return (
    <>
      <PageHeader
        title="Documents"
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Documents" }]}
        actions={staff && canManageAnyDocuments(context) ? <ButtonLink href={`${listPath}/new`}>Upload</ButtonLink> : undefined}
      />
      {staff ? (
        <TabLinks
          label="Document Views"
          tabs={[
            { href: listPath, label: "Current", active: !archived },
            { href: `${listPath}?view=archived`, label: "Archived", active: archived },
          ]}
        />
      ) : null}
      <Card title={`${archived ? "Archived Documents" : "Documents"} (${items.length})`} icon={<Files size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title={archived ? "No Archived Documents" : "No Documents"} />
        ) : (
          <DocumentTable orgSlug={slug} items={items} detailPath={staff ? listPath : undefined} showProperty={portal !== "tenant"} timezone={context.organization.timezone} />
        )}
      </Card>
    </>
  );
}
