import { CalendarDays, Mail, UserRound } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { portalBase } from "@/components/shell/PortalLayout";
import { DailyEmailButton, DisconnectGoogleButton, SyncNowButton, TestEmailButton } from "@/components/account/GoogleButtons";
import { NameForm } from "@/components/account/NameForm";
import { CancelEmailChangeButton, ChangeEmailForm } from "@/components/account/EmailChangeForms";
import { Disclosure } from "@/components/ui/Disclosure";
import { cancelOwnEmailChangeAction, requestOwnEmailChangeAction } from "@/app/account/actions";
import { canSendEmailChangeLinks } from "@/app/account/email-link";
import { getAuthMode } from "@/server/auth/provider";
import { inWorkspace } from "@/server/auth/workspace";
import { pendingEmailChange } from "@/modules/identity/email-change";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { requirePortal } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { googleConnection } from "@/modules/google/service";
import { dailyEmailEnabled } from "@/modules/google/digest";
import { emailRoute, ownAddress } from "@/modules/email/outgoing";
import { APP_NAME } from "@/server/config/brand";

const HOME_LABEL: Record<Portal, string> = { manager: "Dashboard", landlord: "Dashboard", tenant: "My Home", contractor: "Jobs" };

const OUTCOME: Record<string, string> = {
  failed: "Google connection failed.",
  unavailable: "Google isn't set up.",
};

function OnOff({ on }: { on: boolean }) {
  return <Badge tone={on ? "success" : "neutral"}>{on ? "On" : "Off"}</Badge>;
}

/** The signed-in person's account: name, email address, and their own Google connection (Gmail sending and the calendar). */
export async function AccountScreen({ slug, portal, outcome }: { slug: string; portal: Portal; outcome?: string }) {
  const { context, displayName } = await requirePortal(slug, portal);
  const [google, route, dailyEmail, own, pending] = await Promise.all([
    googleConnection(context.userId),
    emailRoute(context.userId),
    dailyEmailEnabled(context.userId),
    ownAddress(context.userId),
    inWorkspace(context, (tx) => pendingEmailChange(tx, context.userId)),
  ]);
  const hidden = { orgSlug: slug };
  const path = `${portalBase(slug, portal)}/account`;
  const connectHref = `/account/google/connect?return=${encodeURIComponent(path)}`;
  const when = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: context.organization.timezone });
  const message = outcome ? OUTCOME[outcome] : undefined;
  const active = google?.status === "active";
  const complete = active && google.canSendEmail && google.hasCalendar;

  return (
    <>
      <PageHeader title="Account" breadcrumbs={[{ label: HOME_LABEL[portal], href: portalBase(slug, portal) }, { label: "Account" }]} />
      <div className="dw-stack">
        {message ? <Alert tone="danger">{message}</Alert> : null}
        <Card title="Profile" icon={<UserRound size={16} aria-hidden="true" />}>
          <div className="dw-stack">
            <NameForm name={displayName} />
            <dl className="dw-details">
              <div>
                <dt>Email Address</dt>
                <dd>{own?.email ?? "–"}</dd>
              </div>
              {pending ? (
                <div>
                  <dt>New Email</dt>
                  <dd className="dw-inline">
                    {pending.newEmail}
                    <CancelEmailChangeButton action={cancelOwnEmailChangeAction} hidden={{ ...hidden, changeId: pending.id }} label="Cancel New Email" />
                  </dd>
                </div>
              ) : null}
            </dl>
            {canSendEmailChangeLinks() ? (
              <Disclosure label="Change Email">
                <ChangeEmailForm action={requestOwnEmailChangeAction} hidden={hidden} idPrefix="account" withPassword={getAuthMode() === "supabase"} />
              </Disclosure>
            ) : null}
          </div>
        </Card>
        <Card title="Google" icon={<CalendarDays size={16} aria-hidden="true" />}>
          {google ? (
            <div className="dw-stack">
              {google.syncError ? <Alert tone="danger">{google.syncError}</Alert> : null}
              <dl className="dw-details">
                <div>
                  <dt>Account</dt>
                  <dd>{google.email}</dd>
                </div>
                <div>
                  <dt>Gmail</dt>
                  <dd>{active ? <OnOff on={google.canSendEmail} /> : <Badge tone="danger">Access Removed</Badge>}</dd>
                </div>
                <div>
                  <dt>Calendar</dt>
                  <dd>{active ? <OnOff on={google.hasCalendar} /> : <Badge tone="danger">Access Removed</Badge>}</dd>
                </div>
                {google.hasCalendar ? (
                  <div>
                    <dt>Last Synced</dt>
                    <dd>{google.syncedAt ? when.format(google.syncedAt) : "–"}</dd>
                  </div>
                ) : null}
              </dl>
              <div className="dw-inline">
                {active && google.hasCalendar ? <SyncNowButton /> : null}
                {complete ? null : (
                  <a className="dw-button dw-button--secondary dw-button--small" href={connectHref}>
                    Reconnect
                  </a>
                )}
                <DisconnectGoogleButton />
              </div>
            </div>
          ) : (
            <a className="dw-button" href={connectHref}>
              Connect Google
            </a>
          )}
        </Card>
        {route && portal !== "tenant" ? (
          <Card title="Email" icon={<Mail size={16} aria-hidden="true" />}>
            <div className="dw-stack">
              <dl className="dw-details">
                <div>
                  <dt>Sends From</dt>
                  <dd>{route === "gmail" ? "Gmail" : APP_NAME}</dd>
                </div>
                <div>
                  <dt>Daily Email</dt>
                  <dd className="dw-inline">
                    <OnOff on={dailyEmail} />
                    <DailyEmailButton enabled={dailyEmail} />
                  </dd>
                </div>
              </dl>
              <TestEmailButton slug={slug} />
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}
