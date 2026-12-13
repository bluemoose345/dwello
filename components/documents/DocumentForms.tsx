"use client";

import { startTransition, useActionState, useCallback, useState, type FormEvent, type ReactNode } from "react";
import {
  addDocumentVersionAction,
  createDocumentAction,
  moveDocumentAction,
  setDocumentArchivedAction,
  setDocumentSharingAction,
  type DocumentActionState,
} from "@/app/o/[orgSlug]/document-actions";
import { DocumentPicker } from "@/components/documents/DocumentPicker";
import { Alert } from "@/components/ui/Alert";
import { CheckField } from "@/components/ui/CheckField";
import { Field } from "@/components/ui/Field";
import { SelectField } from "@/components/ui/SelectField";
import { DOCUMENT_CATEGORY_LABELS } from "@/modules/documents/labels";
import { DOCUMENT_CATEGORIES } from "@/modules/documents/schema";
import type { DocumentLocation, DocumentTargetKind } from "@/modules/documents/service";

function Submit({ pending, children, pendingLabel, secondary }: { pending: boolean; children: ReactNode; pendingLabel: string; secondary?: boolean }) {
  return (
    <button type="submit" className={secondary ? "dw-button dw-button--secondary" : "dw-button"} disabled={pending} aria-disabled={pending}>
      {pending ? pendingLabel : children}
    </button>
  );
}

/** Submits without React's automatic form reset, so a chosen file survives an error. */
function useSubmit(formAction: (data: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };
}

/**
 * Uploads a new document: from the documents screen (choose where it belongs)
 * or against a record (target), which fixes the property.
 */
export function DocumentUploadForm({
  orgSlug,
  idPrefix = "document",
  target,
  locations,
  organizationWide = false,
  defaultCategory = "other",
  defaultLocation,
  shareWithOwners = true,
  shareWithTenants = false,
  compact = false,
}: {
  orgSlug: string;
  idPrefix?: string;
  target?: { kind: DocumentTargetKind; id: string };
  /** Shown as the Property choice when there is no target. */
  locations?: DocumentLocation[];
  /** Offer "None" (organization-wide) as a property choice. */
  organizationWide?: boolean;
  defaultCategory?: string;
  defaultLocation?: string;
  /** Offer sharing with the landlord / the tenant. */
  shareWithOwners?: boolean;
  shareWithTenants?: boolean;
  /** Inside a record's card: only the file button until a file is chosen. */
  compact?: boolean;
}) {
  const [state, formAction, pending] = useActionState<DocumentActionState, FormData>(createDocumentAction, {});
  return <UploadFields key={state.done ?? 0} {...{ orgSlug, idPrefix, target, locations, organizationWide, defaultCategory, defaultLocation, shareWithOwners, shareWithTenants, compact, state, formAction, pending }} />;
}

function UploadFields({
  orgSlug,
  idPrefix,
  target,
  locations,
  organizationWide,
  defaultCategory,
  defaultLocation,
  shareWithOwners,
  shareWithTenants,
  compact,
  state,
  formAction,
  pending,
}: {
  orgSlug: string;
  idPrefix: string;
  target?: { kind: DocumentTargetKind; id: string };
  locations?: DocumentLocation[];
  organizationWide: boolean;
  defaultCategory: string;
  defaultLocation?: string;
  shareWithOwners: boolean;
  shareWithTenants: boolean;
  compact: boolean;
  state: DocumentActionState;
  formAction: (data: FormData) => void;
  pending: boolean;
}) {
  const onSubmit = useSubmit(formAction);
  const [chosen, setChosen] = useState(false);
  const onFileChange = useCallback((file: File | null) => setChosen(file !== null), []);
  const values = state.values;
  const open = !compact || chosen;
  const [location, setLocation] = useState(values?.location ?? defaultLocation ?? (organizationWide ? "" : (locations?.[0]?.value ?? "")));
  // From the documents screen, the tenant choice names the household of the chosen unit, and only exists when there is one.
  const household = locations ? (locations.find((option) => option.value === location)?.household ?? null) : null;
  const offerTenants = shareWithTenants && (!locations || household !== null);
  return (
    <form className="dw-stack" onSubmit={onSubmit}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {target ? (
        <>
          <input type="hidden" name="targetKind" value={target.kind} />
          <input type="hidden" name="targetId" value={target.id} />
        </>
      ) : null}
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <DocumentPicker id={`${idPrefix}-file`} label={compact ? null : "File"} onFileChange={onFileChange} />
      {open ? (
        <>
          <div className="dw-form-grid">
            <Field id={`${idPrefix}-title`} name="title" label="Title" maxLength={160} defaultValue={values?.title} />
            <SelectField id={`${idPrefix}-category`} name="category" label="Category" defaultValue={values?.category ?? defaultCategory}>
              {DOCUMENT_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {DOCUMENT_CATEGORY_LABELS[category]}
                </option>
              ))}
            </SelectField>
            {locations ? (
              <SelectField id={`${idPrefix}-location`} name="location" label="Property" value={location} onChange={(event) => setLocation(event.target.value)}>
                {organizationWide ? <option value="">None</option> : null}
                {locations.map((location) => (
                  <option key={location.value} value={location.value}>
                    {location.label}
                  </option>
                ))}
              </SelectField>
            ) : null}
          </div>
          {shareWithOwners || offerTenants ? (
            <div className="dw-inline">
              {shareWithOwners ? <CheckField id={`${idPrefix}-owners`} name="shareWithOwners" label="Share With Landlord" defaultChecked={values?.shareWithOwners === "on"} /> : null}
              {offerTenants ? (
                <CheckField
                  key={location}
                  id={`${idPrefix}-tenants`}
                  name="shareWithTenants"
                  label={household ? `Share With ${household}` : "Share With Tenant"}
                  defaultChecked={values?.shareWithTenants === "on" && values.location === location}
                />
              ) : null}
            </div>
          ) : null}
          <div className="dw-inline">
            <Submit pending={pending} pendingLabel="Uploading…" secondary={Boolean(target)}>
              Upload
            </Submit>
          </div>
        </>
      ) : null}
    </form>
  );
}

