"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { portalBase } from "@/components/shell/PortalLayout";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { AppError } from "@/server/http/errors";
import { PhotoRejected, photosFromForm } from "@/server/storage/images";
import { createModel, updateModel } from "@/modules/assets/models";
import { addAssetPhotos, addClaim, addWarranty, createAsset, linkAsset, planReplacement, retireAsset, unlinkAsset, updateAsset, updateClaim } from "@/modules/assets/service";

/**
 * Asset actions (manager portal). requirePortal checks the user may open the
 * manager portal; the service checks asset.manage on the asset's property.
 */

export interface AssetActionState {
  error?: string;
  values?: Record<string, string>;
  /** Set on success so an inline form starts empty again. */
  done?: number;
}

function text(formData: FormData, name: string, max = 200): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function managerContext(formData: FormData) {
  const slug = text(formData, "orgSlug", 63);
  const { context } = await requirePortal(slug, "manager");
  return { slug, context };
}

function failure(error: unknown, values?: Record<string, string>): AssetActionState {
  if (error instanceof PhotoRejected) return { error: error.message, values };
  if (error instanceof AppError && error.status < 500) return { error: error.message, values };
  throw error;
}

const ASSET_FIELDS: Record<string, number> = {
  location: 80,
  spot: 120,
  category: 20,
  name: 120,
  manufacturer: 120,
  model: 120,
  serialNumber: 120,
  installedOn: 10,
  purchaseCost: 20,
  installer: 200,
  condition: 20,
  status: 20,
  expectedLifeYears: 4,
  replacementCost: 20,
  notes: 4000,
};

export async function saveAssetAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  const values = Object.fromEntries(Object.entries(ASSET_FIELDS).map(([name, max]) => [name, text(formData, name, max)]));
  const assetId = text(formData, "assetId", 64);
  let destination: string;
  try {
    const { slug, context } = await managerContext(formData);
    if (assetId) {
      await inWorkspace(context, (tx) => updateAsset(tx, context, assetId, values, Number(text(formData, "rowVersion", 12))));
      destination = `${portalBase(slug, "manager")}/assets/${assetId}`;
    } else {
      const created = await inWorkspace(context, (tx) => createAsset(tx, context, values));
      destination = `${portalBase(slug, "manager")}/assets/${created.id}`;
    }
  } catch (error) {
    return failure(error, values);
  }
  redirect(destination);
}

const MODEL_FIELDS: Record<string, number> = { category: 20, manufacturer: 120, model: 120, expectedLifeYears: 4, replacementCost: 20, specifications: 4000 };

export async function saveModelAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  const values = Object.fromEntries(Object.entries(MODEL_FIELDS).map(([name, max]) => [name, text(formData, name, max)]));
  const modelId = text(formData, "modelId", 64);
  let destination: string;
  try {
    const { slug, context } = await managerContext(formData);
    const base = `${portalBase(slug, "manager")}/assets/models`;
    if (modelId) {
      await inWorkspace(context, (tx) => updateModel(tx, context, modelId, values, Number(text(formData, "rowVersion", 12))));
      destination = `${base}/${modelId}`;
    } else {
      const created = await inWorkspace(context, (tx) => createModel(tx, context, values));
      destination = `${base}/${created.id}`;
    }
  } catch (error) {
    return failure(error, values);
  }
  redirect(destination);
}

/** Runs a change on the asset page and refreshes it. */
async function change(formData: FormData, values: Record<string, string>, run: (context: Awaited<ReturnType<typeof managerContext>>["context"]) => Promise<unknown>): Promise<AssetActionState> {
  try {
    await run((await managerContext(formData)).context);
  } catch (error) {
    return failure(error, values);
  }
  refresh();
  return { done: Date.now() };
}

export async function retireAssetAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  const values = { retiredOn: text(formData, "retiredOn", 10), replacedById: text(formData, "replacedById", 64), note: text(formData, "note", 2000) };
  const input = { ...values, assetId: text(formData, "assetId", 64), rowVersion: Number(text(formData, "rowVersion", 12)) };
  return change(formData, values, (context) => inWorkspace(context, (tx) => retireAsset(tx, context, input)));
}

export async function planReplacementAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  const values = { plannedYear: text(formData, "plannedYear", 4), estimate: text(formData, "estimate", 20), confidence: text(formData, "confidence", 20), note: text(formData, "note", 2000) };
  const input = { ...values, assetId: text(formData, "assetId", 64) };
  return change(formData, values, (context) => inWorkspace(context, (tx) => planReplacement(tx, context, input)));
}

export async function addWarrantyAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  const values = {
    provider: text(formData, "provider", 200),
    coverage: text(formData, "coverage", 20),
    startsOn: text(formData, "startsOn", 10),
    endsOn: text(formData, "endsOn", 10),
    registrationNumber: text(formData, "registrationNumber", 120),
    terms: text(formData, "terms", 4000),
  };
  const input = { ...values, assetId: text(formData, "assetId", 64) };
  return change(formData, values, (context) => inWorkspace(context, (tx) => addWarranty(tx, context, input)));
}

export async function addClaimAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  const values = { claimedOn: text(formData, "claimedOn", 10), workOrderId: text(formData, "workOrderId", 64), amount: text(formData, "amount", 20), note: text(formData, "note", 2000) };
  const input = { ...values, warrantyId: text(formData, "warrantyId", 64) };
  return change(formData, values, (context) => inWorkspace(context, (tx) => addClaim(tx, context, input)));
}

export async function updateClaimAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  const input = { claimId: text(formData, "claimId", 64), status: text(formData, "status", 20), amount: text(formData, "amount", 20) };
  return change(formData, {}, (context) => inWorkspace(context, (tx) => updateClaim(tx, context, input)));
}

export async function linkAssetAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  const input = { workOrderId: text(formData, "workOrderId", 64), assetId: text(formData, "assetId", 64) };
  return change(formData, {}, (context) => inWorkspace(context, (tx) => linkAsset(tx, context, input)));
}

export async function unlinkAssetAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  const input = { workOrderId: text(formData, "workOrderId", 64), assetId: text(formData, "assetId", 64) };
  return change(formData, {}, (context) => inWorkspace(context, (tx) => unlinkAsset(tx, context, input)));
}

export async function addAssetPhotosAction(_previous: AssetActionState, formData: FormData): Promise<AssetActionState> {
  try {
    const { context } = await managerContext(formData);
    const photos = await photosFromForm(formData);
    if (photos.length === 0) return { error: "Choose a photo." };
    await inWorkspace(context, (tx) => addAssetPhotos(tx, context, text(formData, "assetId", 64), photos));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { done: Date.now() };
}
