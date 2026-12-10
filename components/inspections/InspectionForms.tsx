"use client";

import { Fragment, startTransition, useActionState, useState, type FormEvent } from "react";
import {
  addResultPhotosAction,
  cancelInspectionAction,
  findingRequestAction,
  respondInspectionAction,
  saveResultsAction,
  saveTemplateAction,
  scheduleInspectionAction,
  templateArchiveAction,
  type InspectionActionState,
} from "@/app/o/[orgSlug]/inspection-actions";
import { Alert } from "@/components/ui/Alert";
import { Card } from "@/components/ui/Card";
import { Field } from "@/components/ui/Field";
import { PhotoUploadForm } from "@/components/ui/PhotoUploadForm";
import { SelectField } from "@/components/ui/SelectField";
import { TextAreaField } from "@/components/ui/TextAreaField";
import { CONDITION_LABELS, INSPECTION_TYPE_LABELS, OVERALL_LABELS } from "@/modules/inspections/labels";
import { CATEGORY_LABELS, PRIORITY_LABELS } from "@/modules/maintenance/labels";

type Option = { value: string; label: string };

const value = (state: InspectionActionState, name: string) => state.values?.[name];
/** A new key after each success empties the form; after an error it keeps what was typed. */
const formKey = (state: InspectionActionState) => (state.error ? JSON.stringify(state.values ?? {}) : String(state.done ?? 0));

function Submit({ pending, label, pendingLabel, variant = "primary", name, value: submitValue }: { pending: boolean; label: string; pendingLabel: string; variant?: "primary" | "secondary" | "danger"; name?: string; value?: string }) {
  const className = variant === "primary" ? "dw-button" : `dw-button dw-button--${variant}`;
  return (
    <button type="submit" className={className} disabled={pending} aria-disabled={pending} name={name} value={submitValue}>
      {pending ? pendingLabel : label}
    </button>
  );
}

function ErrorText({ state }: { state: InspectionActionState }) {
  return state.error ? (
    <span role="alert" className="dw-small">
      {state.error}
    </span>
  ) : null;
}