/** Uploads the next version of a document. */
export function NewVersionForm({ orgSlug, documentId, rowVersion }: { orgSlug: string; documentId: string; rowVersion: number }) {
  const [state, formAction, pending] = useActionState<DocumentActionState, FormData>(addDocumentVersionAction, {});
  const onSubmit = useSubmit(formAction);
  return (
    <form className="dw-stack" onSubmit={onSubmit} key={state.done ?? 0}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="documentId" value={documentId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <DocumentPicker id="version-file" />
      <Field id="version-note" name="note" label="Note" maxLength={500} defaultValue={state.values?.note} />
      <div className="dw-inline">
        <Submit pending={pending} pendingLabel="Uploading…" secondary>
          Upload Version
        </Submit>
      </div>
    </form>
  );
}

/** Share or stop sharing with the landlord or the tenant. */
export function SharingButton({ orgSlug, documentId, audience, shared }: { orgSlug: string; documentId: string; audience: "owners" | "tenants"; shared: boolean }) {
  const [state, formAction, pending] = useActionState<DocumentActionState, FormData>(setDocumentSharingAction, {});
  return (
    <form action={formAction} className="dw-stack-sm">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="documentId" value={documentId} />
      <input type="hidden" name="audience" value={audience} />
      <input type="hidden" name="shared" value={shared ? "false" : "true"} />
      <button type="submit" className="dw-button dw-button--secondary dw-button--small" disabled={pending} aria-disabled={pending}>
        {shared ? "Stop Sharing" : "Share"}
      </button>
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
    </form>
  );
}

/** Files a document under another property or unit. */
export function MoveDocumentForm({
  orgSlug,
  documentId,
  rowVersion,
  current,
  locations,
  organizationWide,
}: {
  orgSlug: string;
  documentId: string;
  rowVersion: number;
  /** The document's place now: "u:<unit id>", "p:<property id>" or "". */
  current: string;
  locations: DocumentLocation[];
  organizationWide: boolean;
}) {
  const [state, formAction, pending] = useActionState<DocumentActionState, FormData>(moveDocumentAction, {});
  const onSubmit = useSubmit(formAction);
  return (
    <form className="dw-stack" onSubmit={onSubmit} key={state.done ?? 0}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="documentId" value={documentId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <SelectField id="move-location" name="location" label="Property" defaultValue={state.values?.location ?? current}>
        {organizationWide ? <option value="">None</option> : null}
        {locations.map((location) => (
          <option key={location.value} value={location.value}>
            {location.label}
          </option>
        ))}
      </SelectField>
      <div className="dw-inline">
        <Submit pending={pending} pendingLabel="Moving…" secondary>
          Move
        </Submit>
      </div>
    </form>
  );
}

/** Archive or restore a document. */
export function ArchiveDocumentButton({ orgSlug, documentId, rowVersion, archived }: { orgSlug: string; documentId: string; rowVersion: number; archived: boolean }) {
  const [state, formAction, pending] = useActionState<DocumentActionState, FormData>(setDocumentArchivedAction, {});
  return (
    <form action={formAction} className="dw-inline">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="documentId" value={documentId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <input type="hidden" name="archived" value={archived ? "false" : "true"} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <button type="submit" className="dw-button dw-button--secondary" disabled={pending} aria-disabled={pending}>
        {archived ? "Restore" : "Archive"}
      </button>
    </form>
  );
}
