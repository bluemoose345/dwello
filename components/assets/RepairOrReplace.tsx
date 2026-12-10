"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { CheckField } from "@/components/ui/CheckField";
import { Field } from "@/components/ui/Field";
import { WARRANTY_STATE_LABELS, WARRANTY_STATE_TONES } from "@/modules/assets/labels";
import { compareRepairReplace } from "@/modules/assets/analysis";
import { formatMoney, moneyInput, parseCents } from "@/modules/finance/money";
import type { WarrantyState } from "@/modules/assets/service";

type Figures = { repairCost: string; repairYears: string; upkeep: string; replaceCost: string; replaceYears: string; newUpkeep: string; savings: string };

const years = (text: string) => (/^\d{1,3}(\.\d{1,2})?$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);
const cents = (text: string) => parseCents(text) ?? Number.NaN;

/** Repair versus replacement per year from today; past spending is sunk and not asked for. Nothing is saved. */
export function RepairOrReplace({
  currency,
  warranty,
  defaults,
}: {
  currency: string;
  warranty: WarrantyState;
  defaults: { replaceCost: number | null; replaceYears: number | null; repairYears: number | null };
}) {
  const [figures, setFigures] = useState<Figures>({
    repairCost: "",
    repairYears: defaults.repairYears ? String(defaults.repairYears) : "",
    upkeep: "",
    replaceCost: defaults.replaceCost ? moneyInput(defaults.replaceCost) : "",
    replaceYears: defaults.replaceYears ? String(defaults.replaceYears) : "",
    newUpkeep: "",
    savings: "",
  });
  const [safety, setSafety] = useState(false);
  const result = compareRepairReplace({
    repairCost: cents(figures.repairCost),
    repairYears: years(figures.repairYears),
    upkeep: cents(figures.upkeep),
    replaceCost: cents(figures.replaceCost),
    replaceYears: years(figures.replaceYears),
    newUpkeep: cents(figures.newUpkeep),
    savings: cents(figures.savings),
  });
  const input = (key: keyof Figures, id: string, label: string, mode: "decimal" | "numeric" = "decimal") => (
    <Field
      id={id}
      label={label}
      inputMode={mode}
      autoComplete="off"
      maxLength={mode === "decimal" ? 20 : 6}
      value={figures[key]}
      onChange={(event) => setFigures((current) => ({ ...current, [key]: event.target.value }))}
    />
  );
  const perYear = (value: number) => `${formatMoney(value, currency)} / Year`;
  const covered = warranty === "active" || warranty === "expiring";

  return (
    <div className="dw-stack">
      <div className="dw-form-grid">
        <fieldset className="dw-fieldset">
          <legend>Repair</legend>
          {input("repairCost", "rr-repair-cost", "Cost")}
          {input("repairYears", "rr-repair-years", "Years Gained", "numeric")}
          {input("upkeep", "rr-upkeep", "Yearly Upkeep")}
          <CheckField id="rr-safety" label="Safety Risk" checked={safety} onChange={(event) => setSafety(event.target.checked)} />
        </fieldset>
        <fieldset className="dw-fieldset">
          <legend>Replace</legend>
          {input("replaceCost", "rr-replace-cost", "Cost")}
          {input("replaceYears", "rr-replace-years", "Life", "numeric")}
          {input("newUpkeep", "rr-new-upkeep", "Yearly Upkeep")}
          {input("savings", "rr-savings", "Yearly Savings")}
        </fieldset>
      </div>
      <dl className="dw-details" aria-live="polite" aria-label="Yearly Cost">
        <div>
          <dt>Repair</dt>
          <dd>
            <span className="dw-inline">
              <span className="dw-nowrap">{result ? perYear(result.repair) : "–"}</span>
              {result?.lower === "repair" ? <Badge tone="success">Lower Cost</Badge> : null}
              {safety ? <Badge tone="danger">Safety Risk</Badge> : null}
              {covered ? <Badge tone={WARRANTY_STATE_TONES[warranty]}>{WARRANTY_STATE_LABELS[warranty]}</Badge> : null}
            </span>
          </dd>
        </div>
        <div>
          <dt>Replace</dt>
          <dd>
            <span className="dw-inline">
              <span className="dw-nowrap">{result ? perYear(result.replace) : "–"}</span>
              {result?.lower === "replace" ? <Badge tone="success">Lower Cost</Badge> : null}
            </span>
          </dd>
        </div>
      </dl>
    </div>
  );
}
