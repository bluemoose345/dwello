import { describe, expect, it } from "vitest";
import { addInterval, addMonths, nextDue, type Recurrence } from "@/modules/preventive/recurrence";

const base: Recurrence = { recurrence: "interval", intervalCount: 3, intervalUnit: "month", seasonMonths: null, startsOn: "2026-01-31", endsOn: null };

describe("schedule recurrence", () => {
  it("adds months on the same day, or the month's last day", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-15", 3)).toBe("2027-02-15");
    expect(addInterval("2026-02-28", 1, "month", 31)).toBe("2026-03-31");
    expect(addInterval("2026-12-30", 2, "week")).toBe("2027-01-13");
    expect(addInterval("2024-02-29", 1, "year")).toBe("2025-02-28");
  });

  it("steps fixed intervals from the start date", () => {
    expect(nextDue(base, null, "2026-01-01")).toBe("2026-01-31");
    expect(nextDue(base, { dueOn: "2026-01-31", state: "done", closedOn: "2026-02-03" }, "2026-02-10")).toBe("2026-04-30");
    expect(nextDue(base, { dueOn: "2026-04-30", state: "open", closedOn: null }, "2026-05-01")).toBe("2026-07-31");
  });

  it("returns the latest missed date, not a backlog", () => {
    expect(nextDue(base, null, "2026-12-01")).toBe("2026-10-31");
    expect(nextDue({ ...base, intervalUnit: "day", intervalCount: 1, startsOn: "2020-01-01" }, null, "2026-06-15")).toBe("2026-06-15");
  });

  it("follows seasonal months on the start date's day", () => {
    const seasonal: Recurrence = { ...base, recurrence: "seasonal", seasonMonths: [10, 4], startsOn: "2026-03-15" };
    expect(nextDue(seasonal, null, "2026-03-01")).toBe("2026-04-15");
    expect(nextDue(seasonal, { dueOn: "2026-04-15", state: "done", closedOn: "2026-04-20" }, "2026-05-01")).toBe("2026-10-15");
    expect(nextDue(seasonal, { dueOn: "2026-10-15", state: "skipped", closedOn: "2026-10-16" }, "2026-11-01")).toBe("2027-04-15");
    expect(nextDue({ ...seasonal, startsOn: "2026-01-31", seasonMonths: [2] }, null, "2026-01-01")).toBe("2026-02-28");
  });

  it("waits for the last one to be done when counting from completion", () => {
    const after: Recurrence = { ...base, recurrence: "after_completion", intervalCount: 6, startsOn: "2026-02-01" };
    expect(nextDue(after, null, "2026-01-01")).toBe("2026-02-01");
    expect(nextDue(after, { dueOn: "2026-02-01", state: "open", closedOn: null }, "2026-03-01")).toBeNull();
    expect(nextDue(after, { dueOn: "2026-02-01", state: "done", closedOn: "2026-03-10" }, "2026-03-11")).toBe("2026-09-10");
    expect(nextDue(after, { dueOn: "2026-02-01", state: "skipped", closedOn: "2026-02-05" }, "2026-03-11")).toBe("2026-08-01");
  });

  it("stops at the end date", () => {
    expect(nextDue({ ...base, endsOn: "2026-06-30" }, { dueOn: "2026-04-30", state: "done", closedOn: "2026-04-30" }, "2026-05-01")).toBeNull();
  });
});
