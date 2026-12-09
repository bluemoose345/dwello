import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Building2, ChevronRight } from "lucide-react";
import { Brand } from "@/components/shell/Brand";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { signOut } from "@/app/sign-in/actions";
import { requireUser } from "@/server/auth/current-user";
import { listWorkspaces } from "@/server/auth/workspace";
import { PORTALS } from "@/server/authz/catalog";

export const metadata: Metadata = { title: "Choose a workspace" };
export const dynamic = "force-dynamic";

/**
 * Explicit workspace switching (spec 3): privileges are never merged across
 * organizations, so the person picks one organization and one portal.
 */
export default async function WorkspacesPage() {
  const user = await requireUser();
  const workspaces = await listWorkspaces(user.id);
  const entries = workspaces.flatMap((workspace) =>
    workspace.portals.map((portal) => ({ workspace, portal, href: `/o/${workspace.slug}/${PORTALS[portal].path}` })),
  );
  if (entries.length === 1 && entries[0]) redirect(entries[0].href);

  return (
    <div className="dw-auth">
      <div className="dw-auth__panel dw-auth__panel--wide">
        <Brand className="dw-brand dw-auth__brand" />
        <Card
          title="Choose a workspace"
          icon={<Building2 size={16} aria-hidden="true" />}
          labelledBy="workspaces-title"
          padded={entries.length === 0}
          footer={
            <form action={signOut}>
              <button type="submit" className="dw-button dw-button--quiet dw-button--small">
                Sign out
              </button>
            </form>
          }
        >
          {entries.length === 0 ? (
            <EmptyState title="No workspaces yet">
              Your account is not an active member of any organization. Ask your property manager for an invitation.
            </EmptyState>
          ) : (
            <div className="dw-table-wrap">
              <table className="dw-table">
                <caption className="dw-visually-hidden">Workspaces and portals you can open</caption>
                <thead>
                  <tr>
                    <th scope="col">Organization</th>
                    <th scope="col">Portal</th>
                    <th scope="col">
                      <span className="dw-visually-hidden">Open</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map(({ workspace, portal, href }) => (
                    <tr key={href}>
                      <td>
                        <span className="dw-table__primary">{workspace.name}</span>
                      </td>
                      <td>{PORTALS[portal].label}</td>
                      <td className="dw-text-right">
                        <Link href={href} className="dw-button dw-button--secondary dw-button--small">
                          Open {PORTALS[portal].label.toLowerCase()} portal
                          <ChevronRight size={14} aria-hidden="true" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
