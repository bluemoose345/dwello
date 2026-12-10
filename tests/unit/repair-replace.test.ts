import { describe, expect, it } from "vitest";
import { compareRepairReplace } from "@/modules/assets/analysis";

const base = { repairCost: 120000, repairYears: 3, upkeep: 30000, replaceCost: 600000, replaceYears: 15, newUpkeep: 10000, savings: 5000 };

describe("repair versus replacement", () => {
  it("compares the yearly cost of each choice", () => {
    // Repair: 1200 / 3 + 300 = 700 a year. Replace: 6000 / 15 + 100 - 50 = 450 a year.
    expect(compareRepairReplace(base)).toEqual({ repair: 70000, replace: 45000, lower: "replace" });
    expect(compareRepairReplace({ ...base, repairCost: 0, upkeep: 20000 })).toEqual({ repair: 20000, replace: 45000, lower: "repair" });
    expect(compareRepairReplace({ ...base, repairCost: 75000, upkeep: 20000 })).toEqual({ repair: 45000, replace: 45000, lower: null });
  });

  it("lets savings outweigh upkeep", () => {
    expect(compareRepairReplace({ ...base, replaceCost: 0, newUpkeep: 0, savings: 10000 })?.replace).toBe(-10000);
  });

  it("needs years and sensible figures", () => {
    expect(compareRepairReplace({ ...base, repairYears: 0 })).toBeNull();
    expect(compareRepairReplace({ ...base, replaceYears: Number.NaN })).toBeNull();
    expect(compareRepairReplace({ ...base, upkeep: -1 })).toBeNull();
  });
});
