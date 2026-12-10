import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, Camera, ClipboardCheck, Files, MessageSquare } from "lucide-react";
import { CancelInspectionButton, FindingRequestForm, ResponseForm, ResultPhotosForm, ResultsForm } from "@/components/inspections/InspectionForms";
import { PhotoGrid } from "@/components/maintenance/PhotoGrid";
import { dayIn, inspectionPlace } from "@/components/inspections/InspectionsScreen";
import { formatDay } from "@/components/maintenance/WorkOrderTable";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Disclosure } from "@/components/ui/Disclosure";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { DocumentsCard } from "@/components/documents/DocumentsCard";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { listDocuments, staffOn } from "@/modules/documents/service";
import {
  CONDITION_LABELS,
  INSPECTION_STATUS_LABELS,
  INSPECTION_STATUS_TONES,
  INSPECTION_TYPE_LABELS,
  OVERALL_LABELS,
  RESPONSE_LABELS,
  RESPONSE_TONES,
  RESULT_LABELS,
  RESULT_TONES,
} from "@/modules/inspections/labels";
import { canViewInspections, getInspection, type InspectionPortal, type ResultView } from "@/modules/inspections/service";

function sections(results: ResultView[]): { name: string | null; lines: ResultView[] }[] {
  const out: { name: string | null; lines: ResultView[] }[] = [];
  for (const line of results) {
    const last = out.at(-1);
    if (last && last.name === line.section) last.lines.push(line);
    else out.push({ name: line.section, lines: [line] });
  }
  return out;
}

function ResultBadge({ result, condition }: { result: ResultView["result"]; condition: ResultView["condition"] }) {
  return (
    <span className="dw-inline">
      <Badge tone={RESULT_TONES[result]}>{RESULT_LABELS[result]}</Badge>
      {condition ? <span>{CONDITION_LABELS[condition]}</span> : null}
    </span>
  );
}

