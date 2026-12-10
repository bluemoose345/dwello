import Link from "next/link";
import { notFound } from "next/navigation";
import { Boxes, CalendarClock, Layers } from "lucide-react";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { TabLinks } from "@/components/ui/TabLinks";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { formatMoney } from "@/modules/finance/money";
import {
  ASSET_CATEGORY_LABELS,
  ASSET_CONDITION_LABELS,
  ASSET_CONDITION_TONES,
  ASSET_STATUS_LABELS,
  ASSET_STATUS_TONES,
  ASSET_VIEW_LABELS,
  WARRANTY_STATE_LABELS,
  WARRANTY_STATE_TONES,
} from "@/modules/assets/labels";
import {
  assetProperties,
  canAddAssets,
  canViewAssets,
  listAssets,
  replacementForecast,
  type AssetFilter,
  type AssetListItem,
  type AssetPortal,
  type ForecastRow,
} from "@/modules/assets/service";
import { canManageModels, canViewModels, listModels, type ModelListItem } from "@/modules/assets/models";

export function assetPlace(item: { propertyName: string; unitNumber: string | null; location: string | null }): string {
  return [item.propertyName, item.unitNumber ? `Unit ${item.unitNumber}` : null, item.location].filter(Boolean).join(" · ");
}

/** The asset register (manager and landlord portals), with replacement forecast and (staff) shared model tabs. */
export async function AssetsScreen({ slug, portal, tab, filter }: { slug: string; portal: AssetPortal; tab?: string; filter: AssetFilter }) {
  const { context } = await requirePortal(slug, portal);
  if (!canViewAssets(context, portal)) notFound();
  const showModels = portal === "manager" && canViewModels(context);
  const modelsTab = showModels && tab === "models";
  const forecastTab = !modelsTab && tab === "forecast";
  const registerTab = !modelsTab && !forecastTab;
  const data = await inWorkspace(context, async (tx) => ({
    properties: modelsTab ? [] : await assetProperties(tx, context, portal),
    items: registerTab ? await listAssets(tx, context, portal, filter) : [],
    forecast: forecastTab ? await replacementForecast(tx, context, portal, { propertyId: filter.propertyId }) : [],
    models: modelsTab ? await listModels(tx, context) : [],
  }));
  const base = `${portalBase(slug, portal)}/assets`;
  const currency = context.organization.currency;
  const thisYear = Number(new Intl.DateTimeFormat("en-CA", { year: "numeric", timeZone: context.organization.timezone }).format(new Date()));
  const filtered = Boolean(filter.q || filter.category || filter.propertyId || (filter.view && filter.view !== "current"));
  const propertyQuery = filter.propertyId ? `?property=${encodeURIComponent(filter.propertyId)}` : "";

  return (
    <>
      <PageHeader
        title="Assets"
        breadcrumbs={[{ label: "Dashboard", href: portalBase(slug, portal) }, { label: "Assets" }]}
        actions={
          modelsTab ? (
            canManageModels(context) ? (
              <ButtonLink href={`${base}/models/new`}>Add Model</ButtonLink>
            ) : undefined
          ) : portal === "manager" && registerTab ? (
            <span className="dw-inline">
              {data.items.length > 0 ? (
                <ButtonLink href={`${base}/labels${propertyQuery}`} variant="secondary">
                  Print Labels
                </ButtonLink>
              ) : null}
              {canAddAssets(context) ? <ButtonLink href={`${base}/new`}>Add Asset</ButtonLink> : null}
            </span>
          ) : portal === "manager" && canAddAssets(context) ? (
            <ButtonLink href={`${base}/new`}>Add Asset</ButtonLink>
          ) : undefined
        }
      />
      <TabLinks
        label="Asset Views"
        tabs={[
          { href: `${base}${propertyQuery}`, label: "Register", active: registerTab },
          {
            href: `${base}?tab=forecast${filter.propertyId ? `&property=${encodeURIComponent(filter.propertyId)}` : ""}`,
            label: "Forecast",
            active: forecastTab,
          },
          ...(showModels ? [{ href: `${base}?tab=models`, label: "Models", active: modelsTab }] : []),
        ]}
      />
      {modelsTab || (forecastTab && data.properties.length < 2) ? null : (
        <Card>
          <form method="get" action={base} className="dw-form-row" role="search">
            {forecastTab ? (
              <input type="hidden" name="tab" value="forecast" />
            ) : (
              <Field id="asset-search" name="q" label="Search" type="search" defaultValue={filter.q} maxLength={100} />
            )}
            {data.properties.length > 1 ? (
              <SelectField id="asset-property" name="property" label="Property" defaultValue={filter.propertyId ?? ""}>
                <option value="">All Properties</option>
                {data.properties.map((property) => (
                  <option key={property.id} value={property.id}>
                    {property.name}
                  </option>
                ))}
              </SelectField>
            ) : null}
            {forecastTab ? null : (
              <>
                <SelectField id="asset-category" name="category" label="Category" defaultValue={filter.category ?? ""}>
                  <option value="">All Categories</option>
                  {Object.entries(ASSET_CATEGORY_LABELS).map(([value, text]) => (
                    <option key={value} value={value}>
                      {text}
                    </option>
                  ))}
                </SelectField>
                <SelectField id="asset-view" name="view" label="Status" defaultValue={filter.view ?? "current"}>
                  {Object.entries(ASSET_VIEW_LABELS).map(([value, text]) => (
                    <option key={value} value={value}>
                      {text}
                    </option>
                  ))}
                </SelectField>
              </>
            )}
            <button type="submit" className="dw-button dw-button--secondary">
              {forecastTab ? "Show" : "Search"}
            </button>
          </form>
        </Card>
      )}
      {modelsTab ? (
        <Card title={`Models (${data.models.length})`} icon={<Layers size={16} aria-hidden="true" />} padded={data.models.length === 0}>
          {data.models.length === 0 ? (
            <EmptyState title="No Models" />
          ) : (
            <DataTable<ModelListItem>
              caption="Models"
              rows={data.models}
              rowKey={(model) => model.id}
              columns={[
                {
                  key: "model",
                  header: "Model",
                  render: (model) => (
                    <div>
                      <Link className="dw-table__primary" href={`${base}/models/${model.id}`}>
                        {`${model.manufacturer} ${model.model}`}
                      </Link>
                      <span className="dw-table__secondary">{ASSET_CATEGORY_LABELS[model.category]}</span>
                    </div>
                  ),
                },
                { key: "life", header: "Life", align: "right", render: (model) => (model.expectedLifeYears === null ? "–" : `${model.expectedLifeYears} Years`) },
                {
                  key: "cost",
                  header: "Replacement Cost",
                  align: "right",
                  render: (model) => (model.replacementCost === null ? "–" : <span className="dw-nowrap">{formatMoney(model.replacementCost, currency)}</span>),
                },
                { key: "assets", header: "Assets", align: "right", render: (model) => model.assetCount },
              ]}
            />
          )}
        </Card>
      ) : forecastTab ? (
        <Card title="Replacement Forecast" icon={<CalendarClock size={16} aria-hidden="true" />} padded={data.forecast.length === 0}>
          {data.forecast.length === 0 ? (
            <EmptyState title="No Forecast" />
          ) : (
            <DataTable<ForecastRow>
              caption="Replacement Forecast"
              rows={data.forecast}
              rowKey={(row) => String(row.year)}
              columns={[
                {
                  key: "year",
                  header: "Year",
                  render: (row) => (
                    <span className="dw-inline">
                      {row.year}
                      {row.year < thisYear ? <Badge tone="danger">Past Due</Badge> : row.year === thisYear ? <Badge tone="warning">This Year</Badge> : null}
                    </span>
                  ),
                },
                { key: "count", header: "Assets", align: "right", render: (row) => row.count },
                {
                  key: "estimate",
                  header: "Estimate",
                  align: "right",
                  render: (row) => (
                    <div>
                      <span className="dw-nowrap">{formatMoney(row.estimate, currency)}</span>
                      {row.unestimated > 0 ? <span className="dw-table__secondary">{`${row.unestimated} Not Priced`}</span> : null}
                    </div>
                  ),
                },
                {
                  key: "range",
                  header: "Range",
                  align: "right",
                  render: (row) => (row.estimate > 0 ? <span className="dw-nowrap">{`${formatMoney(row.low, currency)} – ${formatMoney(row.high, currency)}`}</span> : "–"),
                },
              ]}
            />
          )}
        </Card>
      ) : (
        <Card title={`Assets (${data.items.length})`} icon={<Boxes size={16} aria-hidden="true" />} padded={data.items.length === 0}>
          {data.items.length === 0 ? (
            <EmptyState title={filtered ? "No Matches" : "No Assets"} />
          ) : (
            <DataTable<AssetListItem>
              caption="Assets"
              rows={data.items}
              rowKey={(item) => item.id}
              columns={[
                {
                  key: "asset",
                  header: "Asset",
                  render: (item) => (
                    <div>
                      <Link className="dw-table__primary" href={`${base}/${item.id}`}>
                        {item.name}
                      </Link>
                      <span className="dw-table__secondary">{[item.reference, ASSET_CATEGORY_LABELS[item.category]].join(" · ")}</span>
                    </div>
                  ),
                },
                { key: "location", header: "Location", render: (item) => assetPlace(item) },
                {
                  key: "condition",
                  header: "Condition",
                  render: (item) =>
                    item.status === "in_service" ? (
                      <Badge tone={ASSET_CONDITION_TONES[item.condition]}>{ASSET_CONDITION_LABELS[item.condition]}</Badge>
                    ) : (
                      <Badge tone={ASSET_STATUS_TONES[item.status]}>{ASSET_STATUS_LABELS[item.status]}</Badge>
                    ),
                },
                {
                  key: "warranty",
                  header: "Warranty",
                  render: (item) =>
                    item.warranty.state === "none" ? (
                      "–"
                    ) : (
                      <div>
                        <Badge tone={WARRANTY_STATE_TONES[item.warranty.state]}>{WARRANTY_STATE_LABELS[item.warranty.state]}</Badge>
                        <span className="dw-table__secondary">{formatDay(item.warranty.endsOn)}</span>
                      </div>
                    ),
                },
                {
                  key: "replace",
                  header: "Replace By",
                  align: "right",
                  render: (item) =>
                    item.replacementYear === null ? (
                      "–"
                    ) : item.status !== "retired" && item.replacementYear <= thisYear ? (
                      <Badge tone="warning">{String(item.replacementYear)}</Badge>
                    ) : (
                      item.replacementYear
                    ),
                },
              ]}
            />
          )}
        </Card>
      )}
    </>
  );
}
