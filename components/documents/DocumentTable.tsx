import Link from "next/link";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { Badge } from "@/components/ui/Badge";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { DOCUMENT_CATEGORY_LABELS, filePath, formatBytes } from "@/modules/documents/labels";
import type { DocumentListItem } from "@/modules/documents/service";

/**
 * Documents with category, place and date. Staff open the document's page
 * (detailPath) and see who it is shared with; owners and tenants open the file.
 */
export function DocumentTable({
  orgSlug,
  items,
  detailPath,
  showProperty = true,
  timezone,
}: {
  orgSlug: string;
  items: DocumentListItem[];
  /** Staff only: base path of the document pages. */
  detailPath?: string;
  showProperty?: boolean;
  timezone: string;
}) {
  const columns: Column<DocumentListItem>[] = [
    {
      key: "title",
      header: "Title",
      render: (item) => (
        <>
          {detailPath ? (
            <Link href={`${detailPath}/${item.id}`} className="dw-table__primary">
              {item.title}
            </Link>
          ) : (
            <a href={filePath(orgSlug, item.fileId)} className="dw-table__primary" target="_blank" rel="noopener">
              {item.title}
            </a>
          )}
          <span className="dw-table__secondary">
            {[item.contentType === "application/pdf" ? "PDF" : "Image", formatBytes(item.byteSize), item.currentVersion > 1 ? `Version ${item.currentVersion}` : null]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </>
      ),
    },
    { key: "category", header: "Category", render: (item) => DOCUMENT_CATEGORY_LABELS[item.category] },
  ];
  if (showProperty) {
    columns.push({
      key: "property",
      header: "Property",
      render: (item) => (item.propertyName ? [item.propertyName, item.unitNumber].filter(Boolean).join(" · ") : "–"),
    });
  }
  columns.push({ key: "updated", header: "Updated", render: (item) => formatDay(localDate(item.updatedAt, timezone)) });
  if (detailPath) {
    columns.push({
      key: "shared",
      header: "Shared",
      render: (item) =>
        item.sharedWithOwners || item.sharedWithTenants ? (
          <span className="dw-inline">
            {item.sharedWithOwners ? <Badge tone="info">Landlord</Badge> : null}
            {item.sharedWithTenants ? <Badge tone="info">Tenant</Badge> : null}
          </span>
        ) : (
          "–"
        ),
    });
  }
  return <DataTable caption="Documents" rows={items} rowKey={(item) => item.id} columns={columns} />;
}

function localDate(when: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(when);
}
