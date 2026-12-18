import { notFound } from "next/navigation";
import { Download, FileSpreadsheet } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { TableImport } from "@/components/backup/TableImport";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canImportTables, describeTable } from "@/server/backup/tables";

/** One data table (Administrators): export it, or import an edited copy back. */
export async function DataTableScreen({ slug, table }: { slug: string; table: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canImportTables(context)) notFound();
  const info = await inWorkspace(context, (tx) => describeTable(tx, table));
  if (!info?.importable) notFound();
  const base = portalBase(slug, "manager");

  return (
    <>
      <PageHeader
        title={info.label}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Data", href: `${base}/data` }, { label: info.label }]}
        actions={
          <a className="dw-button dw-button--secondary" href={`/o/${slug}/data?table=${info.name}`} download>
            <Download size={16} aria-hidden="true" />
            Export
          </a>
        }
      />
      <Card title="Import" icon={<FileSpreadsheet size={16} aria-hidden="true" />}>
        <TableImport orgSlug={slug} table={info.name} />
      </Card>
    </>
  );
}
