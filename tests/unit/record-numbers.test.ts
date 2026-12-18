import { describe, expect, it } from "vitest";
import { eventTitle } from "@/components/maintenance/work-order-events";
import { eventValue } from "@/modules/assets/labels";
import type { WorkOrderEventView } from "@/modules/maintenance/work-orders";
import { withoutRecordNumbers } from "@/server/format/record-numbers";

const event = (eventType: string, toValue: string | null) => ({ eventType, toValue }) as unknown as WorkOrderEventView;

describe("record numbers are not shown", () => {
  it("drops record numbers from stored text", () => {
    expect(withoutRecordNumbers("APR-000001 · $800.00")).toBe("$800.00");
    expect(withoutRecordNumbers("APR-000001")).toBe("");
    expect(withoutRecordNumbers("APR-000012 · Leaking Sink · $95.00")).toBe("Leaking Sink · $95.00");
    expect(withoutRecordNumbers("Leaking Sink · APR-000012")).toBe("Leaking Sink");
    expect(withoutRecordNumbers("Leaking Sink · $95.00")).toBe("Leaking Sink · $95.00");
    expect(withoutRecordNumbers("Kilo Heating (QT-000003 v2)")).toBe("Kilo Heating");
    expect(withoutRecordNumbers("Kilo Heating (QT-000003)")).toBe("Kilo Heating");
    expect(withoutRecordNumbers("INV-000004 · No Heat · $120.00")).toBe("No Heat · $120.00");
    expect(withoutRecordNumbers("AST-000002 · Furnace · Acme")).toBe("Furnace · Acme");
    expect(withoutRecordNumbers("CTR-000001")).toBe("");
    expect(withoutRecordNumbers("INS-000007 · Move-In")).toBe("Move-In");
    expect(withoutRecordNumbers("PROP-000001 · WO-000009 · MR-000010")).toBe("");
  });

  it("titles old and new timeline entries without them", () => {
    expect(eventTitle(event("approval_requested", "APR-000001 · $800.00"))).toBe("Approval Requested · $800.00");
    expect(eventTitle(event("approval_approved", "$800.00"))).toBe("Approved · $800.00");
    expect(eventTitle(event("approval_declined", "APR-000001"))).toBe("Approval Declined");
    expect(eventTitle(event("approval_withdrawn", null))).toBe("Approval Withdrawn");
    expect(eventTitle(event("approval_info_requested", null))).toBe("Question");
    expect(eventTitle(event("quote_received", "Kilo Heating (QT-000003 v1)"))).toBe("Quote Received · Kilo Heating");
    expect(eventTitle(event("quote_selected", "Kilo Heating"))).toBe("Quote Selected · Kilo Heating");
    expect(eventTitle(event("invoice_recorded", "INV-000004 · $120.00"))).toBe("Invoice Recorded · $120.00");
    expect(eventTitle(event("authorized", null))).toBe("Authorized");
  });

  it("names linked work orders and replacements in asset history without them", () => {
    expect(eventValue("linked", "WO-000009")).toBeNull();
    expect(eventValue("linked", "No Heat")).toBe("No Heat");
    expect(eventValue("retired", "AST-000002")).toBeNull();
    expect(eventValue("retired", "New Furnace")).toBe("New Furnace");
  });
});