export function TemplateForm({ orgSlug, template, initial }: { orgSlug: string; template?: { id: string; rowVersion: number }; initial: { name: string; inspectionType: string; checklist: string } }) {
  const [state, action, pending] = useActionState<InspectionActionState, FormData>(saveTemplateAction, {});
  return (
    <form action={action} className="dw-stack" key={formKey(state)}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {template ? (
        <>
          <input type="hidden" name="templateId" value={template.id} />
          <input type="hidden" name="rowVersion" value={template.rowVersion} />
        </>
      ) : null}
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <Field id="template-name" name="name" label="Name" defaultValue={value(state, "name") ?? initial.name} maxLength={120} required autoComplete="off" />
        <SelectField id="template-type" name="inspectionType" label="Type" defaultValue={value(state, "inspectionType") ?? initial.inspectionType} required>
          <option value="">Select…</option>
          {Object.entries(INSPECTION_TYPE_LABELS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
      </div>
      <TextAreaField id="template-checklist" name="checklist" label="Checklist" defaultValue={value(state, "checklist") ?? initial.checklist} maxLength={20000} rows={18} required />
      <div className="dw-inline">
        <Submit pending={pending} label={template ? "Save" : "Add Template"} pendingLabel="Saving…" />
      </div>
    </form>
  );
}

export function TemplateArchiveButton({ orgSlug, templateId, archived }: { orgSlug: string; templateId: string; archived: boolean }) {
  const [state, action, pending] = useActionState<InspectionActionState, FormData>(templateArchiveAction, {});
  return (
    <form action={action} className="dw-inline">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="templateId" value={templateId} />
      <Submit pending={pending} label={archived ? "Restore" : "Archive"} pendingLabel="Saving…" variant="secondary" name="change" value={archived ? "restore" : "archive"} />
      <ErrorText state={state} />
    </form>
  );
}

export function ScheduleInspectionForm({ orgSlug, templates, locations, today, initial }: { orgSlug: string; templates: Option[]; locations: Option[]; today: string; initial: { templateId: string; location: string } }) {
  const [state, action, pending] = useActionState<InspectionActionState, FormData>(scheduleInspectionAction, {});
  return (
    <form action={action} className="dw-stack" key={formKey(state)}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid">
        <SelectField id="inspection-template" name="templateId" label="Template" defaultValue={value(state, "templateId") ?? initial.templateId} required>
          <option value="">Select…</option>
          {templates.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </SelectField>
        <SelectField id="inspection-location" name="location" label="Location" defaultValue={value(state, "location") ?? initial.location} required>
          <option value="">Select…</option>
          {locations.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </SelectField>
        <Field id="inspection-date" name="scheduledOn" label="Date" type="date" defaultValue={value(state, "scheduledOn") ?? today} required />
      </div>
      <div className="dw-inline">
        <Submit pending={pending} label="Schedule Inspection" pendingLabel="Scheduling…" />
      </div>
    </form>
  );
}

export interface ResultLine {
  id: string;
  section: string | null;
  label: string;
  result: string;
  condition: string;
  note: string;
  action: string;
  dueOn: string;
}

/** Every checklist item by section; Save keeps going, Complete Inspection finishes it. */
export function ResultsForm({ orgSlug, inspectionId, rowVersion, lines }: { orgSlug: string; inspectionId: string; rowVersion: number; lines: ResultLine[] }) {
  const [state, action, pending] = useActionState<InspectionActionState, FormData>(saveResultsAction, {});
  const [values, setValues] = useState<Record<string, ResultLine>>(() => Object.fromEntries(lines.map((line) => [line.id, line])));
  const [overall, setOverall] = useState("");
  const [summary, setSummary] = useState("");
  const update = (id: string, field: keyof ResultLine, next: string) => setValues((current) => ({ ...current, [id]: { ...current[id]!, [field]: next } }));
  const sections: { name: string | null; lines: ResultLine[] }[] = [];
  for (const line of lines) {
    const last = sections.at(-1);
    if (last && last.name === line.section) last.lines.push(line);
    else sections.push({ name: line.section, lines: [line] });
  }

  // Submitting by hand skips React's form reset, which would put controlled selects back to their first option.
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    startTransition(() => action(data));
  };

  return (
    <form onSubmit={submit} className="dw-stack">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="inspectionId" value={inspectionId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      {sections.map((section, index) => (
        <Card key={`${section.name ?? ""}-${index}`} title={section.name ?? "Checklist"} padded={false}>
          <div className="dw-table-wrap">
            <table className="dw-table dw-table--checklist dw-lines">
              <caption className="dw-visually-hidden">{section.name ?? "Checklist"}</caption>
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Result</th>
                  <th scope="col">Condition</th>
                  <th scope="col">Note</th>
                </tr>
              </thead>
              <tbody>
                {section.lines.map((line) => {
                  const current = values[line.id]!;
                  return (
                    <Fragment key={line.id}>
                      <tr>
                        <th scope="row" className="dw-table__text">
                          {line.label}
                          <input type="hidden" name="line" value={line.id} />
                        </th>
                        <td className="dw-lines__kind">
                          <select
                            name={`result:${line.id}`}
                            className="dw-select"
                            aria-label={`${line.label} Result`}
                            value={current.result}
                            onChange={(event) => update(line.id, "result", event.target.value)}
                          >
                            <option value="pending">Select…</option>
                            <option value="pass">Pass</option>
                            <option value="issue">Issue</option>
                            <option value="na">N/A</option>
                          </select>
                        </td>
                        <td className="dw-lines__kind">
                          <select
                            name={`condition:${line.id}`}
                            className="dw-select"
                            aria-label={`${line.label} Condition`}
                            value={current.condition}
                            onChange={(event) => update(line.id, "condition", event.target.value)}
                          >
                            <option value="">Select…</option>
                            {Object.entries(CONDITION_LABELS).map(([key, text]) => (
                              <option key={key} value={key}>
                                {text}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="dw-lines__description">
                          <input
                            name={`note:${line.id}`}
                            className="dw-input"
                            aria-label={`${line.label} Note`}
                            maxLength={2000}
                            autoComplete="off"
                            value={current.note}
                            onChange={(event) => update(line.id, "note", event.target.value)}
                          />
                        </td>
                      </tr>
                      {current.result === "issue" ? (
                        <tr className="dw-lines__follow-up">
                          <td />
                          <td colSpan={2}>
                            <input
                              name={`action:${line.id}`}
                              className="dw-input"
                              aria-label={`${line.label} Action`}
                              placeholder="Action"
                              maxLength={2000}
                              autoComplete="off"
                              value={current.action}
                              onChange={(event) => update(line.id, "action", event.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              name={`dueOn:${line.id}`}
                              type="date"
                              className="dw-input"
                              aria-label={`${line.label} Deadline`}
                              value={current.dueOn}
                              onChange={(event) => update(line.id, "dueOn", event.target.value)}
                            />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ))}
      <Card title="Summary">
        <div className="dw-stack">
          <SelectField id="inspection-overall" name="overallCondition" label="Overall Condition" value={overall} onChange={(event) => setOverall(event.target.value)}>
            <option value="">Select…</option>
            {Object.entries(OVERALL_LABELS).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </SelectField>
          <TextAreaField id="inspection-summary" name="summary" label="Summary" maxLength={4000} rows={3} value={summary} onChange={(event) => setSummary(event.target.value)} />
          <div className="dw-inline">
            <Submit pending={pending} label="Save" pendingLabel="Saving…" variant="secondary" />
            <Submit pending={pending} label="Complete Inspection" pendingLabel="Saving…" name="intent" value="complete" />
          </div>
        </div>
      </Card>
    </form>
  );
}

export function CancelInspectionButton({ orgSlug, inspectionId, rowVersion }: { orgSlug: string; inspectionId: string; rowVersion: number }) {
  const [state, action, pending] = useActionState<InspectionActionState, FormData>(cancelInspectionAction, {});
  return (
    <form action={action} className="dw-inline">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="inspectionId" value={inspectionId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <Submit pending={pending} label="Cancel Inspection" pendingLabel="Cancelling…" variant="secondary" />
      <ErrorText state={state} />
    </form>
  );
}

export function FindingRequestForm({ orgSlug, resultId, label, category }: { orgSlug: string; resultId: string; label: string; category: string }) {
  const [state, action, pending] = useActionState<InspectionActionState, FormData>(findingRequestAction, {});
  return (
    <form action={action} className="dw-stack" key={formKey(state)}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="resultId" value={resultId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <div className="dw-form-grid dw-form-grid--3">
        <Field id={`finding-title-${resultId}`} name="title" label="Title" defaultValue={value(state, "title") ?? label} maxLength={120} required autoComplete="off" />
        <SelectField id={`finding-category-${resultId}`} name="category" label="Category" defaultValue={value(state, "category") ?? category} required>
          <option value="">Select…</option>
          {Object.entries(CATEGORY_LABELS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
        <SelectField id={`finding-priority-${resultId}`} name="priority" label="Priority" defaultValue={value(state, "priority") ?? "normal"}>
          {Object.entries(PRIORITY_LABELS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="dw-inline">
        <Submit pending={pending} label="Create Request" pendingLabel="Creating…" variant="secondary" />
      </div>
    </form>
  );
}

export function ResponseForm({ orgSlug, inspectionId }: { orgSlug: string; inspectionId: string }) {
  const [state, action, pending] = useActionState<InspectionActionState, FormData>(respondInspectionAction, {});
  return (
    <form action={action} className="dw-stack" key={formKey(state)}>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="inspectionId" value={inspectionId} />
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <SelectField id="inspection-response" name="response" label="Response" defaultValue={value(state, "response") ?? ""} required>
        <option value="">Select…</option>
        <option value="agreed">Agree</option>
        <option value="disagreed">Disagree</option>
      </SelectField>
      <TextAreaField id="inspection-comment" name="comment" label="Comment" defaultValue={value(state, "comment")} maxLength={2000} rows={3} />
      <div className="dw-inline">
        <Submit pending={pending} label="Send" pendingLabel="Sending…" />
      </div>
    </form>
  );
}

/** Photos for one checklist item, chosen from the list. */
export function ResultPhotosForm({ orgSlug, items }: { orgSlug: string; items: Option[] }) {
  return (
    <PhotoUploadForm id="result-photos" action={addResultPhotosAction} fields={{ orgSlug }}>
      <SelectField id="photo-item" name="resultId" label="Item" defaultValue={items[0]?.value} required>
        {items.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </SelectField>
    </PhotoUploadForm>
  );
}