/** One inspection: details, the checklist (editable while open), issues and the tenant's answer. */
export async function InspectionDetailScreen({ slug, portal, inspectionId }: { slug: string; portal: InspectionPortal; inspectionId: string }) {
  const { context } = await requirePortal(slug, portal);
  if (!canViewInspections(context, portal)) notFound();
  const data = await inWorkspace(context, async (tx) => {
    const inspection = await getInspection(tx, context, portal, inspectionId);
    if (!inspection) return null;
    const viewer = portal === "manager" ? "staff" : portal === "landlord" ? "owners" : "tenants";
    return { inspection, documents: await listDocuments(tx, context, { viewer, target: { kind: "inspection", id: inspection.id } }) };
  });
  if (!data) notFound();
  const { inspection, documents } = data;

  const base = portalBase(slug, portal);
  const path = `${base}/inspections`;
  const timezone = context.organization.timezone;
  const open = inspection.status === "scheduled" || inspection.status === "in_progress";
  const editing = inspection.canManage && open;
  const compare = inspection.moveInReference !== null;
  const issues = inspection.results.filter((line) => line.result === "issue");
  const staff = portal === "manager";
  const itemName = (line: ResultView) => (line.section ? `${line.section} · ${line.label}` : line.label);
  const photographed = inspection.results.filter((line) => line.photos.length > 0);
  const photoCount = photographed.reduce((sum, line) => sum + line.photos.length, 0);

  return (
    <>
      <PageHeader
        title={inspection.name}
        breadcrumbs={[{ label: portal === "tenant" ? "My Home" : "Dashboard", href: base }, { label: "Inspections", href: path }, { label: inspection.reference }]}
        actions={
          <span className="dw-inline">
            <Badge tone={INSPECTION_STATUS_TONES[inspection.status]}>{INSPECTION_STATUS_LABELS[inspection.status]}</Badge>
            {editing ? <CancelInspectionButton orgSlug={slug} inspectionId={inspection.id} rowVersion={inspection.rowVersion} /> : null}
          </span>
        }
      />
      <Card title="Details" icon={<ClipboardCheck size={16} aria-hidden="true" />}>
        <dl className="dw-details">
          <div>
            <dt>Reference</dt>
            <dd>{inspection.reference}</dd>
          </div>
          <div>
            <dt>Location</dt>
            <dd>{inspectionPlace(inspection)}</dd>
          </div>
          <div>
            <dt>Type</dt>
            <dd>{INSPECTION_TYPE_LABELS[inspection.inspectionType]}</dd>
          </div>
          <div>
            <dt>Date</dt>
            <dd>{formatDay(inspection.scheduledOn)}</dd>
          </div>
          {inspection.inspectorName ? (
            <div>
              <dt>Inspector</dt>
              <dd>{inspection.inspectorName}</dd>
            </div>
          ) : null}
          {inspection.completedAt ? (
            <div>
              <dt>Completed</dt>
              <dd>{dayIn(inspection.completedAt, timezone)}</dd>
            </div>
          ) : null}
          {inspection.overallCondition ? (
            <div>
              <dt>Overall Condition</dt>
              <dd>{OVERALL_LABELS[inspection.overallCondition]}</dd>
            </div>
          ) : null}
          {compare ? (
            <div>
              <dt>Move-In</dt>
              <dd>{inspection.moveInReference}</dd>
            </div>
          ) : null}
        </dl>
        {inspection.summary ? <div className="dw-text-block dw-mt-3">{inspection.summary}</div> : null}
      </Card>

      {editing ? (
        <Card title={`Photos (${photoCount})`} icon={<Camera size={16} aria-hidden="true" />}>
          <div className="dw-stack">
            {photographed.map((line) => (
              <div key={line.id} className="dw-stack-sm">
                <span className="dw-field__label">{itemName(line)}</span>
                <PhotoGrid photos={line.photos} orgSlug={slug} />
              </div>
            ))}
            <ResultPhotosForm orgSlug={slug} items={inspection.results.map((line) => ({ value: line.id, label: itemName(line) }))} />
          </div>
        </Card>
      ) : null}

      {editing ? (
        <ResultsForm
          orgSlug={slug}
          inspectionId={inspection.id}
          rowVersion={inspection.rowVersion}
          lines={inspection.results.map((line) => ({
            id: line.id,
            section: line.section,
            label: line.label,
            result: line.result,
            condition: line.condition ?? "",
            note: line.note ?? "",
            action: line.action ?? "",
            dueOn: line.dueOn ?? "",
          }))}
        />
      ) : (
        sections(inspection.results).map((section, index) => (
          <Card key={`${section.name ?? ""}-${index}`} title={section.name ?? "Checklist"} padded={false}>
            <div className="dw-table-wrap">
              <table className="dw-table dw-table--checklist">
                <caption className="dw-visually-hidden">{section.name ?? "Checklist"}</caption>
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">Result</th>
                    <th scope="col">Note</th>
                    {compare ? <th scope="col">Move-In</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {section.lines.map((line) => (
                    <tr key={line.id}>
                      <th scope="row" className="dw-table__text">
                        {line.label}
                      </th>
                      <td>
                        <ResultBadge result={line.result} condition={line.condition} />
                      </td>
                      <td>
                        <div className="dw-stack-sm">
                          <span className="dw-table__text">{line.note ?? (line.photos.length > 0 ? null : "–")}</span>
                          {line.photos.length > 0 ? <PhotoGrid photos={line.photos} orgSlug={slug} /> : null}
                        </div>
                      </td>
                      {compare ? (
                        <td>
                          {line.moveIn ? (
                            <div>
                              <ResultBadge result={line.moveIn.result} condition={line.moveIn.condition} />
                              {line.moveIn.note ? <span className="dw-table__secondary">{line.moveIn.note}</span> : null}
                              {line.moveIn.photos.length > 0 ? <PhotoGrid photos={line.moveIn.photos} orgSlug={slug} /> : null}
                            </div>
                          ) : (
                            "–"
                          )}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ))
      )}

      {staff && !editing && issues.length > 0 ? (
        <Card title={`Issues (${issues.length})`} icon={<AlertTriangle size={16} aria-hidden="true" />}>
          <ul className="dw-list">
            {issues.map((line) => (
              <li key={line.id} className="dw-stack-sm">
                <div className="dw-between">
                  <div>
                    <strong>{itemName(line)}</strong>
                    {line.action ? <span className="dw-table__secondary">{line.action}</span> : null}
                  </div>
                  <span className="dw-inline">
                    {line.dueOn ? <span className="dw-nowrap">{formatDay(line.dueOn)}</span> : null}
                    {line.request ? <Link href={`${base}/requests/${line.request.id}`}>{line.request.reference}</Link> : null}
                  </span>
                </div>
                {!line.request && inspection.canManage && inspection.status === "completed" ? (
                  <Disclosure label="Create Request">
                    <FindingRequestForm orgSlug={slug} resultId={line.id} label={line.label} category="other" />
                  </Disclosure>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {inspection.status === "completed" && inspection.forHousehold && (portal !== "landlord" || inspection.tenantResponse) ? (
        <Card title="Tenant Response" icon={<MessageSquare size={16} aria-hidden="true" />}>
          {inspection.canRespond ? (
            <ResponseForm orgSlug={slug} inspectionId={inspection.id} />
          ) : inspection.tenantResponse ? (
            <div className="dw-stack-sm">
              <span className="dw-inline">
                <Badge tone={RESPONSE_TONES[inspection.tenantResponse]}>{RESPONSE_LABELS[inspection.tenantResponse]}</Badge>
                <span className="dw-small">{dayIn(inspection.respondedAt, timezone)}</span>
              </span>
              {inspection.tenantComment ? <div className="dw-text-block">{inspection.tenantComment}</div> : null}
            </div>
          ) : (
            <Badge tone="outline">Awaiting</Badge>
          )}
        </Card>
      ) : null}

      {staff ? (
        <DocumentsCard
          orgSlug={slug}
          items={documents}
          target={{ kind: "inspection", id: inspection.id }}
          canUpload={staffOn(context, "document.manage", inspection.propertyId)}
          defaultCategory="inspection"
          shareWithTenants={inspection.forHousehold}
          timezone={timezone}
        />
      ) : documents.length > 0 ? (
        <Card title={`Documents (${documents.length})`} icon={<Files size={16} aria-hidden="true" />}>
          <DocumentTable orgSlug={slug} items={documents} showProperty={false} timezone={timezone} />
        </Card>
      ) : null}
    </>
  );
}
