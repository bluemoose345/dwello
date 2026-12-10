import { notFound } from "next/navigation";
import { Contact } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { ContactImport } from "@/components/contractors/ContactImport";
import { Card } from "@/components/ui/Card";
import { requirePortal } from "@/server/auth/workspace";
import { canImportContacts } from "@/modules/contractors/contact-import";

/** Administrators only: contractors and people from a Google Contacts export. */
export async function ContactImportScreen({ slug }: { slug: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!canImportContacts(context)) notFound();
  const base = portalBase(slug, "manager");
  return (
    <>
      <PageHeader
        title="Import Contacts"
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "Contractors", href: `${base}/contractors` }, { label: "Import Contacts" }]}
      />
      <Card title="Google Contacts" icon={<Contact size={16} aria-hidden="true" />}>
        <ContactImport orgSlug={slug} contractorsPath={`${base}/contractors`} />
      </Card>
    </>
  );
}
