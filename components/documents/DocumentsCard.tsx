import { Files } from "lucide-react";
import { DocumentUploadForm } from "@/components/documents/DocumentForms";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import type { DocumentListItem, DocumentTargetKind } from "@/modules/documents/service";

/** Documents filed against one record (work order, quote, invoice or contractor), with an upload for staff who may add them. */
export function DocumentsCard({
  orgSlug,
  items,
  target,
  canUpload,
  defaultCategory,
  shareWithOwners = true,
  shareWithTenants = false,
  timezone,
}: {
  orgSlug: string;
  items: DocumentListItem[];
  target: { kind: DocumentTargetKind; id: string };
  canUpload: boolean;
  defaultCategory?: string;
  shareWithOwners?: boolean;
  shareWithTenants?: boolean;
  timezone: string;
}) {
  if (items.length === 0 && !canUpload) return null;
  return (
    <Card title={`Documents (${items.length})`} icon={<Files size={16} aria-hidden="true" />}>
      <div className="dw-stack">
        {items.length > 0 ? (
          <DocumentTable orgSlug={orgSlug} items={items} detailPath={`${portalBase(orgSlug, "manager")}/documents`} showProperty={false} timezone={timezone} />
        ) : null}
        {canUpload ? (
          <DocumentUploadForm orgSlug={orgSlug} idPrefix={`${target.kind}-document`} target={target} defaultCategory={defaultCategory} shareWithOwners={shareWithOwners} shareWithTenants={shareWithTenants} compact />
        ) : null}
      </div>
    </Card>
  );
}
