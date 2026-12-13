import { KeyRound, UserRound } from "lucide-react";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { AddAccessForm, MemberDetailsForm, MemberStatusButton, RemoveAccessButton } from "@/components/people/MemberControls";
import { CancelEmailChangeButton, ChangeEmailForm } from "@/components/account/EmailChangeForms";
import { Disclosure } from "@/components/ui/Disclosure";
import { cancelMemberEmailChangeAction, changeMemberEmailAction } from "@/app/o/[orgSlug]/manager/people/actions";
import { canSendEmailChangeLinks } from "@/app/account/email-link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { inWorkspace, requirePortal } from "@/server/auth/workspace";
import { can } from "@/server/authz/policy";
import { getMemberDetail } from "@/modules/identity/members";
import { formatPhone } from "@/server/format/phone";

const STATUS: Record<string, { label: string; tone: "success" | "warning" | "neutral" }> = {
  active: { label: "Active", tone: "success" },
  invited: { label: "Invited", tone: "neutral" },
  suspended: { label: "Suspended", tone: "warning" },
  ended: { label: "Ended", tone: "neutral" },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One member: their access, adding and removing roles, their contact details, and suspending. */
export async function MemberScreen({ slug, membershipId }: { slug: string; membershipId: string }) {
  const { context } = await requirePortal(slug, "manager");
  if (!can(context, "membership.view") || !UUID.test(membershipId)) notFound();
  const member = await inWorkspace(context, (tx) => getMemberDetail(tx, context, membershipId));
  if (!member) notFound();

  const base = portalBase(slug, "manager");
  const hidden = { orgSlug: slug, membershipId: member.membershipId };
  const timezone = context.organization.timezone;
  const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: timezone });
  const status = member.accountStatus !== "active" ? { label: "Paused", tone: "warning" as const } : (STATUS[member.membershipStatus] ?? { label: member.membershipStatus, tone: "neutral" as const });

  return (
    <>
      <PageHeader
        title={member.displayName}
        breadcrumbs={[{ label: "Dashboard", href: base }, { label: "People", href: `${base}/people` }]}
        actions={<Badge tone={status.tone}>{status.label}</Badge>}
      />
      <div className="dw-grid dw-grid--main-aside">
        <div className="dw-stack">
          <Card title="Access" icon={<KeyRound size={16} aria-hidden="true" />}>
            {member.grants.length > 0 ? (
              <ul className="dw-list">
                {member.grants.map((grant) => {
                  const text = grant.scopeLabel ? `${grant.roleName}, ${grant.scopeLabel}` : grant.roleName;
                  return (
                    <li key={grant.assignmentId} className="dw-between">
                      <span>
                        {text}
                        {grant.temporaryUntil ? ` (Until ${dateFormat.format(grant.temporaryUntil)})` : ""}
                      </span>
                      {grant.canRemove ? <RemoveAccessButton orgSlug={slug} membershipId={member.membershipId} assignmentId={grant.assignmentId} label={text} /> : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <span className="dw-muted">None</span>
            )}
          </Card>
          {member.addable.length > 0 ? (
            <Card title="Add Access" icon={<KeyRound size={16} aria-hidden="true" />}>
              <AddAccessForm orgSlug={slug} membershipId={member.membershipId} roles={member.addable} properties={member.properties} />
            </Card>
          ) : null}
        </div>
        <Card title="Details" icon={<UserRound size={16} aria-hidden="true" />}>
          <div className="dw-stack">
            <dl className="dw-details">
              <div>
                <dt>Email Address</dt>
                <dd>{member.email}</dd>
              </div>
              {member.pendingEmail ? (
                <div>
                  <dt>New Email</dt>
                  <dd className="dw-inline">
                    {member.pendingEmail.newEmail}
                    <CancelEmailChangeButton action={cancelMemberEmailChangeAction} hidden={{ ...hidden, changeId: member.pendingEmail.id }} label="Cancel New Email" />
                  </dd>
                </div>
              ) : null}
              {member.phone ? (
                <div>
                  <dt>Phone</dt>
                  <dd>{formatPhone(member.phone)}</dd>
                </div>
              ) : null}
              {member.linkedRecord ? (
                <div>
                  <dt>Record</dt>
                  <dd>{member.linkedRecord}</dd>
                </div>
              ) : null}
              <div>
                <dt>Last Sign-In</dt>
                <dd>{member.lastSignInAt ? dateFormat.format(member.lastSignInAt) : "Never"}</dd>
              </div>
            </dl>
            {member.canEditPhone ? (
              <Disclosure label="Edit">
                <MemberDetailsForm orgSlug={slug} membershipId={member.membershipId} phone={member.phone} name={member.canEditProfile ? member.displayName : null} />
              </Disclosure>
            ) : null}
            {member.canEditProfile && canSendEmailChangeLinks() ? (
              <Disclosure label="Change Email">
                <ChangeEmailForm action={changeMemberEmailAction} hidden={hidden} idPrefix="member" withPassword={false} />
              </Disclosure>
            ) : null}
            {member.canSuspend ? <MemberStatusButton orgSlug={slug} membershipId={member.membershipId} status="suspended" /> : null}
            {member.canReactivate ? <MemberStatusButton orgSlug={slug} membershipId={member.membershipId} status="active" /> : null}
          </div>
        </Card>
      </div>
    </>
  );
}
