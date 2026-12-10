import { notFound } from "next/navigation";
import { Boxes } from "lucide-react";
import { AssetForm, type AssetFormValues } from "@/components/assets/AssetForm";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { centsToDecimal } from "@/modules/finance/money";
import { assetLocations, canAddAssets, getAsset } from "@/modules/assets/service";
import { getModel } from "@/modules/assets/models";

const amount = (cents: number | null) => (cents === null ? "" : centsToDecimal(cents));

/** Add an asset (from a shared model when modelId is given), or edit one when assetId is given (manager portal). */
export async function AssetFormScreen({ slug, assetId, modelId }: { slug: string; assetId?: string; modelId?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canAddAssets(context)) notFound();
  const data = await inWorkspace(context, async (tx) => ({
    asset: assetId ? await getAsset(tx, context, "manager", assetId) : null,
    model: !assetId && modelId ? await getModel(tx, context, modelId) : null,
    locations: await assetLocations(tx, context),
  }));
  const { asset, model } = data;
  if (assetId && (!asset || !asset.canManage || asset.status === "retired")) notFound();
  const locations = asset ? data.locations.filter((option) => option.propertyId === asset.propertyId) : data.locations;

  const base = `${portalBase(slug, "manager")}/assets`;
  const title = asset ? "Edit Asset" : "Add Asset";
  const values: AssetFormValues | undefined = asset
    ? {
        location: asset.unitId ? `u:${asset.unitId}` : `p:${asset.propertyId}`,
        spot: asset.location ?? "",
        category: asset.category,
        name: asset.name,
        manufacturer: asset.manufacturer ?? "",
        model: asset.model ?? "",
        serialNumber: asset.serialNumber ?? "",
        installedOn: asset.installedOn ?? "",
        purchaseCost: amount(asset.purchaseCost),
        installer: asset.installer ?? "",
        condition: asset.condition,
        status: asset.status,
        expectedLifeYears: asset.expectedLifeYears === null ? "" : String(asset.expectedLifeYears),
        replacementCost: amount(asset.replacementCost),
        notes: asset.notes ?? "",
      }
    : model
      ? {
          location: "",
          spot: "",
          category: model.category,
          name: "",
          manufacturer: model.manufacturer,
          model: model.model,
          serialNumber: "",
          installedOn: "",
          purchaseCost: "",
          installer: "",
          condition: "good",
          status: "in_service",
          expectedLifeYears: model.expectedLifeYears === null ? "" : String(model.expectedLifeYears),
          replacementCost: amount(model.replacementCost),
          notes: "",
        }
      : undefined;

  return (
    <>
      <PageHeader
        title={title}
        breadcrumbs={[
          { label: "Dashboard", href: portalBase(slug, "manager") },
          { label: "Assets", href: base },
          ...(asset ? [{ label: asset.reference, href: `${base}/${asset.id}` }] : []),
          { label: title },
        ]}
      />
      <Card title="Asset" icon={<Boxes size={16} aria-hidden="true" />}>
        <AssetForm
          orgSlug={slug}
          locations={locations}
          asset={asset && values ? { id: asset.id, rowVersion: asset.rowVersion, values } : undefined}
          initial={!asset ? values : undefined}
        />
      </Card>
    </>
  );
}
