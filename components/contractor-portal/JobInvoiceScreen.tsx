import { notFound } from "next/navigation";
import { Receipt } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { InvoiceForm } from "@/components/finance/InvoiceActions";
import { Card } from "@/components/ui/Card";
import { submitInvoiceAction } from "@/app/o/[orgSlug]/contractor/actions";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canInvoiceJob } from "@/modules/finance/contractor-work";
import { localToday } from "@/modules/finance/quotes";
import { getJob } from "@/modules/maintenance/jobs";

/** The contractor's invoice for one of its jobs. */
export async function JobInvoiceScreen({ slug, workOrderId }: { slug: string; workOrderId: string }) {
  const { context } = await requirePortal(slug, "contractor");
  const job = await inWorkspace(context, (tx) => getJob(tx, context, workOrderId));
  if (!job || !canInvoiceJob(context, job)) notFound();
  const base = portalBase(slug, "contractor");
  return (
    <>
      <PageHeader
        title="Send Invoice"
        breadcrumbs={[
          { label: "Jobs", href: base },
          { label: job.reference, href: `${base}/jobs/${job.id}` },
          { label: "Send Invoice" },
        ]}
      />
      <Card title={job.title} icon={<Receipt size={16} aria-hidden="true" />}>
        <InvoiceForm
          orgSlug={slug}
          workOrderId={job.id}
          today={localToday(context.organization.timezone)}
          currency={context.organization.currency}
          contractor
          submit={submitInvoiceAction}
        />
      </Card>
    </>
  );
}
