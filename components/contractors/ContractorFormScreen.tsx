import { notFound } from "next/navigation";
import { HardHat } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { ContractorForm } from "@/components/contractors/ContractorForm";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { canManageContractors, getContractor } from "@/modules/contractors/service";

/** Add a contractor, or edit one when contractorId is given. */
export async function ContractorFormScreen({ slug, contractorId }: { slug: string; contractorId?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canManageContractors(context)) notFound();
  const contractor = contractorId ? await inWorkspace(context, (tx) => getContractor(tx, context, contractorId)) : null;
  if (contractorId && !contractor) notFound();

  const base = `${portalBase(slug, "manager")}/contractors`;
  const title = contractor ? "Edit Contractor" : "Add Contractor";
  return (
    <>
      <PageHeader
        title={title}
        breadcrumbs={[
          { label: "Dashboard", href: portalBase(slug, "manager") },
          { label: "Contractors", href: base },
          ...(contractor ? [{ label: contractor.reference, href: `${base}/${contractor.id}` }] : []),
          { label: title },
        ]}
      />
      <Card title="Contractor" icon={<HardHat size={16} aria-hidden="true" />}>
        <ContractorForm
          orgSlug={slug}
          contractorsPath={base}
          contractor={
            contractor
              ? {
                  id: contractor.id,
                  rowVersion: contractor.rowVersion,
                  values: {
                    name: contractor.name,
                    trades: contractor.trades,
                    status: contractor.status,
                    // The company's own details only, not the primary contact's.
                    phone: contractor.ownPhone ?? "",
                    email: contractor.ownEmail ?? "",
                    website: contractor.website ?? "",
                    addressLine1: contractor.addressLine1 ?? "",
                    city: contractor.city ?? "",
                    region: contractor.region ?? "",
                    postalCode: contractor.postalCode ?? "",
                    emergencyService: contractor.emergencyService,
                    notes: contractor.notes ?? "",
                  },
                }
              : undefined
          }
        />
      </Card>
    </>
  );
}
