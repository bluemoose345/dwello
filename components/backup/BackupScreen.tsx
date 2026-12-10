import { notFound } from "next/navigation";
import { Download, History } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canExportWorkspace, recentBackups } from "@/server/backup/export";

/** Backup (Administrators): download every record and file of the workspace as one zip, and see recent downloads. */
export async function BackupScreen({ slug }: { slug: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canExportWorkspace(context)) notFound();
  const backups = await inWorkspace(context, (tx) => recentBackups(tx, context));
  const format = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });

  return (
    <>
      <PageHeader
        title="Backup"
        breadcrumbs={[{ label: "Dashboard", href: portalBase(slug, "manager") }, { label: "Backup" }]}
        actions={
          <a className="dw-button" href={`/o/${slug}/backup`} download>
            <Download size={16} aria-hidden="true" />
            Download Backup
          </a>
        }
      />
      <Card title="Recent Backups" icon={<History size={16} aria-hidden="true" />} padded={backups.length === 0}>
        {backups.length === 0 ? (
          <EmptyState title="No Backups" />
        ) : (
          <DataTable
            caption="Recent Backups"
            rows={backups.map((backup, index) => ({ ...backup, key: String(index) }))}
            rowKey={(backup) => backup.key}
            columns={[
              { key: "at", header: "Date", render: (backup) => <span className="dw-nowrap">{format.format(backup.at)}</span> },
              { key: "by", header: "By", render: (backup) => backup.by ?? "–" },
            ]}
          />
        )}
      </Card>
    </>
  );
}
