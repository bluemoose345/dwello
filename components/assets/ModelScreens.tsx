import Link from "next/link";
import { notFound } from "next/navigation";
import { ClipboardList, Layers } from "lucide-react";
import { assetPlace } from "@/components/assets/AssetsScreen";
import { ModelForm, type ModelFormValues } from "@/components/assets/ModelForm";
import { DocumentsCard } from "@/components/documents/DocumentsCard";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { centsToDecimal, formatMoney } from "@/modules/finance/money";
import { listDocuments, staffOn } from "@/modules/documents/service";
import { ASSET_CATEGORY_LABELS, ASSET_CONDITION_LABELS, ASSET_CONDITION_TONES, ASSET_STATUS_LABELS, ASSET_STATUS_TONES } from "@/modules/assets/labels";
import { canAddAssets } from "@/modules/assets/service";
import { canManageModels, canViewModels, getModel, type ModelAsset } from "@/modules/assets/models";

const amount = (cents: number | null) => (cents === null ? "" : centsToDecimal(cents));

/** One shared model: details, specifications, manuals and the assets of that model (manager portal). */
export async function ModelDetailScreen({ slug, modelId }: { slug: string; modelId: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canViewModels(context)) notFound();
  const data = await inWorkspace(context, async (tx) => {
    const model = await getModel(tx, context, modelId);
    if (!model) return null;
    return { model, documents: await listDocuments(tx, context, { viewer: "staff", target: { kind: "model", id: model.id } }) };
  });
  if (!data) notFound();
  const { model, documents } = data;
  const base = portalBase(slug, "manager");
  const modelsPath = `${base}/assets?tab=models`;
  const title = `${model.manufacturer} ${model.model}`;
  const canAdd = canAddAssets(context);

  return (
    <>
      <PageHeader
        title={title}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Models", href: modelsPath }, { label: model.model }]}
        actions={
          canAdd || model.canManage ? (
            <span className="dw-inline">
              {canAdd ? (
                <ButtonLink href={`${base}/assets/new?model=${model.id}`} variant="secondary">
                  Add Asset
                </ButtonLink>
              ) : null}
              {model.canManage ? (
                <ButtonLink href={`${base}/assets/models/${model.id}/edit`} variant="secondary">
                  Edit
                </ButtonLink>
              ) : null}
            </span>
          ) : undefined
        }
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          <Card title="Details" icon={<Layers size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <dl className="dw-details">
                <div>
                  <dt>Category</dt>
                  <dd>{ASSET_CATEGORY_LABELS[model.category]}</dd>
                </div>
                <div>
                  <dt>Life</dt>
                  <dd>{model.expectedLifeYears === null ? "–" : `${model.expectedLifeYears} Years`}</dd>
                </div>
                <div>
                  <dt>Replacement Cost</dt>
                  <dd>{model.replacementCost === null ? "–" : formatMoney(model.replacementCost, model.currency)}</dd>
                </div>
              </dl>
              {model.specifications ? (
                <div className="dw-field">
                  <span className="dw-field__label">Specifications</span>
                  <div className="dw-text-block">{model.specifications}</div>
                </div>
              ) : null}
            </div>
          </Card>
          <DocumentsCard
            orgSlug={slug}
            items={documents}
            target={{ kind: "model", id: model.id }}
            canUpload={staffOn(context, "document.manage", null)}
            defaultCategory="manual"
            shareWithOwners={false}
            timezone={context.organization.timezone}
          />
        </div>
        <div className="dw-stack">
          {model.assets.length > 0 ? (
            <Card title={`Assets (${model.assets.length})`} icon={<ClipboardList size={16} aria-hidden="true" />} padded={false}>
              <DataTable<ModelAsset>
                caption="Assets"
                rows={model.assets}
                rowKey={(item) => item.id}
                columns={[
                  {
                    key: "asset",
                    header: "Asset",
                    render: (item) => (
                      <div>
                        <Link className="dw-table__primary" href={`${base}/assets/${item.id}`}>
                          {item.name}
                        </Link>
                        <span className="dw-table__secondary">{[item.reference, assetPlace(item)].join(" · ")}</span>
                      </div>
                    ),
                  },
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
                ]}
              />
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** Add a shared model, or edit one when modelId is given (manager portal). */
export async function ModelFormScreen({ slug, modelId }: { slug: string; modelId?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canManageModels(context)) notFound();
  const model = modelId ? await inWorkspace(context, (tx) => getModel(tx, context, modelId)) : null;
  if (modelId && !model) notFound();
  const base = portalBase(slug, "manager");
  const title = model ? "Edit Model" : "Add Model";
  const initial: ModelFormValues = model
    ? {
        category: model.category,
        manufacturer: model.manufacturer,
        model: model.model,
        expectedLifeYears: model.expectedLifeYears === null ? "" : String(model.expectedLifeYears),
        replacementCost: amount(model.replacementCost),
        specifications: model.specifications ?? "",
      }
    : { category: "", manufacturer: "", model: "", expectedLifeYears: "", replacementCost: "", specifications: "" };

  return (
    <>
      <PageHeader
        title={title}
        breadcrumbs={[
          { label: "Dashboard", href: base },
          { label: "Models", href: `${base}/assets?tab=models` },
          ...(model ? [{ label: model.model, href: `${base}/assets/models/${model.id}` }] : []),
          { label: title },
        ]}
      />
      <Card title="Model" icon={<Layers size={16} aria-hidden="true" />}>
        <ModelForm orgSlug={slug} model={model ? { id: model.id, rowVersion: model.rowVersion } : undefined} initial={initial} />
      </Card>
    </>
  );
}
