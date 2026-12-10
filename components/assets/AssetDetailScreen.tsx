import Link from "next/link";
import { notFound } from "next/navigation";
import { Archive, Boxes, CalendarCheck, Camera, ClipboardList, FileCheck, Files, History, RefreshCw, ShieldCheck } from "lucide-react";
import { assetPlace } from "@/components/assets/AssetsScreen";
import { ClaimForm, ClaimStatusForm, ReplacementPlanForm, RetireAssetForm, WarrantyForm } from "@/components/assets/AssetForms";
import { RepairOrReplace } from "@/components/assets/RepairOrReplace";
import { PhotoGrid } from "@/components/maintenance/PhotoGrid";
import { WorkOrderStatusBadge } from "@/components/maintenance/RequestBadges";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { Disclosure } from "@/components/ui/Disclosure";
import { PhotoUploadForm } from "@/components/ui/PhotoUploadForm";
import { addAssetPhotosAction } from "@/app/o/[orgSlug]/asset-actions";
import { DocumentsCard } from "@/components/documents/DocumentsCard";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { listDocuments, staffOn } from "@/modules/documents/service";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { formatMoney, moneyInput } from "@/modules/finance/money";
import { localToday } from "@/modules/finance/quotes";
import {
  ASSET_CATEGORY_LABELS,
  ASSET_CONDITION_LABELS,
  ASSET_CONDITION_TONES,
  ASSET_EVENT_LABELS,
  ASSET_STATUS_LABELS,
  ASSET_STATUS_TONES,
  CLAIM_STATUS_LABELS,
  CLAIM_STATUS_TONES,
  CONFIDENCE_LABELS,
  CONFIDENCE_TONES,
  COVERAGE_LABELS,
  WARRANTY_STATE_LABELS,
  WARRANTY_STATE_TONES,
  eventValue,
} from "@/modules/assets/labels";
import { canViewAssets, getAsset, replacementOptions, type AssetPortal, type ClaimView, type WarrantyView } from "@/modules/assets/service";
import { modelForAsset } from "@/modules/assets/models";
import { frequencyLabel } from "@/modules/preventive/labels";
import { canManagePreventiveAt, canViewPreventive, listSchedules } from "@/modules/preventive/service";
import { DueBadge } from "@/components/preventive/PreventiveScreen";
import type { WorkOrderStatus } from "@/modules/maintenance/work-orders";

type ClaimRow = ClaimView & { provider: string };

