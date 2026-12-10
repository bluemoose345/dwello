import Link from "next/link";
import { notFound } from "next/navigation";
import { Banknote, ExternalLink, FileSpreadsheet, Scale } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { RentImport } from "@/components/rent/RentImport";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { formatMoney } from "@/modules/finance/money";
import { canImportRent, canViewRent, rentOverview, type RentBalance, type RentEntryView } from "@/modules/rent/service";

/** Where landlords export payments on Apartments.com. */
const APARTMENTS_EXPORT_URL = "https://payments.apartments.com/data-export-landlords";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_TONE: Record<string, BadgeTone> = { completed: "success", posted: "neutral", failed: "danger", pending: "warning" };

function titleCase(text: string): string {
  return text.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function day(value: string | null): string {
  if (!value) return "–";
  const [year, month, date] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(Date.UTC(year!, month! - 1, date!)));
}

/** Rent from Apartments.com: balance per unit, the ledger, and the CSV import. */
export async function RentScreen({ slug, unitId }: { slug: string; unitId: string | null }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canViewRent(context)) notFound();
  const unit = unitId && UUID.test(unitId) ? unitId : null;
  const { balances, entries } = await inWorkspace(context, (tx) => rentOverview(tx, context, unit));
  const mayImport = canImportRent(context);
  const currency = context.organization.currency;
  const base = portalBase(slug, "manager");
  const money = (cents: number) => (cents ? formatMoney(cents, currency) : "");
  const selected = unit ? balances.find((balance) => balance.unitId === unit) : null;

  return (
    <>
      <PageHeader
        title="Rent"
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Rent" }]}
        actions={
          <a className="dw-button dw-button--secondary dw-button--small" href={APARTMENTS_EXPORT_URL} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={15} aria-hidden="true" />
            Apartments.com Export
          </a>
        }
      />
      <div className="dw-stack">
        {mayImport ? (
          <Card title="Import" icon={<FileSpreadsheet size={16} aria-hidden="true" />}>
            <RentImport orgSlug={slug} currency={currency} />
          </Card>
        ) : null}

        {balances.length > 0 ? (
          <Card title="Balances" icon={<Scale size={16} aria-hidden="true" />} padded={false}>
            <DataTable<RentBalance>
              caption="Balances"
              rows={balances}
              rowKey={(row) => `${row.propertyId}-${row.unitId ?? "property"}`}
              columns={[
                {
                  key: "unit",
                  header: "Unit",
                  render: (row) => (
                    <>
                      {row.unitId ? (
                        <Link className="dw-table__primary" href={`${base}/rent?unit=${row.unitId}`}>
                          {row.place}
                        </Link>
                      ) : (
                        <span className="dw-table__primary">{row.place}</span>
                      )}
                      {row.tenant ? <span className="dw-table__secondary">{row.tenant}</span> : null}
                    </>
                  ),
                },
                { key: "charges", header: "Charges", align: "right", render: (row) => formatMoney(row.charges, currency) },
                { key: "payments", header: "Payments", align: "right", render: (row) => formatMoney(row.payments, currency) },
                {
                  key: "balance",
                  header: "Balance",
                  align: "right",
                  render: (row) => (row.balance > 0 ? <Badge tone="warning">{formatMoney(row.balance, currency)}</Badge> : formatMoney(row.balance, currency)),
                },
                { key: "last", header: "Last Payment", render: (row) => <span className="dw-nowrap">{day(row.lastPaymentOn)}</span> },
              ]}
            />
          </Card>
        ) : null}

        {entries.length > 0 ? (
          <Card
            title={selected ? `${selected.place} (${entries.length})` : `Ledger (${entries.length})`}
            icon={<Banknote size={16} aria-hidden="true" />}
            actions={
              selected ? (
                <Link className="dw-button dw-button--secondary dw-button--small" href={`${base}/rent`}>
                  All Units
                </Link>
              ) : undefined
            }
            padded={false}
          >
            <DataTable<RentEntryView>
              caption="Ledger"
              rows={entries}
              rowKey={(row) => row.id}
              columns={[
                { key: "date", header: "Date", render: (row) => <span className="dw-nowrap">{day(row.initiatedOn)}</span> },
                {
                  key: "entry",
                  header: "Entry",
                  render: (row) => (
                    <>
                      <span className="dw-table__primary">{row.entryType}</span>
                      <span className="dw-table__secondary">{[selected ? null : row.place, row.memo].filter(Boolean).join(" · ")}</span>
                    </>
                  ),
                },
                { key: "charge", header: "Charge", align: "right", render: (row) => money(row.charge) },
                { key: "payment", header: "Payment", align: "right", render: (row) => money(row.payment) },
                { key: "status", header: "Status", render: (row) => <Badge tone={STATUS_TONE[row.status] ?? "neutral"}>{titleCase(row.status)}</Badge> },
              ]}
            />
          </Card>
        ) : null}
      </div>
    </>
  );
}
