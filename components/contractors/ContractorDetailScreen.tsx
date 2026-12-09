import { notFound } from "next/navigation";
import { Building, ShieldCheck, Users } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { tradeList } from "@/components/contractors/ContractorsScreen";
import { AddComplianceForm, AddContactForm, ComplianceRowActions, RemoveContactButton } from "@/components/contractors/ContractorActions";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAsStaff } from "@/server/authz/policy";
import {
  COMPLIANCE_STATE_LABELS,
  COMPLIANCE_STATE_TONES,
  COMPLIANCE_TYPE_LABELS,
  CONTACT_ROLE_LABELS,
  CONTRACTOR_STATUS_LABELS,
  CONTRACTOR_STATUS_TONES,
} from "@/modules/contractors/labels";
import { getContractor, type ComplianceView, type ContactView } from "@/modules/contractors/service";

export async function ContractorDetailScreen({ slug, contractorId }: { slug: string; contractorId: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!holdsAsStaff(context, "contractor.view")) notFound();
  const contractor = await inWorkspace(context, (tx) => getContractor(tx, context, contractorId));
  if (!contractor) notFound();

  const base = `${portalBase(slug, "manager")}/contractors`;
  const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
  const formatDate = (iso: string | null) => (iso ? dateFormat.format(new Date(`${iso}T00:00:00Z`)) : "–");
  const address = [contractor.addressLine1, contractor.city, [contractor.region, contractor.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");

  return (
    <>
      <PageHeader
        title={contractor.name}
        breadcrumbs={[
          { label: "Dashboard", href: portalBase(slug, "manager") },
          { label: "Contractors", href: base },
          { label: contractor.reference },
        ]}
        actions={
          <span className="dw-inline">
            <Badge tone={CONTRACTOR_STATUS_TONES[contractor.status]}>{CONTRACTOR_STATUS_LABELS[contractor.status]}</Badge>
            {contractor.canManage ? (
              <ButtonLink href={`${base}/${contractor.id}/edit`} variant="secondary">
                Edit
              </ButtonLink>
            ) : null}
          </span>
        }
      />
      <Card title="Details" icon={<Building size={16} aria-hidden="true" />}>
        <div className="dw-stack">
          <dl className="dw-details">
            <div>
              <dt>Reference</dt>
              <dd>{contractor.reference}</dd>
            </div>
            <div>
              <dt>Trades</dt>
              <dd>{tradeList(contractor.trades) || "–"}</dd>
            </div>
            <div>
              <dt>Phone</dt>
              <dd>{contractor.phone ?? "–"}</dd>
            </div>
            <div>
              <dt>Email Address</dt>
              <dd>{contractor.email ?? "–"}</dd>
            </div>
            {contractor.website ? (
              <div>
                <dt>Website</dt>
                <dd>{contractor.website}</dd>
              </div>
            ) : null}
            {address ? (
              <div>
                <dt>Address</dt>
                <dd>{address}</dd>
              </div>
            ) : null}
            <div>
              <dt>Emergency Service</dt>
              <dd>{contractor.emergencyService ? "Yes" : "No"}</dd>
            </div>
          </dl>
          {contractor.notes ? (
            <div className="dw-field">
              <span className="dw-field__label">Notes</span>
              <div className="dw-text-block">{contractor.notes}</div>
            </div>
          ) : null}
        </div>
      </Card>

      <div className="dw-grid dw-grid--2">
        <Card title={`Contacts (${contractor.contacts.length})`} icon={<Users size={16} aria-hidden="true" />}>
          <div className="dw-stack">
            {contractor.contacts.length > 0 ? (
              <DataTable<ContactView>
                caption="Contacts"
                rows={contractor.contacts}
                rowKey={(contact) => contact.id}
                columns={[
                  {
                    key: "name",
                    header: "Name",
                    render: (contact) => (
                      <div>
                        <span className="dw-table__primary">{contact.name}</span>
                        <span className="dw-table__secondary">{[contact.phone, contact.email].filter(Boolean).join(" · ")}</span>
                      </div>
                    ),
                  },
                  {
                    key: "role",
                    header: "Role",
                    render: (contact) => (
                      <span className="dw-inline">
                        {CONTACT_ROLE_LABELS[contact.role]}
                        {contact.isPrimary ? <Badge tone="info">Primary</Badge> : null}
                      </span>
                    ),
                  },
                  ...(contractor.canManage
                    ? [{ key: "actions", header: "Actions", align: "right" as const, render: (contact: ContactView) => <RemoveContactButton orgSlug={slug} contactId={contact.id} name={contact.name} /> }]
                    : []),
                ]}
              />
            ) : null}
            {contractor.canManage ? <AddContactForm orgSlug={slug} contractorId={contractor.id} /> : null}
          </div>
        </Card>

        <Card title={`Compliance (${contractor.compliance.length})`} icon={<ShieldCheck size={16} aria-hidden="true" />}>
          <div className="dw-stack">
            {contractor.compliance.length > 0 ? (
              <DataTable<ComplianceView>
                caption="Compliance"
                rows={contractor.compliance}
                rowKey={(item) => item.id}
                columns={[
                  {
                    key: "type",
                    header: "Type",
                    render: (item) => (
                      <div>
                        <span className="dw-table__primary">{COMPLIANCE_TYPE_LABELS[item.itemType]}</span>
                        <span className="dw-table__secondary">{[item.identifier, item.issuer].filter(Boolean).join(" · ")}</span>
                      </div>
                    ),
                  },
                  { key: "expires", header: "Expires", render: (item) => <span className="dw-nowrap">{formatDate(item.expiresOn)}</span> },
                  { key: "state", header: "Status", render: (item) => <Badge tone={COMPLIANCE_STATE_TONES[item.state]}>{COMPLIANCE_STATE_LABELS[item.state]}</Badge> },
                  ...(contractor.canManage
                    ? [
                        {
                          key: "actions",
                          header: "Actions",
                          align: "right" as const,
                          render: (item: ComplianceView) => (
                            <ComplianceRowActions orgSlug={slug} itemId={item.id} verified={item.verifiedAt !== null} name={COMPLIANCE_TYPE_LABELS[item.itemType]} />
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            ) : null}
            {contractor.canManage ? <AddComplianceForm orgSlug={slug} contractorId={contractor.id} /> : null}
          </div>
        </Card>
      </div>
    </>
  );
}
