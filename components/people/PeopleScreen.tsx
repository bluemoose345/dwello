import { MailPlus, UserRound, Users } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { InviteForm } from "@/components/people/InviteForm";
import { InvitationRowActions } from "@/components/people/InvitationRowActions";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { getAuthMode } from "@/server/auth/provider";
import { canCreateInvitedAccounts } from "@/server/auth/supabase-admin";
import { notFound } from "next/navigation";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { can } from "@/server/authz/policy";
import { invitationOptions, listPendingInvitations } from "@/modules/identity/invitations";
import { listMembers, type MemberView } from "@/modules/identity/people";

const STATUS_LABELS: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = {
  active: { label: "Active", tone: "success" },
  invited: { label: "Invited", tone: "neutral" },
  suspended: { label: "Suspended", tone: "warning" },
  ended: { label: "Ended", tone: "neutral" },
};

function memberStatus(member: MemberView) {
  if (member.accountStatus !== "active") return { label: "Account paused", tone: "warning" as const };
  return STATUS_LABELS[member.membershipStatus] ?? { label: member.membershipStatus, tone: "neutral" as const };
}

/** Members of the workspace, invitations waiting to be accepted, and the invite form. */
export async function PeopleScreen({ slug }: { slug: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!can(context, "membership.view")) notFound();
  const mayInvite = can(context, "membership.invite");
  const timezone = context.organization.timezone;
  const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: timezone });

  const { members, pending, options } = await inWorkspace(context, async (tx) => ({
    members: await listMembers(tx, context),
    pending: mayInvite ? await listPendingInvitations(tx, context) : [],
    options: mayInvite ? await invitationOptions(tx, context) : null,
  }));
  const base = portalBase(slug, "manager");
  const newLoginsReady = canCreateInvitedAccounts();

  return (
    <>
      <PageHeader
        title="People"
        subtitle="Who can sign in to this workspace, what they can see, and invitations waiting to be accepted."
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "People" }]}
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          {mayInvite ? (
            <Card
              title={`${pending.length} waiting to be accepted`}
              icon={<MailPlus size={16} aria-hidden="true" />}
              padded={pending.length === 0}
            >
              {pending.length === 0 ? (
                <EmptyState title="No invitations waiting">New invitations appear here until they are accepted.</EmptyState>
              ) : (
                <DataTable
                  caption="Invitations waiting to be accepted"
                  rows={pending}
                  rowKey={(row) => row.id}
                  columns={[
                    {
                      key: "person",
                      header: "Person",
                      render: (row) => (
                        <>
                          <span className="dw-table__primary">{row.displayName ?? row.partyName ?? row.email}</span>
                          <span className="dw-table__secondary">{row.email}</span>
                        </>
                      ),
                    },
                    {
                      key: "access",
                      header: "Access",
                      render: (row) => (
                        <>
                          <span className="dw-table__primary">{row.roleName}</span>
                          <span className="dw-table__secondary">
                            {row.partyName ? `${row.scopeLabel} (${row.partyName})` : row.scopeLabel}
                          </span>
                        </>
                      ),
                    },
                    {
                      key: "expires",
                      header: "Link",
                      render: (row) =>
                        row.expired ? (
                          <Badge tone="warning">Expired</Badge>
                        ) : (
                          <span className="dw-nowrap">Until {dateFormat.format(row.expiresAt)}</span>
                        ),
                    },
                    {
                      key: "actions",
                      header: "Actions",
                      render: (row) => <InvitationRowActions orgSlug={slug} invitationId={row.id} email={row.email} />,
                    },
                  ]}
                />
              )}
            </Card>
          ) : null}

          <Card title={`${members.length} ${members.length === 1 ? "member" : "members"}`} icon={<Users size={16} aria-hidden="true" />} padded={false}>
            <DataTable
              caption="Members"
              rows={members}
              rowKey={(member) => member.membershipId}
              columns={[
                {
                  key: "name",
                  header: "Name",
                  render: (member) => (
                    <>
                      <span className="dw-table__primary">
                        {member.displayName}
                        {member.isYou ? " (you)" : ""}
                      </span>
                      <span className="dw-table__secondary">{member.email}</span>
                    </>
                  ),
                },
                {
                  key: "access",
                  header: "Access",
                  render: (member) =>
                    member.access.length === 0 ? (
                      <span className="dw-muted">No access right now</span>
                    ) : (
                      member.access.map((access, index) => (
                        <span key={`${access.roleKey}-${index}`} className="dw-table__secondary">
                          <strong>{access.roleName}</strong>: {access.scopeLabel}
                          {access.temporaryUntil ? `, until ${dateFormat.format(access.temporaryUntil)}` : ""}
                        </span>
                      ))
                    ),
                },
                {
                  key: "signin",
                  header: "Last sign-in",
                  render: (member) => (
                    <span className="dw-nowrap">{member.lastSignInAt ? dateFormat.format(member.lastSignInAt) : "Never"}</span>
                  ),
                },
                {
                  key: "status",
                  header: "Status",
                  render: (member) => {
                    const status = memberStatus(member);
                    return <Badge tone={status.tone}>{status.label}</Badge>;
                  },
                },
              ]}
            />
          </Card>
        </div>

        {mayInvite && options ? (
          <Card title="Invite someone" icon={<UserRound size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <p className="dw-mt-0 dw-mb-0 dw-small">
                Dwello creates a private link for you to send yourself. It never emails anyone.
              </p>
              {getAuthMode() === "supabase" && !newLoginsReady ? (
                <Alert tone="warning" title="One setup step left.">
                  People who are new to Dwello can’t accept yet: the site needs its Supabase secret key
                  (SUPABASE_SECRET_KEY in Vercel). People who already have a Dwello login can accept now.
                </Alert>
              ) : null}
              <InviteForm orgSlug={slug} options={options} />
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}
