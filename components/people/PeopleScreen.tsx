import { MailPlus, UserRound, Users } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { InviteForm } from "@/components/people/InviteForm";
import { InvitationRowActions } from "@/components/people/InvitationRowActions";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { getAuthMode } from "@/server/auth/provider";
import { canCreateInvitedAccounts } from "@/server/auth/supabase-admin";
import { notFound } from "next/navigation";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { can } from "@/server/authz/policy";
import { invitationOptions, listPendingInvitations } from "@/modules/identity/invitations";
import { listMembers, type MemberView } from "@/modules/identity/people";
import { canSendEmail } from "@/modules/email/outgoing";
import { formatPhone } from "@/server/format/phone";

const STATUS_LABELS: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = {
  active: { label: "Active", tone: "success" },
  invited: { label: "Invited", tone: "neutral" },
  suspended: { label: "Suspended", tone: "warning" },
  ended: { label: "Ended", tone: "neutral" },
};

function memberStatus(member: MemberView) {
  if (member.accountStatus !== "active") return { label: "Paused", tone: "warning" as const };
  return STATUS_LABELS[member.membershipStatus] ?? { label: member.membershipStatus, tone: "neutral" as const };
}

/** Role, plus the property it is limited to when it is limited to one. */
function accessText(roleName: string, scopeLabel: string | null): string {
  return scopeLabel ? `${roleName}, ${scopeLabel}` : roleName;
}

/** Members of the workspace, pending invitations, and the invite form. */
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
  const canEmail = mayInvite && (await canSendEmail(context.userId));
  const base = portalBase(slug, "manager");
  const newLoginsReady = canCreateInvitedAccounts();

  return (
    <>
      <PageHeader title="People" breadcrumbs={[{ label: "Dashboard", href: base }, { label: "People" }]} />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          {mayInvite && pending.length > 0 ? (
            <Card title={`Pending Invitations (${pending.length})`} icon={<MailPlus size={16} aria-hidden="true" />} padded={false}>
                <DataTable
                  caption="Pending Invitations"
                  rows={pending}
                  rowKey={(row) => row.id}
                  columns={[
                    {
                      key: "person",
                      header: "Person",
                      render: (row) => {
                        const name = row.displayName ?? row.partyName;
                        return (
                          <>
                            <span className="dw-table__primary">{name ?? row.email}</span>
                            <span className="dw-table__secondary">{[name ? row.email : null, formatPhone(row.phone)].filter(Boolean).join(" · ")}</span>
                          </>
                        );
                      },
                    },
                    {
                      key: "access",
                      header: "Role",
                      render: (row) => accessText(row.roleName, row.scopeLabel),
                    },
                    {
                      key: "expires",
                      header: "Expires",
                      render: (row) =>
                        row.expired ? (
                          <Badge tone="warning">Expired</Badge>
                        ) : (
                          <span className="dw-nowrap">{dateFormat.format(row.expiresAt)}</span>
                        ),
                    },
                    {
                      key: "actions",
                      header: "Actions",
                      render: (row) => <InvitationRowActions orgSlug={slug} invitationId={row.id} email={row.email} canEmail={canEmail} />,
                    },
                  ]}
                />
            </Card>
          ) : null}

          <Card title={`Members (${members.length})`} icon={<Users size={16} aria-hidden="true" />} padded={false}>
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
                      <Link className="dw-table__primary" href={`${base}/people/${member.membershipId}`}>
                        {member.displayName}
                      </Link>
                      <span className="dw-table__secondary">{[member.email, formatPhone(member.phone)].filter(Boolean).join(" · ")}</span>
                    </>
                  ),
                },
                {
                  key: "access",
                  header: "Role",
                  render: (member) =>
                    member.access.length === 0 ? (
                      <span className="dw-muted">None</span>
                    ) : (
                      member.access.map((access, index) => (
                        <div key={`${access.roleKey}-${index}`}>
                          {accessText(access.roleName, access.scopeLabel)}
                          {access.temporaryUntil ? ` (Until ${dateFormat.format(access.temporaryUntil)})` : ""}
                        </div>
                      ))
                    ),
                },
                {
                  key: "signin",
                  header: "Last Sign-In",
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
          <Card title="Invite" icon={<UserRound size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              {getAuthMode() === "supabase" && !newLoginsReady ? (
                <Alert tone="warning">SUPABASE_SECRET_KEY is missing.</Alert>
              ) : null}
              <InviteForm orgSlug={slug} options={options} canEmail={canEmail} />
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}
