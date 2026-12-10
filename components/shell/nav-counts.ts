import "server-only";
import { inWorkspace } from "@/server/auth/workspace";
import type { Portal } from "@/server/authz/catalog";
import { holdsAnywhere, holdsAsStaff, type AccessContext } from "@/server/authz/policy";
import { requestSummary } from "@/modules/maintenance/requests";
import { rescheduleRequestCount } from "@/modules/maintenance/appointments";
import { unreadNotificationCount } from "@/modules/notifications/service";

export type NavCountKey = "requests" | "schedule" | "notifications";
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
    notifications: await unreadNotificationCount(tx, context),
  }));
}
