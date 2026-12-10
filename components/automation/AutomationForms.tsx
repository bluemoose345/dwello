"use client";

import { useActionState } from "react";
import { runRemindersAction, saveRulesAction, type AutomationActionState } from "@/app/o/[orgSlug]/automation-actions";
import { Alert } from "@/components/ui/Alert";
import { DataTable } from "@/components/ui/DataTable";
import type { AutomationRule } from "@/modules/automation/schema";

export interface RuleRow {
  rule: AutomationRule;
  label: string;
  enabled: boolean;
  days: number;
}

function Submit({ pending, label, busy, secondary }: { pending: boolean; label: string; busy: string; secondary?: boolean }) {
  return (
    <button type="submit" className={secondary ? "dw-button dw-button--secondary" : "dw-button"} disabled={pending} aria-disabled={pending}>
      {pending ? busy : label}
    </button>
  );
}

/** Every rule's switch and days, saved together. */
export function RulesForm({ orgSlug, rules }: { orgSlug: string; rules: RuleRow[] }) {
  const [state, action, pending] = useActionState<AutomationActionState, FormData>(saveRulesAction, {});
  const value = (name: string, fallback: string) => state.values?.[name] ?? fallback;
  return (
    <form action={action} className="dw-stack" key={state.saved ?? 0}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <DataTable<RuleRow>
        caption="Rules"
        rows={rules}
        rowKey={(row) => row.rule}
        columns={[
          { key: "rule", header: "Rule", render: (row) => <span className="dw-table__primary">{row.label}</span> },
          {
            key: "days",
            header: "Days",
            render: (row) => (
              <input
                className="dw-input dw-input--number"
                type="number"
                name={`days_${row.rule}`}
                min={0}
                max={60}
                step={1}
                required
                aria-label={`${row.label} Days`}
                defaultValue={value(`days_${row.rule}`, String(row.days))}
              />
            ),
          },
          {
            key: "on",
            header: "On",
            render: (row) => (
              <input
                className="dw-check"
                type="checkbox"
                name={`on_${row.rule}`}
                aria-label={`${row.label} On`}
                defaultChecked={state.values ? state.values[`on_${row.rule}`] === "on" : row.enabled}
              />
            ),
          },
        ]}
      />
      <div className="dw-inline">
        <Submit pending={pending} label="Save" busy="Saving…" />
      </div>
    </form>
  );
}

/** Runs today's reminders now, for this organization only. */
export function RunForm({ orgSlug }: { orgSlug: string }) {
  const [state, action, pending] = useActionState<AutomationActionState, FormData>(runRemindersAction, {});
  return (
    <form action={action} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {state.status ? <Alert tone="success">{state.status}</Alert> : null}
      <div className="dw-inline">
        <Submit pending={pending} label="Run Now" busy="Running…" secondary />
      </div>
    </form>
  );
}