/** One asset: details, warranties and claims, history; changes for staff who manage its property. */
export async function AssetDetailScreen({ slug, portal, assetId }: { slug: string; portal: AssetPortal; assetId: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!canViewAssets(context, portal)) notFound();
  const data = await inWorkspace(context, async (tx) => {
    const asset = await getAsset(tx, context, portal, assetId);
    if (!asset) return null;
    const model = portal === "manager" ? await modelForAsset(tx, context, asset) : null;
    return {
      asset,
      model,
      modelDocuments: model ? await listDocuments(tx, context, { viewer: "staff", target: { kind: "model", id: model.id } }) : [],
      replacements: asset.canManage && asset.status !== "retired" ? await replacementOptions(tx, context, asset.id) : [],
      schedules: canViewPreventive(context, portal) ? await listSchedules(tx, context, portal, { assetId: asset.id }) : [],
      documents: await listDocuments(tx, context, { viewer: portal === "manager" ? "staff" : "owners", target: { kind: "asset", id: asset.id } }),
    };
  });
  if (!data) notFound();
  const { asset, model, modelDocuments, replacements, schedules, documents } = data;
  const canSchedule = portal === "manager" && asset.status !== "retired" && canManagePreventiveAt(context, asset.propertyId);

  const base = portalBase(slug, portal);
  const assetsPath = `${base}/assets`;
  const currency = context.organization.currency;
  const timezone = context.organization.timezone;
  const today = localToday(timezone);
  const thisYear = Number(today.slice(0, 4));
  const money = (cents: number | null) => (cents === null ? "–" : formatMoney(cents, currency));
  const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const claims: ClaimRow[] = asset.warranties.flatMap((warranty) => warranty.claims.map((claim) => ({ ...claim, provider: warranty.provider })));
  const active = asset.status !== "retired";
  const estimate = asset.plan?.estimate ?? asset.replacementCost;
  const remaining = asset.replacementYear === null ? null : asset.replacementYear - thisYear;
  const assetLink = (item: { id: string; reference: string; name: string }) => <Link href={`${assetsPath}/${item.id}`}>{`${item.reference} · ${item.name}`}</Link>;

  return (
    <>
      <PageHeader
        title={asset.name}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Assets", href: assetsPath }, { label: asset.reference }]}
        actions={
          <span className="dw-inline">
            {active ? <Badge tone={ASSET_CONDITION_TONES[asset.condition]}>{ASSET_CONDITION_LABELS[asset.condition]}</Badge> : null}
            <Badge tone={ASSET_STATUS_TONES[asset.status]}>{ASSET_STATUS_LABELS[asset.status]}</Badge>
            {portal === "manager" && active ? (
              <ButtonLink href={`${assetsPath}/labels?asset=${asset.id}`} variant="secondary">
                Print Label
              </ButtonLink>
            ) : null}
            {asset.canManage && active ? (
              <ButtonLink href={`${assetsPath}/${asset.id}/edit`} variant="secondary">
                Edit
              </ButtonLink>
            ) : null}
          </span>
        }
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          <Card title="Details" icon={<Boxes size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <dl className="dw-details">
                <div>
                  <dt>Reference</dt>
                  <dd>{asset.reference}</dd>
                </div>
                <div>
                  <dt>Category</dt>
                  <dd>{ASSET_CATEGORY_LABELS[asset.category]}</dd>
                </div>
                <div>
                  <dt>Location</dt>
                  <dd>{assetPlace(asset)}</dd>
                </div>
                <div>
                  <dt>Manufacturer</dt>
                  <dd>{asset.manufacturer ?? "–"}</dd>
                </div>
                <div>
                  <dt>Model</dt>
                  <dd>{model ? <Link href={`${assetsPath}/models/${model.id}`}>{asset.model}</Link> : (asset.model ?? "–")}</dd>
                </div>
                <div>
                  <dt>Serial Number</dt>
                  <dd>{asset.serialNumber ?? "–"}</dd>
                </div>
                <div>
                  <dt>Installed</dt>
                  <dd>{formatDay(asset.installedOn)}</dd>
                </div>
                <div>
                  <dt>Installer</dt>
                  <dd>{asset.installer ?? "–"}</dd>
                </div>
                <div>
                  <dt>Cost</dt>
                  <dd>{money(asset.purchaseCost)}</dd>
                </div>
                <div>
                  <dt>Life</dt>
                  <dd>{asset.expectedLifeYears === null ? "–" : `${asset.expectedLifeYears} Years`}</dd>
                </div>
                {asset.retiredOn ? (
                  <div>
                    <dt>Retired</dt>
                    <dd>{formatDay(asset.retiredOn)}</dd>
                  </div>
                ) : null}
                {asset.replacedBy ? (
                  <div>
                    <dt>Replaced By</dt>
                    <dd>{assetLink(asset.replacedBy)}</dd>
                  </div>
                ) : null}
                {asset.replaces.length > 0 ? (
                  <div>
                    <dt>Replaces</dt>
                    <dd>
                      {asset.replaces.map((item, index) => (
                        <span key={item.id}>
                          {index > 0 ? ", " : null}
                          {assetLink(item)}
                        </span>
                      ))}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {model?.specifications ? (
                <div className="dw-field">
                  <span className="dw-field__label">Specifications</span>
                  <div className="dw-text-block">{model.specifications}</div>
                </div>
              ) : null}
              {asset.notes ? (
                <div className="dw-field">
                  <span className="dw-field__label">Notes</span>
                  <div className="dw-text-block">{asset.notes}</div>
                </div>
              ) : null}
            </div>
          </Card>

          {active ? (
            <Card title="Replacement" icon={<RefreshCw size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                <dl className="dw-details">
                  <div>
                    <dt>Replace By</dt>
                    <dd>
                      <span className="dw-inline">
                        {asset.replacementYear ?? "–"}
                        {remaining === null ? null : remaining < 0 ? <Badge tone="danger">Past Due</Badge> : remaining === 0 ? <Badge tone="warning">This Year</Badge> : null}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>Estimate</dt>
                    <dd>{money(estimate)}</dd>
                  </div>
                  {asset.plan ? (
                    <div>
                      <dt>Confidence</dt>
                      <dd>
                        <Badge tone={CONFIDENCE_TONES[asset.plan.confidence]}>{CONFIDENCE_LABELS[asset.plan.confidence]}</Badge>
                      </dd>
                    </div>
                  ) : null}
                  {remaining !== null && remaining > 0 ? (
                    <div>
                      <dt>Remaining Life</dt>
                      <dd>{`${remaining} ${remaining === 1 ? "Year" : "Years"}`}</dd>
                    </div>
                  ) : null}
                </dl>
                {asset.plan?.note ? (
                  <div className="dw-field">
                    <span className="dw-field__label">Plan Notes</span>
                    <div className="dw-text-block">{asset.plan.note}</div>
                  </div>
                ) : null}
                {asset.canManage ? (
                  <Disclosure label={asset.plan ? "Change Plan" : "Plan Replacement"}>
                    <ReplacementPlanForm
                      orgSlug={slug}
                      assetId={asset.id}
                      thisYear={thisYear}
                      defaults={{ year: asset.replacementYear, estimate: estimate === null ? "" : moneyInput(estimate), confidence: asset.plan?.confidence ?? "medium" }}
                    />
                  </Disclosure>
                ) : null}
                <Disclosure label="Repair or Replace">
                  <RepairOrReplace
                    key={`${estimate ?? ""}-${asset.expectedLifeYears ?? ""}-${remaining ?? ""}`}
                    currency={currency}
                    warranty={asset.warranty.state}
                    defaults={{ replaceCost: estimate, replaceYears: asset.expectedLifeYears, repairYears: remaining !== null && remaining > 0 ? remaining : null }}
                  />
                </Disclosure>
              </div>
            </Card>
          ) : null}

          {asset.photos.length > 0 || asset.canManage ? (
            <Card title={`Photos (${asset.photos.length})`} icon={<Camera size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                {asset.photos.length > 0 ? <PhotoGrid photos={asset.photos} orgSlug={slug} /> : null}
                {asset.canManage ? <PhotoUploadForm id="asset-photos" action={addAssetPhotosAction} fields={{ orgSlug: slug, assetId: asset.id }} /> : null}
              </div>
            </Card>
          ) : null}

          {portal === "manager" ? (
            <DocumentsCard
              orgSlug={slug}
              items={documents}
              target={{ kind: "asset", id: asset.id }}
              canUpload={staffOn(context, "document.manage", asset.propertyId)}
              defaultCategory="manual"
              timezone={timezone}
            />
          ) : documents.length > 0 ? (
            <Card title={`Documents (${documents.length})`} icon={<Files size={16} aria-hidden="true" />}>
              <DocumentTable orgSlug={slug} items={documents} showProperty={false} timezone={timezone} />
            </Card>
          ) : null}

          {modelDocuments.length > 0 ? (
            <Card title={`Model Documents (${modelDocuments.length})`} icon={<Files size={16} aria-hidden="true" />}>
              <DocumentTable orgSlug={slug} items={modelDocuments} detailPath={`${base}/documents`} showProperty={false} timezone={timezone} />
            </Card>
          ) : null}

          <Card title={`Warranties (${asset.warranties.length})`} icon={<ShieldCheck size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              {asset.warranties.length > 0 ? (
                <DataTable<WarrantyView>
                  caption="Warranties"
                  rows={asset.warranties}
                  rowKey={(warranty) => warranty.id}
                  columns={[
                    {
                      key: "provider",
                      header: "Provider",
                      render: (warranty) => (
                        <div>
                          <span className="dw-table__primary">{warranty.provider}</span>
                          <span className="dw-table__secondary">{[COVERAGE_LABELS[warranty.coverage], warranty.registrationNumber].filter(Boolean).join(" · ")}</span>
                        </div>
                      ),
                    },
                    { key: "dates", header: "Dates", render: (warranty) => <span className="dw-nowrap">{`${formatDay(warranty.startsOn)} – ${formatDay(warranty.endsOn)}`}</span> },
                    { key: "state", header: "Status", render: (warranty) => <Badge tone={WARRANTY_STATE_TONES[warranty.state]}>{WARRANTY_STATE_LABELS[warranty.state]}</Badge> },
                  ]}
                />
              ) : null}
              {asset.warranties
                .filter((warranty) => warranty.terms)
                .map((warranty) => (
                  <div key={warranty.id} className="dw-field">
                    <span className="dw-field__label">{`${warranty.provider} Terms`}</span>
                    <div className="dw-text-block">{warranty.terms}</div>
                  </div>
                ))}
              {asset.canManage ? (
                <Disclosure label="Add Warranty">
                  <WarrantyForm orgSlug={slug} assetId={asset.id} />
                </Disclosure>
              ) : null}
            </div>
          </Card>

          {asset.warranties.length > 0 ? (
            <Card title={`Claims (${claims.length})`} icon={<FileCheck size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                {claims.length > 0 ? (
                  <DataTable<ClaimRow>
                    caption="Claims"
                    rows={claims}
                    rowKey={(claim) => claim.id}
                    columns={[
                      {
                        key: "date",
                        header: "Date",
                        render: (claim) => (
                          <div>
                            <span className="dw-table__primary dw-nowrap">{formatDay(claim.claimedOn)}</span>
                            <span className="dw-table__secondary">{claim.provider}</span>
                          </div>
                        ),
                      },
                      {
                        key: "workOrder",
                        header: "Work Order",
                        render: (claim) => (claim.workOrder ? <Link href={`${base}/work-orders/${claim.workOrder.id}`}>{claim.workOrder.reference}</Link> : "–"),
                      },
                      { key: "amount", header: "Amount", align: "right", render: (claim) => <span className="dw-nowrap">{money(claim.amount)}</span> },
                      {
                        key: "status",
                        header: "Status",
                        render: (claim) =>
                          asset.canManage ? (
                            <ClaimStatusForm orgSlug={slug} claimId={claim.id} status={claim.status} />
                          ) : (
                            <Badge tone={CLAIM_STATUS_TONES[claim.status]}>{CLAIM_STATUS_LABELS[claim.status]}</Badge>
                          ),
                      },
                    ]}
                  />
                ) : null}
                {claims.some((claim) => claim.note) && portal === "manager" ? (
                  <ul className="dw-list">
                    {claims
                      .filter((claim) => claim.note)
                      .map((claim) => (
                        <li key={claim.id}>
                          <span className="dw-field__label">{`${formatDay(claim.claimedOn)} · ${claim.provider}`}</span>
                          <div className="dw-text-block">{claim.note}</div>
                        </li>
                      ))}
                  </ul>
                ) : null}
                {asset.canManage ? (
                  <Disclosure label="Add Claim">
                    <ClaimForm
                      orgSlug={slug}
                      today={today}
                      warranties={asset.warranties.map((warranty) => ({ id: warranty.id, label: `${warranty.provider} · ${formatDay(warranty.endsOn)}` }))}
                      workOrders={asset.workOrders.map((workOrder) => ({ id: workOrder.id, label: `${workOrder.reference} · ${workOrder.title}` }))}
                    />
                  </Disclosure>
                ) : null}
              </div>
            </Card>
          ) : null}

          <Card title="History" icon={<History size={16} aria-hidden="true" />}>
            <ol className="dw-timeline" aria-label="History">
              {asset.events.map((event) => {
                const from = eventValue(event.eventType, event.fromValue);
                const to = eventValue(event.eventType, event.toValue);
                const change = from && to ? `${from} → ${to}` : (to ?? from);
                return (
                  <li key={event.id} className="dw-timeline__item">
                    <span className="dw-timeline__marker" aria-hidden="true" />
                    <div className="dw-timeline__content">
                      <span className="dw-timeline__title">{change ? `${ASSET_EVENT_LABELS[event.eventType]}: ${change}` : ASSET_EVENT_LABELS[event.eventType]}</span>
                      <span className="dw-timeline__time">{[event.actorName, dateTime.format(event.createdAt)].filter(Boolean).join(" · ")}</span>
                      {event.body ? <div className="dw-text-block dw-timeline__body">{event.body}</div> : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          </Card>
        </div>

        <div className="dw-stack">
          <Card title="Status" icon={<Archive size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <span className="dw-inline">
                <Badge tone={WARRANTY_STATE_TONES[asset.warranty.state]}>{WARRANTY_STATE_LABELS[asset.warranty.state]}</Badge>
                {asset.warranty.endsOn ? <span className="dw-nowrap">{formatDay(asset.warranty.endsOn)}</span> : null}
              </span>
              {asset.canManage && active ? (
                <Disclosure label="Retire Asset">
                  <RetireAssetForm orgSlug={slug} assetId={asset.id} rowVersion={asset.rowVersion} options={replacements} today={today} />
                </Disclosure>
              ) : null}
            </div>
          </Card>
          {schedules.length > 0 || canSchedule ? (
            <Card title={`Service (${schedules.length})`} icon={<CalendarCheck size={16} aria-hidden="true" />}>
              <div className="dw-stack">
                {schedules.length > 0 ? (
                  <ul className="dw-list">
                    {schedules.map((schedule) => (
                      <li key={schedule.id} className="dw-between">
                        <div>
                          <Link className="dw-table__primary" href={`${base}/preventive/${schedule.id}`}>
                            {schedule.name}
                          </Link>
                          <span className="dw-table__secondary">{frequencyLabel(schedule.recurrence)}</span>
                        </div>
                        {schedule.nextDueOn ? <DueBadge dueOn={schedule.nextDueOn} today={today} /> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {canSchedule ? (
                  <div className="dw-inline">
                    <ButtonLink href={`${base}/preventive/new?asset=${asset.id}`} variant="secondary">
                      Add Schedule
                    </ButtonLink>
                  </div>
                ) : null}
              </div>
            </Card>
          ) : null}
          {asset.workOrders.length > 0 ? (
            <Card title={`Work Orders (${asset.workOrders.length})`} icon={<ClipboardList size={16} aria-hidden="true" />}>
              <ul className="dw-list">
                {asset.workOrders.map((workOrder) => (
                  <li key={workOrder.id} className="dw-between">
                    <div>
                      <Link className="dw-table__primary" href={`${base}/work-orders/${workOrder.id}`}>
                        {workOrder.title}
                      </Link>
                      <span className="dw-table__secondary">{`${workOrder.reference} · ${formatDay(workOrder.createdAt.toISOString().slice(0, 10))}`}</span>
                    </div>
                    <WorkOrderStatusBadge status={workOrder.status as WorkOrderStatus} />
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
