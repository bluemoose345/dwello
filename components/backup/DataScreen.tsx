import Link from "next/link";
import { notFound } from "next/navigation";
import { Database, Download, Upload } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canExportWorkspace } from "@/server/backup/export";
import { canImportTables, describeTables, tableRowCounts, type DataTableInfo } from "@/server/backup/tables";

/** Data (Administrators): every table of the workspace, each exported to Excel and, where allowed, imported back. */
export async function DataScreen({ slug }: { slug: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canExportWorkspace(context)) notFound();
  const { tables, counts } = await inWorkspace(context, async (tx) => {
    const tables = await describeTables(tx);
    return { tables, counts: await tableRowCounts(tx, context, tables) };
  });
  const base = portalBase(slug, "manager");
  const importing = canImportTables(context);
  const areas = [...new Set(tables.map((table) => table.area))];
  const rowsFormat = new Intl.NumberFormat("en-US");

  return (
    <>
      <PageHeader
        title="Data"
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Data" }]}
        actions={
          <a className="dw-button" href={`/o/${slug}/data`} download>
            <Download size={16} aria-hidden="true" />
            Export All
          </a>
        }
      />
      {areas.map((area) => (
        <Card key={area} title={area} icon={<Database size={16} aria-hidden="true" />} padded={false}>
          <DataTable<DataTableInfo>
            caption={area}
            aligned
            rows={tables.filter((table) => table.area === area)}
            rowKey={(table) => table.name}
            columns={[
              {
                key: "table",
                header: "Table",
                render: (table) =>
                  importing && table.importable ? (
                    <Link className="dw-table__primary" href={`${base}/data/${table.name}`}>
                      {table.label}
                    </Link>
                  ) : (
                    <span className="dw-table__primary">{table.label}</span>
                  ),
              },
              { key: "rows", header: "Rows", align: "right", render: (table) => rowsFormat.format(counts.get(table.name) ?? 0) },
              {
                key: "export",
                header: "Export",
                align: "right",
                render: (table) => (
                  <a className="dw-button dw-button--quiet dw-button--small" href={`/o/${slug}/data?table=${table.name}`} download aria-label={`Export ${table.label}`}>
                    <Download size={14} aria-hidden="true" />
                    Export
                  </a>
                ),
              },
              {
                key: "import",
                header: "Import",
                align: "right",
                render: (table) =>
                  importing && table.importable ? (
                    <Link className="dw-button dw-button--quiet dw-button--small" href={`${base}/data/${table.name}`} aria-label={`Import ${table.label}`}>
                      <Upload size={14} aria-hidden="true" />
                      Import
                    </Link>
                  ) : (
                    "–"
                  ),
              },
            ]}
          />
        </Card>
      ))}
    </>
  );
}
