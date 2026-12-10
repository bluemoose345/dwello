import { notFound } from "next/navigation";
import { ClipboardCheck, ListChecks } from "lucide-react";
import { ScheduleInspectionForm, TemplateArchiveButton, TemplateForm } from "@/components/inspections/InspectionForms";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { INSPECTION_TYPE_LABELS } from "@/modules/inspections/labels";
import {
  DEFAULT_CHECKLIST,
  canAddInspections,
  canManageTemplates,
  checklistText,
  inspectionLocations,
  listTemplates,
  localToday,
} from "@/modules/inspections/service";

/** Schedule an inspection from a template, at a property or unit. */
export async function ScheduleInspectionScreen({ slug, location }: { slug: string; location?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canAddInspections(context)) notFound();
  const data = await inWorkspace(context, async (tx) => ({ templates: await listTemplates(tx, context), locations: await inspectionLocations(tx, context) }));
  const base = `${portalBase(slug, "manager")}/inspections`;
  const templates = data.templates.map((template) => ({ value: template.id, label: `${template.name} · ${INSPECTION_TYPE_LABELS[template.inspectionType]}` }));
  const initialLocation = data.locations.some((option) => option.value === location) ? location! : "";

  return (
    <>
      <PageHeader
        title="Schedule Inspection"
        breadcrumbs={[{ label: "Dashboard", href: portalBase(slug, "manager") }, { label: "Inspections", href: base }, { label: "Schedule Inspection" }]}
      />
      <Card title="Inspection" icon={<ClipboardCheck size={16} aria-hidden="true" />}>
        {templates.length === 0 ? (
          <EmptyState title="No Templates" action={canManageTemplates(context) ? <ButtonLink href={`${base}/templates/new`}>Add Template</ButtonLink> : undefined} />
        ) : (
          <ScheduleInspectionForm
            orgSlug={slug}
            templates={templates}
            locations={data.locations}
            today={localToday(context.organization.timezone)}
            initial={{ templateId: templates.length === 1 ? templates[0]!.value : "", location: initialLocation }}
          />
        )}
      </Card>
    </>
  );
}

/** Add a template (prefilled with a standard checklist), or edit one. */
export async function TemplateFormScreen({ slug, templateId }: { slug: string; templateId?: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canManageTemplates(context)) notFound();
  const template = templateId ? (await inWorkspace(context, (tx) => listTemplates(tx, context, { includeArchived: true }))).find((item) => item.id === templateId) : undefined;
  if (templateId && !template) notFound();
  const base = `${portalBase(slug, "manager")}/inspections`;
  const title = template ? template.name : "Add Template";

  return (
    <>
      <PageHeader
        title={title}
        breadcrumbs={[
          { label: "Dashboard", href: portalBase(slug, "manager") },
          { label: "Inspections", href: base },
          { label: "Templates", href: `${base}?tab=templates` },
          { label: title },
        ]}
        actions={
          template ? (
            <span className="dw-inline">
              <Badge tone={template.status === "active" ? "success" : "outline"}>{template.status === "active" ? `Version ${template.version}` : "Archived"}</Badge>
              <TemplateArchiveButton orgSlug={slug} templateId={template.id} archived={template.status === "archived"} />
            </span>
          ) : undefined
        }
      />
      <Card title="Template" icon={<ListChecks size={16} aria-hidden="true" />}>
        <TemplateForm
          orgSlug={slug}
          template={template ? { id: template.id, rowVersion: template.rowVersion } : undefined}
          initial={template ? { name: template.name, inspectionType: template.inspectionType, checklist: checklistText(template.items) } : { name: "", inspectionType: "", checklist: DEFAULT_CHECKLIST }}
        />
      </Card>
    </>
  );
}
