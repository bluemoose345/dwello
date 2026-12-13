import { describe, expect, it } from "vitest";
import { eventTitle } from "@/components/maintenance/work-order-events";
import { withoutApprovalNumber } from "@/modules/finance/labels";
import type { WorkOrderEventView } from "@/modules/maintenance/work-orders";

const event = (eventType: string, toValue: string | null) => ({ eventType, toValue }) as unknown as WorkOrderEventView;

describe("approval numbers are not shown", () => {
  it("drops APR numbers from stored text", () => {
    expect(withoutApprovalNumber("APR-000001 · $800.00")).toBe("$800.00");
    expect(withoutApprovalNumber("APR-000001")).toBe("");
    expect(withoutApprovalNumber("APR-000012 · Leaking Sink · $95.00")).toBe("Leaking Sink · $95.00");
    expect(withoutApprovalNumber("Leaking Sink · APR-000012")).toBe("Leaking Sink");
    expect(withoutApprovalNumber("Leaking Sink · $95.00")).toBe("Leaking Sink · $95.00");
  });

  it("titles old and new timeline entries without them", () => {
    expect(eventTitle(event("approval_requested", "APR-000001 · $800.00"))).toBe("Approval Requested · $800.00");
    expect(eventTitle(event("approval_approved", "$800.00"))).toBe("Approved · $800.00");
    expect(eventTitle(event("approval_declined", "APR-000001"))).toBe("Approval Declined");
    expect(eventTitle(event("approval_withdrawn", null))).toBe("Approval Withdrawn");
    expect(eventTitle(event("approval_info_requested", null))).toBe("Question");
  });
});
