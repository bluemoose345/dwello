import { notFound } from "next/navigation";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canExportWorkspace } from "@/server/backup/export";
import { describeTables, writeTablesWorkbook } from "@/server/backup/tables";
import { localToday } from "@/modules/finance/quotes";
import { APP_NAME } from "@/server/config/brand";

/** The workbook is streamed (no 4.5 MB response cap) within the function's time limit. */
export const maxDuration = 300;

/**
 * Downloads data tables as an Excel workbook (Administrators only; 404 for
 * everyone else): ?table=schema.table for one table, otherwise every table,
 * one sheet each.
 */
export async function GET(request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { context } = await requirePortal(orgSlug, "manager");
  if (!canExportWorkspace(context)) notFound();
  const table = new URL(request.url).searchParams.get("table");
  if (table !== null && !(await inWorkspace(context, describeTables)).some((info) => info.name === table)) notFound();

  const name = table ? table.split(".")[1]!.replace(/_/g, "-") : "data";
  const fileName = `${APP_NAME.toLowerCase()}-${context.organization.slug}-${name}-${localToday(context.organization.timezone)}.xlsx`;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        await writeTablesWorkbook(context, table === null ? null : [table], (chunk) => controller.enqueue(chunk));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
