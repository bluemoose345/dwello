import Link from "next/link";
import { notFound } from "next/navigation";
import { ClipboardCheck, ListChecks } from "lucide-react";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { SelectField } from "@/components/ui/SelectField";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { INSPECTION_STATUS_LABELS, INSPECTION_STATUS_TONES, INSPECTION_TYPE_LABELS, RESPONSE_LABELS, RESPONSE_TONES } from "@/modules/inspections/labels";
import {
  canAddInspections,
  canManageTemplates,
  canViewInspections,
  inspectionProperties,
  listInspections,
  listTemplates,
  localToday,
  type InspectionListItem,
  type InspectionPortal,
  type TemplateView,
} from "@/modules/inspections/service";

export function inspectionPlace(item: { propertyName: string; unitNumber: string | null }): string {
  return [item.propertyName, item.unitNumber ? `Unit ${item.unitNumber}` : null].filter(Boolean).join(" · ");
}

/** A moment as a day in the organization's time zone. */
export function dayIn(moment: Date | null, timezone: string): string {
  return moment ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: timezone }).format(moment) : "–";
}

type Tab = "upcoming" | "completed" | "templates";

/** Inspections: upcoming and completed (manager, landlord), the household's own (tenant), and templates. */
export async function InspectionsScreen({ slug, portal, tab, propertyId }: { slug: string; portal: InspectionPortal; tab?: string; propertyId?: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!canViewInspections(context, portal)) notFound();
  const templatesAllowed = portal === "manager" && canManageTemplates(context);
  const current: Tab = portal === "tenant" ? "completed" : tab === "completed" ? "completed" : tab === "templates" && templatesAllowed ? "templates" : "upcoming";
  const data = await inWorkspace(context, async (tx) => ({
    properties: current === "templates" ? [] : await inspectionProperties(tx, context, portal),
    items: current === "templates" ? [] : await listInspections(tx, context, portal, { view: current === "upcoming" ? "open" : "completed", propertyId }),
    templates: current === "templates" ? await listTemplates(tx, context, { includeArchived: true }) : [],
  }));
  const base = `${portalBase(slug, portal)}/inspections`;
  const timezone = context.organization.timezone;
  const today = localToday(timezone);
  const query = (extra: Record<string, string | undefined>) => {
    const params = new URLSearchParams(Object.entries({ property: propertyId, ...extra }).filter((entry): entry is [string, string] => Boolean(entry[1])));
    const text = params.toString();
    return text ? `${base}?${text}` : base;
  };
  const actions =
    portal !== "manager" ? undefined : current === "templates" ? (
      <ButtonLink href={`${base}/templates/new`}>Add Template</ButtonLink>
    ) : canAddInspections(context) ? (
      <ButtonLink href={`${base}/new`}>Schedule Inspection</ButtonLink>
    ) : undefined;

  const name = (item: InspectionListItem) => (
    <div>
      <Link className="dw-table__primary" href={`${base}/${item.id}`}>
        {item.name}
      </Link>
      <span className="dw-table__secondary">{portal === "tenant" ? item.reference : `${item.reference} · ${inspectionPlace(item)}`}</span>
    </div>
  );

  return (
    <>
      <PageHeader title="Inspections" breadcrumbs={[{ label: portal === "tenant" ? "My Home" : "Dashboard", href: portalBase(slug, portal) }, { label: "Inspections" }]} actions={actions} />
      {portal !== "tenant" ? (
        <TabLinks
          label="Inspection Views"
          tabs={[
            { href: query({}), label: "Upcoming", active: current === "upcoming" },
            { href: query({ tab: "completed" }), label: "Completed", active: current === "completed" },
            ...(templatesAllowed ? [{ href: `${base}?tab=templates`, label: "Templates", active: current === "templates" }] : []),
          ]}
        />
      ) : null}
      {current !== "templates" && data.properties.length > 1 ? (
        <Card>
          <form method="get" action={base} className="dw-form-row">
            {current === "completed" ? <input type="hidden" name="tab" value="completed" /> : null}
            <SelectField id="inspection-property" name="property" label="Property" defaultValue={propertyId ?? ""}>
              <option value="">All Properties</option>
              {data.properties.map((property) => (
                <option key={property.id} value={property.id}>
                  {property.name}
                </option>
              ))}
            </SelectField>
            <button type="submit" className="dw-button dw-button--secondary">
              Show
            </button>
          </form>
        </Card>
      ) : null}
      {current === "templates" ? (
        <Card title={`Templates (${data.templates.length})`} icon={<ListChecks size={16} aria-hidden="true" />} padded={data.templates.length === 0}>
          {data.templates.length === 0 ? (
            <EmptyState title="No Templates" />
          ) : (
            <DataTable<TemplateView>
              caption="Templates"
              rows={data.templates}
              rowKey={(item) => item.id}
              columns={[
                {
                  key: "name",
                  header: "Name",
                  render: (item) => (
                    <Link className="dw-table__primary" href={`${base}/templates/${item.id}`}>
                      {item.name}
                    </Link>
                  ),
                },
                { key: "type", header: "Type", render: (item) => INSPECTION_TYPE_LABELS[item.inspectionType] },
                { key: "items", header: "Items", render: (item) => item.items.length },
                { key: "version", header: "Version", render: (item) => item.version },
                { key: "status", header: "Status", render: (item) => <Badge tone={item.status === "active" ? "success" : "outline"}>{item.status === "active" ? "Active" : "Archived"}</Badge> },
              ]}
            />
          )}
        </Card>
      ) : (
        <Card
          title={`${current === "upcoming" ? "Upcoming" : "Completed"} (${data.items.length})`}
          icon={<ClipboardCheck size={16} aria-hidden="true" />}
          padded={data.items.length === 0}
        >
          {data.items.length === 0 ? (
            <EmptyState title="No Inspections" />
          ) : current === "upcoming" ? (
            <DataTable<InspectionListItem>
              caption="Upcoming"
              rows={data.items}
              rowKey={(item) => item.id}
              columns={[
                { key: "name", header: "Inspection", render: name },
                { key: "type", header: "Type", render: (item) => INSPECTION_TYPE_LABELS[item.inspectionType] },
                {
                  key: "date",
                  header: "Date",
                  render: (item) => (
                    <span className="dw-inline">
                      <span className="dw-nowrap">{formatDay(item.scheduledOn)}</span>
                      {item.scheduledOn < today ? <Badge tone="danger">Overdue</Badge> : null}
                    </span>
                  ),
                },
                { key: "status", header: "Status", render: (item) => <Badge tone={INSPECTION_STATUS_TONES[item.status]}>{INSPECTION_STATUS_LABELS[item.status]}</Badge> },
              ]}
            />
          ) : (
            <DataTable<InspectionListItem>
              caption="Completed"
              rows={data.items}
              rowKey={(item) => item.id}
              columns={[
                { key: "name", header: "Inspection", render: name },
                { key: "type", header: "Type", render: (item) => INSPECTION_TYPE_LABELS[item.inspectionType] },
                { key: "date", header: "Completed", render: (item) => <span className="dw-nowrap">{dayIn(item.completedAt, timezone)}</span> },
                { key: "issues", header: "Issues", render: (item) => (item.issues > 0 ? <Badge tone="danger">{item.issues}</Badge> : "0") },
                {
                  key: "response",
                  header: portal === "tenant" ? "Response" : "Tenant",
                  render: (item) => (item.tenantResponse ? <Badge tone={RESPONSE_TONES[item.tenantResponse]}>{RESPONSE_LABELS[item.tenantResponse]}</Badge> : "–"),
                },
              ]}
            />
          )}
        </Card>
      )}
    </>
  );
}
