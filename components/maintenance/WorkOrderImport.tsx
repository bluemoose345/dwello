"use client";

import Link from "next/link";
import { startTransition, useActionState, useState, type ChangeEvent } from "react";
import { FileSpreadsheet, Upload, X } from "lucide-react";
import {
  importWorkOrdersAction,
  previewWorkOrderImportAction,
  type WorkOrderImportState,
} from "@/app/o/[orgSlug]/manager/work-orders/import/actions";
import { Alert } from "@/components/ui/Alert";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { DataTable } from "@/components/ui/DataTable";
import { SelectField } from "@/components/ui/SelectField";
import type { ImportOutcome, WorkOrderPreviewRow } from "@/modules/maintenance/work-order-import";

const OUTCOMES: Record<ImportOutcome, { label: string; tone: BadgeTone }> = {
  new: { label: "New", tone: "success" },
  duplicate: { label: "Already Added", tone: "neutral" },
  unmatched: { label: "Not Matched", tone: "warning" },
  invalid: { label: "Unreadable", tone: "danger" },
};

const MAX_BYTES = 1024 * 1024;

function day(value: string | null): string {
  if (!value) return "";
  const [year, month, date] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(Date.UTC(year!, month! - 1, date!)));
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Choose a work list, match its property and contractors, see what is new, then import. */
export function WorkOrderImport({ orgSlug, currency, listPath }: { orgSlug: string; currency: string; listPath: string }) {
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [propertyId, setPropertyId] = useState("");
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [preview, previewAction, previewing] = useActionState<WorkOrderImportState, FormData>(previewWorkOrderImportAction, {});
  const [imported, importAction, importing] = useActionState<WorkOrderImportState, FormData>(importWorkOrdersAction, {});
  const [importedFrom, setImportedFrom] = useState<string | null>(null);

  const money = (cents: number | null) => (cents === null ? "" : new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100));

  function form(data: string, name: string, property: string, picked: Record<string, string>) {
    const values = new FormData();
    values.set("orgSlug", orgSlug);
    values.set("file", data);
    values.set("fileName", name);
    values.set("propertyId", property);
    values.set("choices", JSON.stringify(Object.entries(picked)));
    return values;
  }

  function refreshPreview(property: string, picked: Record<string, string>) {
    if (!file) return;
    startTransition(() => previewAction(form(file.data, file.name, property, picked)));
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    event.target.value = "";
    if (!chosen) return;
    setReadError(null);
    setImportedFrom(null);
    setChoices({});
    if (chosen.size > MAX_BYTES) {
      setReadError("The file is too large.");
      return;
    }
    const data = await readBase64(chosen);
    setFile({ name: chosen.name, data });
    startTransition(() => previewAction(form(data, chosen.name, propertyId, {})));
  }

  function chooseProperty(value: string) {
    setPropertyId(value);
    refreshPreview(value, choices);
  }

  function chooseContractor(text: string, value: string) {
    const next = { ...choices, [text]: value };
    setChoices(next);
    refreshPreview(propertyId, next);
  }

  function runImport() {
    if (!file || !preview.preview) return;
    setImportedFrom(file.name);
    const picked = Object.fromEntries(preview.preview.contractors.map((c) => [c.text, c.choice]));
    startTransition(() => importAction(form(file.data, file.name, propertyId, picked)));
  }

  const result = preview.preview;
  const ready = result?.counts.new ?? 0;
  const done = importedFrom !== null && imported.result && !importing;

  return (
    <div className="dw-stack">
      {file ? (
        <div className="dw-document">
          <span className="dw-document__icon">
            <FileSpreadsheet size={16} aria-hidden="true" />
          </span>
          <span className="dw-document__name">{file.name}</span>
          <button type="button" className="dw-button dw-button--quiet dw-button--small" aria-label="Remove File" onClick={() => setFile(null)} disabled={importing}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <span>
          <label className="dw-button dw-button--secondary dw-button--small dw-upload" htmlFor="work-list-file">
            <Upload size={15} aria-hidden="true" />
            Choose File
            <input id="work-list-file" className="dw-upload__input" type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={choose} />
          </label>
        </span>
      )}
      {readError ? <Alert tone="danger">{readError}</Alert> : null}
      {file && previewing ? <span className="dw-muted">Checking…</span> : null}
      {file && !previewing && preview.error ? <Alert tone="danger">{preview.error}</Alert> : null}
      {imported.error && !importing ? <Alert tone="danger">{imported.error}</Alert> : null}
      {done && imported.result ? (
        <Alert tone="success">
          <span className="dw-inline">
            <span>{`Added ${imported.result.added} · Skipped ${imported.result.skipped}${imported.result.contractorsAdded ? ` · New Contractors ${imported.result.contractorsAdded}` : ""}`}</span>
            <Link href={listPath}>Work Orders</Link>
          </span>
        </Alert>
      ) : null}

      {file && result && !done ? (
        <>
          {result.needsProperty || result.contractors.length > 0 ? (
            <div className="dw-form-grid">
              {result.needsProperty ? (
                <SelectField id="import-property" label="Property" value={propertyId} onChange={(event) => chooseProperty(event.target.value)} disabled={previewing}>
                  <option value="">Choose</option>
                  {result.properties.map((property) => (
                    <option key={property.id} value={property.id}>
                      {property.name}
                    </option>
                  ))}
                </SelectField>
              ) : null}
            </div>
          ) : null}
          {result.contractors.length > 0 ? (
            <DataTable
              caption="Contractors"
              rows={result.contractors}
              rowKey={(row) => row.text}
              columns={[
                { key: "name", header: "In File", render: (row) => <span className="dw-table__primary">{row.text}</span> },
                {
                  key: "choice",
                  header: "Contractor",
                  render: (row) => (
                    <select
                      className="dw-select"
                      aria-label={`Contractor For ${row.text}`}
                      value={choices[row.text] ?? row.choice}
                      onChange={(event) => chooseContractor(row.text, event.target.value)}
                      disabled={previewing}
                    >
                      <option value="new">New Contractor</option>
                      <option value="none">None</option>
                      {result.contractorOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                  ),
                },
              ]}
            />
          ) : null}
          <div className="dw-inline">
            {(Object.keys(OUTCOMES) as ImportOutcome[])
              .filter((outcome) => result.counts[outcome] > 0)
              .map((outcome) => (
                <Badge key={outcome} tone={OUTCOMES[outcome].tone}>{`${OUTCOMES[outcome].label} ${result.counts[outcome]}`}</Badge>
              ))}
          </div>
          <span>
            <button type="button" className="dw-button" onClick={runImport} disabled={ready === 0 || importing || previewing} aria-disabled={ready === 0 || importing || previewing}>
              {importing ? "Importing…" : ready === 1 ? "Import 1 Work Order" : `Import ${ready} Work Orders`}
            </button>
          </span>
          <DataTable<WorkOrderPreviewRow>
            caption="Rows"
            rows={result.rows}
            rowKey={(row) => String(row.line)}
            columns={[
              {
                key: "title",
                header: "Work Item",
                render: (row) => (
                  <>
                    <span className="dw-table__primary">{row.title}</span>
                    <span className="dw-table__secondary">{[row.place, row.contractor].filter(Boolean).join(" · ")}</span>
                  </>
                ),
              },
              { key: "status", header: "Status", render: (row) => row.statusLabel },
              { key: "dates", header: "Dates", render: (row) => <span className="dw-nowrap">{[day(row.startedOn), day(row.completedOn)].filter(Boolean).join(" – ")}</span> },
              { key: "expected", header: "Expected", align: "right", render: (row) => money(row.expected) },
              { key: "actual", header: "Actual Cost", align: "right", render: (row) => money(row.actual) },
              {
                key: "outcome",
                header: "Import",
                render: (row) => <Badge tone={OUTCOMES[row.outcome].tone}>{row.reason ?? OUTCOMES[row.outcome].label}</Badge>,
              },
            ]}
          />
        </>
      ) : null}
    </div>
  );
}
