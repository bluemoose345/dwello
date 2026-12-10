import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { PrintButton } from "@/components/ui/PrintButton";
import { appOrigin } from "@/server/auth/redirects";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { encodeQr, qrPath } from "@/server/qr/encode";
import { publicAppUrl } from "@/modules/google/service";
import { canViewAssets, getAsset, listAssets, type AssetListItem } from "@/modules/assets/service";
import { assetPlace } from "@/components/assets/AssetsScreen";

/** One printable label: QR code, name, reference and place. */
function AssetLabel({ item, url }: { item: AssetListItem; url: string }) {
  const code = encodeQr(url);
  const extent = code.size + 8;
  return (
    <li className="dw-label">
      <svg className="dw-label__qr" viewBox={`0 0 ${extent} ${extent}`} role="img" aria-label={`QR Code ${item.reference}`} shapeRendering="crispEdges">
        <rect width={extent} height={extent} fill="#fff" />
        <path d={qrPath(code)} fill="#000" />
      </svg>
      <span className="dw-label__text">
        <strong>{item.name}</strong>
        <span>{item.reference}</span>
        <span>{assetPlace(item)}</span>
      </span>
    </li>
  );
}

/**
 * QR labels for one asset (?asset=) or a property's current assets
 * (?property=), ready to print. Each code opens the asset after sign-in.
 */
export async function AssetLabelsScreen({ slug, assetId, propertyId }: { slug: string; assetId?: string; propertyId?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canViewAssets(context, "manager")) notFound();
  const items = await inWorkspace(context, async (tx) => {
    if (assetId) {
      const asset = await getAsset(tx, context, "manager", assetId);
      return asset ? [asset] : null;
    }
    return listAssets(tx, context, "manager", { propertyId, view: "current" });
  });
  if (!items) notFound();
  const origin = publicAppUrl() ?? (await appOrigin());
  const base = portalBase(slug, "manager");
  const back = assetId ? { label: items[0]!.reference, href: `${base}/assets/${assetId}` } : null;

  return (
    <>
      <PageHeader
        title="Labels"
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Assets", href: `${base}/assets` }, ...(back ? [back] : []), { label: "Labels" }]}
        actions={items.length > 0 ? <PrintButton /> : undefined}
      />
      <ul className="dw-labels" aria-label="Labels">
        {items.map((item) => (
          <AssetLabel key={item.id} item={item} url={`${origin}/o/${slug}/qr/${item.id}`} />
        ))}
      </ul>
    </>
  );
}
