"use client";

import { startTransition, useActionState, useState, type ChangeEvent } from "react";
import { FileSpreadsheet, Upload, X } from "lucide-react";
import { importRentAction, previewRentAction, type RentImportState } from "@/app/o/[orgSlug]/manager/rent/actions";
import { Alert } from "@/components/ui/Alert";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { DataTable } from "@/components/ui/DataTable";
import type { RentOutcome, RentPreviewRow } from "@/modules/rent/service";

const OUTCOMES: Record<RentOutcome, { label: string; tone: BadgeTone }> = {
  new: { label: "New", tone: "success" },
  updated: { label: "Updated", tone: "info" },
  duplicate: { label: "Duplicate", tone: "neutral" },
  unmatched: { label: "Not Matched", tone: "warning" },
  invalid: { label: "Unreadable", tone: "danger" },
};

const MAX_BYTES = 2 * 1024 * 1024;
const SHOWN_ROWS = 300;

function money(cents: number, currency: string): string {
  return cents ? new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100) : "";
}

function day(value: string | null): string {
  if (!value) return "";
  const [year, month, date] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(Date.UTC(year!, month! - 1, date!)));
}

/** Choose the Apartments.com export, see what is new and what is a duplicate, then import. */
export function RentImport({ orgSlug, currency }: { orgSlug: string; currency: string }) {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [preview, previewAction, previewing] = useActionState<RentImportState, FormData>(previewRentAction, {});
  const [imported, importAction, importing] = useActionState<RentImportState, FormData>(importRentAction, {});
  const [importedFrom, setImportedFrom] = useState<string | null>(null);

  function form(text: string, name: string) {
    const data = new FormData();
    data.set("orgSlug", orgSlug);
    data.set("csv", text);
    data.set("fileName", name);
    return data;
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    event.target.value = "";
    if (!chosen) return;
    setReadError(null);
    setImportedFrom(null);
    if (chosen.size > MAX_BYTES) {
      setReadError("The file is too large.");
      return;
    }
    const text = await chosen.text();
    setFile({ name: chosen.name, text });
    startTransition(() => previewAction(form(text, chosen.name)));
  }

  function runImport() {
    if (!file) return;
    setImportedFrom(file.name);
    startTransition(() => importAction(form(file.text, file.name)));
  }

  const counts = preview.preview?.counts;
  const ready = counts ? counts.new + counts.updated : 0;
  const done = importedFrom !== null && imported.result && !importing;
  const rows = preview.preview?.rows ?? [];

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
          <label className="dw-button dw-button--secondary dw-button--small dw-upload" htmlFor="rent-file">
            <Upload size={15} aria-hidden="true" />
            Choose CSV
            <input id="rent-file" className="dw-upload__input" type="file" accept=".csv,text/csv" onChange={choose} />
          </label>
        </span>
      )}
      {readError ? <Alert tone="danger">{readError}</Alert> : null}
      {file && previewing ? <span className="dw-muted">Checking…</span> : null}
      {file && !previewing && preview.error ? <Alert tone="danger">{preview.error}</Alert> : null}
      {imported.error && !importing ? <Alert tone="danger">{imported.error}</Alert> : null}
      {done && imported.result ? (
        <Alert tone="success">{`Added ${imported.result.added} · Updated ${imported.result.updated} · Skipped ${imported.result.skipped}`}</Alert>
      ) : null}

      {file && !previewing && counts && !done ? (
        <>
          <div className="dw-inline">
            {(Object.keys(OUTCOMES) as RentOutcome[])
              .filter((outcome) => counts[outcome] > 0)
              .map((outcome) => (
                <Badge key={outcome} tone={OUTCOMES[outcome].tone}>{`${OUTCOMES[outcome].label} ${counts[outcome]}`}</Badge>
              ))}
          </div>
          <span>
            <button type="button" className="dw-button" onClick={runImport} disabled={ready === 0 || importing} aria-disabled={ready === 0 || importing}>
              {importing ? "Importing…" : ready === 1 ? "Import 1 Row" : `Import ${ready} Rows`}
            </button>
          </span>
          <DataTable<RentPreviewRow>
            caption="Rows"
            rows={rows.slice(0, SHOWN_ROWS)}
            rowKey={(row) => String(row.line)}
            columns={[
              { key: "date", header: "Date", render: (row) => <span className="dw-nowrap">{day(row.initiatedOn)}</span> },
              {
                key: "what",
                header: "Entry",
                render: (row) => (
                  <>
                    <span className="dw-table__primary">{row.entryType}</span>
                    <span className="dw-table__secondary">{[row.place, row.memo].filter(Boolean).join(" · ")}</span>
                  </>
                ),
              },
              { key: "charge", header: "Charge", align: "right", render: (row) => money(row.charge, currency) },
              { key: "payment", header: "Payment", align: "right", render: (row) => money(row.payment, currency) },
              { key: "outcome", header: "Import", render: (row) => <Badge tone={OUTCOMES[row.outcome].tone}>{OUTCOMES[row.outcome].label}</Badge> },
            ]}
          />
        </>
      ) : null}
    </div>
  );
}
