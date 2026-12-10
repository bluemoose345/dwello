import { notFound } from "next/navigation";
import { requirePortal } from "@/server/auth/workspace";
import { canExportWorkspace, writeWorkspaceBackup } from "@/server/backup/export";
import { localToday } from "@/modules/finance/quotes";
import { APP_NAME } from "@/server/config/brand";

/** Backups can be large; the zip is streamed (no 4.5 MB response cap) within the function's time limit. */
export const maxDuration = 300;

/** Downloads the workspace backup (Administrators only); 404 for everyone else. */
export async function GET(_request: Request, { params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  const { context } = await requirePortal(orgSlug, "manager");
  if (!canExportWorkspace(context)) notFound();
  const fileName = `${APP_NAME.toLowerCase()}-${context.organization.slug}-${localToday(context.organization.timezone)}.zip`;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        await writeWorkspaceBackup(context, (chunk) => controller.enqueue(chunk));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
