import { notFound } from "next/navigation";
import { Files } from "lucide-react";
import { DocumentUploadForm } from "@/components/documents/DocumentForms";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canFileOrganizationWide, documentLocations } from "@/modules/documents/service";

/** Upload a document and choose the property (or unit) it belongs to. */
export async function DocumentNewScreen({ slug, location }: { slug: string; location?: string }) {
  const { context } = await requirePortal(slug, "manager");
  const locations = await inWorkspace(context, (tx) => documentLocations(tx, context));
  const organizationWide = canFileOrganizationWide(context);
  if (locations.length === 0 && !organizationWide) notFound();
  const base = portalBase(slug, "manager");
  return (
    <>
      <PageHeader title="Upload Document" breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Documents", href: `${base}/documents` }, { label: "Upload" }]} />
      <Card title="Document" icon={<Files size={16} aria-hidden="true" />}>
        <DocumentUploadForm
          orgSlug={slug}
          locations={locations}
          organizationWide={organizationWide}
          defaultLocation={locations.some((option) => option.value === location) ? location : undefined}
          shareWithOwners
          shareWithTenants
        />
      </Card>
    </>
  );
}
