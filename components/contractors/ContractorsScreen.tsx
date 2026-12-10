import Link from "next/link";
import { notFound } from "next/navigation";
import { HardHat } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { holdsAsStaff } from "@/server/authz/policy";
import { CONTRACTOR_STATUS_LABELS, CONTRACTOR_STATUS_TONES, TRADE_LABELS } from "@/modules/contractors/labels";
import { canManageContractors, listContractors, type ContractorFilter, type ContractorListItem } from "@/modules/contractors/service";
import { formatPhone } from "@/server/format/phone";
import { canImportContacts } from "@/modules/contractors/contact-import";

export function tradeList(trades: readonly string[]): string {
  return trades.map((trade) => TRADE_LABELS[trade as keyof typeof TRADE_LABELS] ?? trade).join(", ");
}

/** The organization's contractor directory with search and filters. */
export async function ContractorsScreen({ slug, filter }: { slug: string; filter: ContractorFilter }) {
  const { context } = await requirePortal(slug, "manager");
  if (!holdsAsStaff(context, "contractor.view")) notFound();
  const items = await inWorkspace(context, (tx) => listContractors(tx, context, filter));
  const base = `${portalBase(slug, "manager")}/contractors`;
  const filtered = Boolean(filter.q || filter.trade || (filter.status && filter.status !== "active"));

  return (
    <>
      <PageHeader
        title="Contractors"
        breadcrumbs={[{ label: "Dashboard", href: portalBase(slug, "manager") }, { label: "Contractors" }]}
        actions={
          canManageContractors(context) ? (
            <span className="dw-inline">
              {canImportContacts(context) ? (
                <ButtonLink href={`${base}/import`} variant="secondary">
                  Import Contacts
                </ButtonLink>
              ) : null}
              <ButtonLink href={`${base}/new`}>Add Contractor</ButtonLink>
            </span>
          ) : undefined
        }
      />
      <Card>
        <form method="get" action={base} className="dw-form-row" role="search">
          <Field id="contractor-search" name="q" label="Search" type="search" defaultValue={filter.q} maxLength={100} />
          <SelectField id="contractor-trade" name="trade" label="Trade" defaultValue={filter.trade ?? ""}>
            <option value="">All Trades</option>
            {Object.entries(TRADE_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </SelectField>
          <SelectField id="contractor-status-filter" name="status" label="Status" defaultValue={filter.status ?? "active"}>
            {Object.entries(CONTRACTOR_STATUS_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
            <option value="all">All</option>
          </SelectField>
          <button type="submit" className="dw-button dw-button--secondary">
            Search
          </button>
        </form>
      </Card>
      <Card title={`Contractors (${items.length})`} icon={<HardHat size={16} aria-hidden="true" />} padded={items.length === 0}>
        {items.length === 0 ? (
          <EmptyState title={filtered ? "No Matches" : "No Contractors"} />
        ) : (
          <DataTable<ContractorListItem>
            caption="Contractors"
            rows={items}
            rowKey={(item) => item.id}
            columns={[
              {
                key: "company",
                header: "Company",
                render: (item) => (
                  <div>
                    <Link className="dw-table__primary" href={`${base}/${item.id}`}>
                      {item.name}
                    </Link>
                    <span className="dw-table__secondary">{item.reference}</span>
                  </div>
                ),
              },
              { key: "trades", header: "Trades", render: (item) => tradeList(item.trades) || "–" },
              {
                key: "contact",
                header: "Contact",
                render: (item) => (
                  <div>
                    <span className="dw-nowrap">{item.phone ? formatPhone(item.phone) : "–"}</span>
                    {item.email ? <span className="dw-table__secondary">{item.email}</span> : null}
                  </div>
                ),
              },
              {
                key: "compliance",
                header: "Compliance",
                render: (item) => (
                  <span className="dw-inline">
                    {item.expired > 0 ? <Badge tone="danger">{`${item.expired} Expired`}</Badge> : null}
                    {item.expiring > 0 ? <Badge tone="warning">{`${item.expiring} Expiring`}</Badge> : null}
                    {item.expired === 0 && item.expiring === 0 ? "–" : null}
                  </span>
                ),
              },
              {
                key: "status",
                header: "Status",
                render: (item) => (
                  <span className="dw-inline">
                    <Badge tone={CONTRACTOR_STATUS_TONES[item.status]}>{CONTRACTOR_STATUS_LABELS[item.status]}</Badge>
                    {item.emergencyService ? <Badge tone="info">Emergency</Badge> : null}
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}
