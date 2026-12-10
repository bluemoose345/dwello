import { notFound } from "next/navigation";
import { Mail } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { WorkOrderEmailForm } from "@/components/maintenance/WorkOrderEmailForm";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAsStaff } from "@/server/authz/policy";
import { canSendEmail } from "@/modules/email/outgoing";
import { workOrderEmailDraft } from "@/modules/maintenance/work-order-email";

/** Writes to the work order's contractor; sent from the person's own Gmail. */
export async function WorkOrderEmailScreen({ slug, workOrderId }: { slug: string; workOrderId: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!holdsAsStaff(context, "work_order.view")) notFound();
  const draft = await inWorkspace(context, (tx) => workOrderEmailDraft(tx, context, workOrderId));
  if (!draft || !(await canSendEmail(context.userId))) notFound();
  const base = portalBase(slug, "manager");
  const workOrderPath = `${base}/work-orders/${draft.workOrderId}`;

  return (
    <>
      <PageHeader
        title="Email Contractor"
        breadcrumbs={[
          { label: "Dashboard", href: base },
          { label: "Work Orders", href: `${base}/work-orders` },
          { label: draft.reference, href: workOrderPath },
          { label: "Email" },
        ]}
      />
      <Card title={draft.toName} icon={<Mail size={16} aria-hidden="true" />}>
        <WorkOrderEmailForm orgSlug={slug} workOrderId={draft.workOrderId} to={draft.to} subject={draft.subject} text={draft.text} cancelHref={workOrderPath} />
      </Card>
    </>
  );
}
