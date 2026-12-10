import "server-only";
import { inWorkspace } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { holdsAnywhere, holdsAsStaff, type AccessContext } from "@/server/authz/policy";
import { requestSummary } from "@/modules/maintenance/requests";
import { rescheduleRequestCount } from "@/modules/maintenance/appointments";
import { unreadNotificationCount } from "@/modules/notifications/service";
import { pendingApprovalCount } from "@/modules/finance/approvals";
import { invoicesToVerifyCount } from "@/modules/finance/invoices";
import { unreadConversationCount } from "@/modules/messaging/service";

export type NavCountKey = "requests" | "schedule" | "approvals" | "invoices" | "messages" | "notifications";
export type NavCounts = Record<NavCountKey, number>;

/** The badges in a portal's navigation: work waiting on this person, in one transaction. */
export function navCounts(context: AccessContext, portal: Portal): Promise<NavCounts> {
  return inWorkspace(context, async (tx) => ({
    // Staff see how many requests nobody has reviewed yet.
    requests:
      portal === "manager" && holdsAnywhere(context, "request.view") && holdsAnywhere(context, "request.triage")
        ? (await requestSummary(tx, context)).unreviewed
        : 0,
    schedule: portal === "manager" && holdsAsStaff(context, "work_order.view") ? await rescheduleRequestCount(tx, context) : 0,
    // Approvers see how many requests wait on their decision.
    approvals: (portal === "manager" || portal === "landlord") && holdsAnywhere(context, "approval.decide") ? await pendingApprovalCount(tx, context) : 0,
    // Staff who verify invoices see how many wait on verification.
    invoices: portal === "manager" && holdsAsStaff(context, "invoice.verify") ? await invoicesToVerifyCount(tx, context) : 0,
    // Conversations in this portal with messages the caller hasn't read.
    messages: await unreadConversationCount(tx, context, portal),
    notifications: await unreadNotificationCount(tx, context),
  }));
}
