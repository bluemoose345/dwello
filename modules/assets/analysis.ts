/**
 * Repair versus replacement (spec 10). Compares what each choice costs per
 * year from today: the repair spread over the years it buys plus the old
 * asset's upkeep, against the new asset spread over its life plus its upkeep,
 * less what it saves (energy, water). Money already spent is sunk and is not
 * an input. The result informs a person; nothing is decided automatically.
 * Pure, so the browser can run it as figures are typed.
 */

export interface RepairReplaceInput {
  /** Cents. */
  repairCost: number;
  /** Years the repair keeps the asset going. */
  repairYears: number;
  /** Cents per year to keep the old asset running. */
  upkeep: number;
  /** Cents. */
  replaceCost: number;
  /** Years the new asset is expected to last. */
  replaceYears: number;
  /** Cents per year to keep the new asset running. */
  newUpkeep: number;
  /** Cents per year the new asset saves. */
  savings: number;
}

export interface RepairReplaceResult {
  /** Cents per year. */
  repair: number;
  replace: number;
  /** "repair" or "replace" when one costs less per year; null when level. */
  lower: "repair" | "replace" | null;
}

export function compareRepairReplace(input: RepairReplaceInput): RepairReplaceResult | null {
  const values = Object.values(input);
  if (values.some((value) => !Number.isFinite(value) || value < 0)) return null;
  if (input.repairYears <= 0 || input.replaceYears <= 0) return null;
  const repair = Math.round(input.repairCost / input.repairYears + input.upkeep);
  const replace = Math.round(input.replaceCost / input.replaceYears + input.newUpkeep - input.savings);
  return { repair, replace, lower: repair === replace ? null : repair < replace ? "repair" : "replace" };
}
