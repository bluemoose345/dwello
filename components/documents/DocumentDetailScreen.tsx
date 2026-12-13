import Link from "next/link";
import { notFound } from "next/navigation";
import { FileUp, Files, FolderInput, History, Link2, Share2 } from "lucide-react";
import { ArchiveDocumentButton, MoveDocumentForm, NewVersionForm, SharingButton } from "@/components/documents/DocumentForms";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { DOCUMENT_CATEGORY_LABELS, filePath } from "@/modules/documents/labels";
import { canFileOrganizationWide, documentLocations, getDocument, type DocumentLinkView, type DocumentVersionView } from "@/modules/documents/service";

const LINK_KIND_LABELS: Record<DocumentLinkView["kind"], string> = {
  work_order: "Work Order",
  quote: "Quote",
  invoice: "Invoice",
  contractor: "Contractor",
  asset: "Asset",
  inspection: "Inspection",
  model: "Model",
};

function linkHref(base: string, link: DocumentLinkView): string {
  if (link.kind === "work_order") return `${base}/work-orders/${link.id}`;
  if (link.kind === "quote") return `${base}/work-orders/${link.workOrderId}/quotes/${link.id}`;
  if (link.kind === "invoice") return `${base}/invoices/${link.id}`;
  if (link.kind === "asset") return `${base}/assets/${link.id}`;
  if (link.kind === "inspection") return `${base}/inspections/${link.id}`;
  if (link.kind === "model") return `${base}/assets/models/${link.id}`;
  return `${base}/contractors/${link.id}`;
}

/** One document (manager portal): versions, sharing, the records it supports, and archive. */
export async function DocumentDetailScreen({ slug, documentId }: { slug: string; documentId: string }) {
  const { context } = await requirePortal(slug, "manager");
  const data = await inWorkspace(context, async (tx) => {
    const document = await getDocument(tx, context, documentId);
    return document ? { document, locations: document.canMove ? await documentLocations(tx, context) : [] } : null;
  });
  if (!data) notFound();
  const { document, locations } = data;
  const base = portalBase(slug, "manager");
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });
  const place = document.propertyName ? [document.propertyName, document.unitNumber].filter(Boolean).join(" · ") : null;

  return (
    <>
      <PageHeader
        title={document.title}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Documents", href: `${base}/documents` }, { label: document.title }]}
        actions={
          <span className="dw-inline">
            {document.archived ? <Badge tone="outline">Archived</Badge> : null}
            <a href={filePath(slug, document.fileId)} className="dw-button dw-button--secondary" target="_blank" rel="noopener">
              Open
            </a>
            {document.canManage ? <ArchiveDocumentButton orgSlug={slug} documentId={document.id} rowVersion={document.rowVersion} archived={document.archived} /> : null}
          </span>
        }
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          <Card title={`Versions (${document.versions.length})`} icon={<History size={16} aria-hidden="true" />}>
            <DataTable<DocumentVersionView>
              caption="Versions"
              rows={document.versions}
              rowKey={(version) => String(version.number)}
              columns={[
                {
                  key: "version",
                  header: "Version",
                  render: (version) => (
                    <>
                      <a href={filePath(slug, version.fileId)} className="dw-table__primary" target="_blank" rel="noopener">
                        {`Version ${version.number}`}
                      </a>
                      {version.note ? <span className="dw-table__secondary">{version.note}</span> : null}
                    </>
                  ),
                },
                { key: "file", header: "File", render: (version) => version.fileName ?? "–" },
                { key: "by", header: "Uploaded", render: (version) => [version.uploadedByName, dateTime.format(version.createdAt)].filter(Boolean).join(" · ") },
                {
                  key: "download",
                  header: "",
                  align: "right",
                  render: (version) => (
                    <a href={filePath(slug, version.fileId, true)} className="dw-button dw-button--quiet dw-button--small">
                      Download
                    </a>
                  ),
                },
              ]}
            />
          </Card>
          {document.canManage && !document.archived ? (
            <Card title="New Version" icon={<FileUp size={16} aria-hidden="true" />}>
              <NewVersionForm key={document.rowVersion} orgSlug={slug} documentId={document.id} rowVersion={document.rowVersion} />
            </Card>
          ) : null}
        </div>
        <div className="dw-stack">
          <Card title="Details" icon={<Files size={16} aria-hidden="true" />}>
            <dl className="dw-details">
              <div>
                <dt>Category</dt>
                <dd>{DOCUMENT_CATEGORY_LABELS[document.category]}</dd>
              </div>
              <div>
                <dt>Property</dt>
                <dd>{place ?? "None"}</dd>
              </div>
              <div>
                <dt>Updated</dt>
                <dd>{dateTime.format(document.updatedAt)}</dd>
              </div>
            </dl>
          </Card>
          {document.propertyId ? (
            <Card title="Sharing" icon={<Share2 size={16} aria-hidden="true" />}>
              <ul className="dw-list">
                <li className="dw-between">
                  <span className="dw-inline">
                    Landlord {document.sharedWithOwners ? <Badge tone="info">Shared</Badge> : null}
                  </span>
                  {document.canManage ? <SharingButton orgSlug={slug} documentId={document.id} audience="owners" shared={document.sharedWithOwners} /> : null}
                </li>
                {document.unitId ? (
                  <li className="dw-between">
                    <span className="dw-inline">
                      {document.household ?? "Tenant"} {document.sharedWithTenants ? <Badge tone="info">Shared</Badge> : null}
                    </span>
                    {document.canManage && document.canShareWithTenants ? (
                      <SharingButton orgSlug={slug} documentId={document.id} audience="tenants" shared={document.sharedWithTenants} />
                    ) : null}
                  </li>
                ) : null}
              </ul>
            </Card>
          ) : null}
          {document.canMove ? (
            <Card title="Move" icon={<FolderInput size={16} aria-hidden="true" />}>
              <MoveDocumentForm
                key={document.rowVersion}
                orgSlug={slug}
                documentId={document.id}
                rowVersion={document.rowVersion}
                current={document.unitId ? `u:${document.unitId}` : document.propertyId ? `p:${document.propertyId}` : ""}
                locations={locations}
                organizationWide={canFileOrganizationWide(context)}
              />
            </Card>
          ) : null}
          {document.links.length > 0 ? (
            <Card title="Linked To" icon={<Link2 size={16} aria-hidden="true" />}>
              <ul className="dw-list">
                {document.links.map((link) => (
                  <li key={`${link.kind}:${link.id}`} className="dw-stack-sm">
                    <span className="dw-muted">{LINK_KIND_LABELS[link.kind]}</span>
                    <Link href={linkHref(base, link)}>{link.label}</Link>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
