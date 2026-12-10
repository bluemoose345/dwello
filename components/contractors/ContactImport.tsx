"use client";

import Link from "next/link";
import { startTransition, useActionState, useState, type ChangeEvent } from "react";
import { FileSpreadsheet, Upload, X } from "lucide-react";
import { importContactsAction, previewContactsAction, type ContactImportState } from "@/app/o/[orgSlug]/manager/contractors/import/actions";
import { Alert } from "@/components/ui/Alert";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { DataTable } from "@/components/ui/DataTable";
import type { ContactKind, ContactOutcome, ContactPreviewRow } from "@/modules/contractors/contact-import";
import { formatPhone } from "@/server/format/phone";

const OUTCOMES: Record<ContactOutcome, { label: string; tone: BadgeTone }> = {
  new: { label: "New", tone: "success" },
  add_contact: { label: "Add Contact", tone: "info" },
  exists: { label: "Already Added", tone: "neutral" },
};

const MAX_BYTES = 1024 * 1024;

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Choose the Google Contacts export, tick the ones to bring in, pick Contractor or Person for each, then import. */
export function ContactImport({ orgSlug, contractorsPath }: { orgSlug: string; contractorsPath: string }) {
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [kinds, setKinds] = useState<Record<number, ContactKind>>({});
  const [preview, previewAction, previewing] = useActionState<ContactImportState, FormData>(previewContactsAction, {});
  const [imported, importAction, importing] = useActionState<ContactImportState, FormData>(importContactsAction, {});
  const [importedFrom, setImportedFrom] = useState<string | null>(null);

  const rows = preview.rows ?? [];
  const kindOf = (row: ContactPreviewRow): ContactKind => kinds[row.line] ?? (preview.canAddPeople ? row.suggested : "contractor");
  const outcomeOf = (row: ContactPreviewRow) => (kindOf(row) === "contractor" ? row.contractor : row.person);
  const pickable = (row: ContactPreviewRow) => outcomeOf(row) !== "exists";
  const chosen = rows.filter((row) => picked.has(row.line) && pickable(row));

  function form(data: string, name: string) {
    const values = new FormData();
    values.set("orgSlug", orgSlug);
    values.set("file", data);
    values.set("fileName", name);
    return values;
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) return;
    setReadError(null);
    setImportedFrom(null);
    setPicked(new Set());
    setKinds({});
    if (selected.size > MAX_BYTES) {
      setReadError("The file is too large.");
      return;
    }
    const data = await readBase64(selected);
    setFile({ name: selected.name, data });
    startTransition(() => previewAction(form(data, selected.name)));
  }

  function toggle(line: number, on: boolean) {
    const next = new Set(picked);
    if (on) next.add(line);
    else next.delete(line);
    setPicked(next);
  }

  function runImport() {
    if (!file || chosen.length === 0) return;
    setImportedFrom(file.name);
    const values = form(file.data, file.name);
    values.set("picks", JSON.stringify(chosen.map((row) => [row.line, kindOf(row)])));
    startTransition(() => importAction(values));
  }

  const done = importedFrom !== null && imported.result && !importing;
  const result = imported.result;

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
          <label className="dw-button dw-button--secondary dw-button--small dw-upload" htmlFor="contacts-file">
            <Upload size={15} aria-hidden="true" />
            Choose CSV
            <input id="contacts-file" className="dw-upload__input" type="file" accept=".csv,text/csv" onChange={choose} />
          </label>
        </span>
      )}
      {readError ? <Alert tone="danger">{readError}</Alert> : null}
      {file && previewing ? <span className="dw-muted">Checking…</span> : null}
      {file && !previewing && preview.error ? <Alert tone="danger">{preview.error}</Alert> : null}
      {imported.error && !importing ? <Alert tone="danger">{imported.error}</Alert> : null}
      {done && result ? (
        <Alert tone="success">
          <span className="dw-inline">
            <span>{`Contractors ${result.contractors} · Contacts ${result.contacts} · People ${result.people} · Skipped ${result.skipped}`}</span>
            <Link href={contractorsPath}>Contractors</Link>
          </span>
        </Alert>
      ) : null}

      {file && !previewing && rows.length > 0 && !done ? (
        <>
          <div className="dw-inline">
            <button type="button" className="dw-button dw-button--secondary dw-button--small" onClick={() => setPicked(new Set(rows.filter(pickable).map((row) => row.line)))}>
              Select All
            </button>
            <button type="button" className="dw-button dw-button--quiet dw-button--small" onClick={() => setPicked(new Set())}>
              Clear
            </button>
            <button type="button" className="dw-button dw-button--small" onClick={runImport} disabled={chosen.length === 0 || importing} aria-disabled={chosen.length === 0 || importing}>
              {importing ? "Importing…" : chosen.length === 1 ? "Import 1 Contact" : `Import ${chosen.length} Contacts`}
            </button>
          </div>
          <DataTable<ContactPreviewRow>
            caption="Contacts"
            rows={rows}
            rowKey={(row) => String(row.line)}
            columns={[
              {
                key: "pick",
                header: "Pick",
                render: (row) => (
                  <input
                    type="checkbox"
                    className="dw-check"
                    aria-label={`Pick ${row.name}`}
                    checked={picked.has(row.line) && pickable(row)}
                    disabled={!pickable(row)}
                    onChange={(event) => toggle(row.line, event.target.checked)}
                  />
                ),
              },
              {
                key: "name",
                header: "Name",
                render: (row) => (
                  <>
                    <span className="dw-table__primary">{row.name}</span>
                    {row.detail ? <span className="dw-table__secondary">{row.detail}</span> : null}
                  </>
                ),
              },
              {
                key: "reach",
                header: "Phone · Email",
                render: (row) => (
                  <>
                    {row.phone ? <span className="dw-nowrap">{formatPhone(row.phone)}</span> : null}
                    {row.email ? <span className="dw-table__secondary">{row.email}</span> : null}
                  </>
                ),
              },
              {
                key: "kind",
                header: "Import As",
                render: (row) => (
                  <select
                    className="dw-select"
                    aria-label={`Import ${row.name} As`}
                    value={kindOf(row)}
                    onChange={(event) => setKinds({ ...kinds, [row.line]: event.target.value as ContactKind })}
                  >
                    <option value="contractor">Contractor</option>
                    {preview.canAddPeople ? <option value="person">Person</option> : null}
                  </select>
                ),
              },
              { key: "outcome", header: "Status", render: (row) => <Badge tone={OUTCOMES[outcomeOf(row)].tone}>{OUTCOMES[outcomeOf(row)].label}</Badge> },
            ]}
          />
        </>
      ) : null}
    </div>
  );
}
