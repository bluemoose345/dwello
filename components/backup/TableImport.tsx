"use client";

import { startTransition, useActionState, useState, type ChangeEvent } from "react";
import { FileSpreadsheet, Upload, X } from "lucide-react";
import { checkTableImportAction, importTableAction, type TableImportState } from "@/app/o/[orgSlug]/manager/data/[table]/actions";
import { Alert } from "@/components/ui/Alert";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { DataTable } from "@/components/ui/DataTable";
import type { ImportRow } from "@/server/backup/table-import";

const OUTCOMES: Record<ImportRow["outcome"], { label: string; tone: BadgeTone }> = {
  new: { label: "New", tone: "success" },
  changed: { label: "Changed", tone: "info" },
  error: { label: "Errors", tone: "danger" },
};

const MAX_BYTES = 2 * 1024 * 1024;

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Choose an Excel or CSV file, see what it adds and changes, then import it. */
export function TableImport({ orgSlug, table }: { orgSlug: string; table: string }) {
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [checked, checkAction, checking] = useActionState<TableImportState, FormData>(checkTableImportAction, {});
  const [imported, importAction, importing] = useActionState<TableImportState, FormData>(importTableAction, {});
  const [importedFrom, setImportedFrom] = useState<string | null>(null);

  function form(data: string) {
    const values = new FormData();
    values.set("orgSlug", orgSlug);
    values.set("table", table);
    values.set("file", data);
    return values;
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
    const data = await readBase64(chosen);
    setFile({ name: chosen.name, data });
    startTransition(() => checkAction(form(data)));
  }

  function runImport() {
    if (!file) return;
    setImportedFrom(file.name);
    startTransition(() => importAction(form(file.data)));
  }

  const report = checked.report;
  const ready = report ? report.counts.new + report.counts.changed : 0;
  const done = importedFrom !== null && !importing && imported.report?.saved === true;
  const refused = importedFrom !== null && !importing && imported.report && !imported.report.saved ? imported.report : null;
  const shown = refused ?? report;

  return (
    <div className="dw-stack">
      {file && !done ? (
        <div className="dw-document">
          <span className="dw-document__icon">
            <FileSpreadsheet size={16} aria-hidden="true" />
          </span>
          <span className="dw-document__name">{file.name}</span>
          <button type="button" className="dw-button dw-button--quiet dw-button--small" aria-label="Remove File" onClick={() => setFile(null)} disabled={importing}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {done && imported.report ? <Alert tone="success">{`Added ${imported.report.counts.new} · Updated ${imported.report.counts.changed}`}</Alert> : null}
      {!file || done ? (
        <span>
          <label className="dw-button dw-button--secondary dw-button--small dw-upload" htmlFor="table-file">
            <Upload size={15} aria-hidden="true" />
            Choose File
            <input id="table-file" className="dw-upload__input" type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={choose} />
          </label>
        </span>
      ) : null}
      {readError ? <Alert tone="danger">{readError}</Alert> : null}
      {file && checking ? <span className="dw-muted">Checking…</span> : null}
      {file && !checking && checked.error ? <Alert tone="danger">{checked.error}</Alert> : null}
      {imported.error && importedFrom !== null && !importing ? <Alert tone="danger">{imported.error}</Alert> : null}
      {refused ? <Alert tone="danger">Nothing was imported.</Alert> : null}

      {file && shown && !checking && !done ? (
        <>
          <div className="dw-inline">
            {(["new", "changed"] as const)
              .filter((outcome) => shown.counts[outcome] > 0)
              .map((outcome) => (
                <Badge key={outcome} tone={OUTCOMES[outcome].tone}>{`${OUTCOMES[outcome].label} ${shown.counts[outcome]}`}</Badge>
              ))}
            {shown.counts.unchanged > 0 ? <Badge tone="neutral">{`Unchanged ${shown.counts.unchanged}`}</Badge> : null}
            {shown.counts.error > 0 ? <Badge tone="danger">{`Errors ${shown.counts.error}`}</Badge> : null}
          </div>
          <span>
            <button
              type="button"
              className="dw-button"
              onClick={runImport}
              disabled={ready === 0 || shown.counts.error > 0 || importing || checking}
              aria-disabled={ready === 0 || shown.counts.error > 0 || importing || checking}
            >
              {importing ? "Importing…" : ready === 1 ? "Import 1 Row" : `Import ${ready} Rows`}
            </button>
          </span>
          {shown.rows.length > 0 ? (
            <DataTable<ImportRow>
              caption="Rows"
              rows={shown.rows}
              rowKey={(row) => String(row.line)}
              columns={[
                { key: "line", header: "Row", render: (row) => row.line },
                { key: "label", header: "Record", render: (row) => <span className="dw-table__primary">{row.label}</span> },
                { key: "changes", header: "Columns", render: (row) => (row.outcome === "changed" ? row.changes.join(", ") : "") },
                {
                  key: "outcome",
                  header: "Result",
                  render: (row) =>
                    row.outcome === "error" ? <Badge tone="danger">{row.error}</Badge> : <Badge tone={OUTCOMES[row.outcome].tone}>{OUTCOMES[row.outcome].label}</Badge>,
                },
              ]}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
