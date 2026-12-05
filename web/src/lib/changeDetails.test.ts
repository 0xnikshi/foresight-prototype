import { describe, expect, it } from "vitest";
import type { AuditChange } from "../api/types";
import { changeDetails, type DetailNames } from "./changeDetails";
import { describeSelector } from "./selector";

const names: DetailNames = {
  employeeName: (id) => ({ "E-001": "Ava Chen", "E-002": "Ben Okafor", "E-003": "Carla Diaz" })[id] ?? id,
  groupName: (id) => ({ oncall: "On-call rotation" })[id] ?? id,
  policyName: (id) => ({ "pto.tenured": "Tenured PTO (20 days)", "ben.gym": "Gym stipend" })[id] ?? id,
  policyType: (id) => ({ "pto.tenured": "Vacation", "ben.gym": "Benefits & stipends" })[id],
};

const change = (c: Partial<AuditChange> & Pick<AuditChange, "entity_type" | "entity_id" | "action">): AuditChange => ({
  id: 1,
  at: "2025-07-01T10:00:00.000Z",
  actor: "people-ops@foresight.com",
  effective_date: "2025-07-01",
  before: null,
  after: null,
  ...c,
});

const table = (c: AuditChange) => changeDetails(c, names).rows.map((r) => [r.label, r.before, r.after, r.changed]);

describe("readable change details", () => {
  it("shows an attribute change with labels and names, not codes and ids", () => {
    const c = change({
      entity_type: "employee",
      entity_id: "E-003",
      action: "updated",
      before: { employmentType: "contractor", managerId: "E-002", title: "Software Engineer (Contract)" },
      after: { employmentType: "full_time", managerId: "E-001", title: "Software Engineer" },
    });
    expect(changeDetails(c, names).mode).toBe("compare");
    expect(table(c)).toEqual([
      ["Job title", "Software Engineer (Contract)", "Software Engineer", true],
      ["Employment type", "Contractor", "Full-time", true],
      ["Manager", "Ben Okafor", "Ava Chen", true],
    ]);
  });

  it("says what leaving the US means for state", () => {
    const c = change({ entity_type: "employee", entity_id: "E-003", action: "updated", before: { country: "US", state: "NY" }, after: { country: "DE", state: null } });
    expect(table(c)).toEqual([
      ["Country", "United States", "Germany", true],
      ["State", "NY", "None (outside the US)", true],
    ]);
  });

  it("lists a hire as a readable profile", () => {
    const c = change({
      entity_type: "employee",
      entity_id: "E-003",
      action: "hired",
      after: {
        id: "E-003",
        name: "Carla Diaz",
        hireDate: "2024-12-20",
        attributes: { department: "Engineering", title: "Engineer", country: "US", state: "NY", employmentType: "contractor", payType: "salaried", managerId: "E-002" },
      },
    });
    const rows = Object.fromEntries(changeDetails(c, names).rows.map((r) => [r.label, r.after]));
    expect(rows).toMatchObject({
      Name: "Carla Diaz",
      "Start date": "Dec 20, 2024",
      Location: "NY, United States",
      "Employment type": "Contractor",
      "Pay type": "Salaried",
      Manager: "Ben Okafor",
    });
  });

  it("explains a rule edit in English, changed fields first", () => {
    const base = {
      name: "US employees with 3+ years get Tenured PTO",
      policyId: "pto.tenured",
      tier: "rule",
      effect: "include",
      priority: 20,
      effectiveFrom: "2019-03-01",
      effectiveTo: null,
      selector: { all: [{ attr: "country", op: "eq", value: "US" }, { attr: "tenureYears", op: "gte", value: 3 }] },
    };
    const after = { ...base, name: "US employees with 2+ years get Tenured PTO", selector: { all: [{ attr: "country", op: "eq", value: "US" }, { attr: "tenureYears", op: "gte", value: 2 }] } };
    const rows = changeDetails(change({ entity_type: "rule", entity_id: "R-005", action: "updated", before: base, after }), names).rows;
    expect(rows.slice(0, 2).map((r) => [r.label, r.before, r.after])).toEqual([
      ["Rule name", "US employees with 3+ years get Tenured PTO", "US employees with 2+ years get Tenured PTO"],
      ["Applies to", "country is United States and at least 3 years at the company", "country is United States and at least 2 years at the company"],
    ]);
    const policy = rows.find((r) => r.label === "Policy")!;
    expect([policy.after, policy.changed]).toEqual(["Tenured PTO (20 days) · Vacation", false]);
    expect(rows.find((r) => r.label === "Active")?.after).toBe("From Mar 1, 2019, no end date");
  });

  it("describes memberships, terminations and fast-forwards with dates", () => {
    expect(table(change({ entity_type: "group_membership", entity_id: "oncall/E-003", action: "removed", effective_date: "2025-01-15" }))).toEqual([
      ["Person", undefined, "Carla Diaz", false],
      ["Group", undefined, "On-call rotation", false],
      ["Last day in the group", undefined, "Jan 14, 2025", false],
    ]);
    expect(table(change({ entity_type: "employee", entity_id: "E-003", action: "terminated", effective_date: "2027-03-01" }))[1]).toEqual([
      "Last working day",
      undefined,
      "Feb 28, 2027",
      false,
    ]);
    expect(table(change({ entity_type: "clock", entity_id: "clock", action: "advanced", actor: "admin@foresight.com", before: "2026-11-20" as never, after: "2026-12-05" as never }))).toEqual([
      ["Demo date (today)", "Nov 20, 2026", "Dec 5, 2026", true],
    ]);
  });
});

describe("rule conditions in English", () => {
  it("uses labels for codes and reads groups and lists naturally", () => {
    expect(describeSelector({ attr: "employmentType", op: "in", value: ["full_time", "part_time"] }, names)).toBe("employment type is Full-time or Part-time");
    expect(describeSelector({ group: "oncall" }, names)).toBe('in the "On-call rotation" group');
    expect(describeSelector({ all: [] }, names)).toBe("everyone");
    expect(describeSelector({ not: { group: "oncall" } }, names)).toBe('not in the "On-call rotation" group');
    expect(describeSelector({ not: { attr: "employmentType", op: "eq", value: "contractor" } }, names)).toBe("employment type is not Contractor");
    expect(describeSelector({ any: [{ attr: "state", op: "eq", value: "CA" }, { not: { attr: "isManager", op: "eq", value: true } }] }, names)).toBe(
      "state is CA or is not a manager",
    );
  });
  it("explains a nightly run by its reasons instead of the date it moved", () => {
    const c = change({ entity_type: "clock", entity_id: "clock", action: "advanced", actor: "nightly-job", before: "2025-01-15" as never, after: "2025-06-15" as never });
    const rows = changeDetails(c, { ...names, nightlyReasons: () => ["Ben Okafor's 5-year anniversary"] }).rows;
    expect(rows.map((r) => [r.label, r.after])).toEqual([["Why", "Ben Okafor's 5-year anniversary"]]);
  });
});

describe("account unlock details", () => {
  it("shows the account, that it can sign in again, and what was cleared", () => {
    const c = change({
      entity_type: "account",
      entity_id: "priya",
      action: "unlocked",
      effective_date: null,
      before: { locked: true, lockedUntil: "2026-12-05T10:35:00.000Z", failedSignIns: 5 },
      after: { locked: false, lockedUntil: null, failedSignIns: 0 },
    });
    const d = changeDetails(c, names);
    expect(d.mode).toBe("single");
    expect(d.rows.map((r) => [r.label, r.after])).toEqual([
      ["Account", "priya"],
      ["Status", "Unlocked: can sign in again straight away"],
      ["Was locked until", expect.stringMatching(/Dec 5, 2026/)],
      ["Failed sign-ins cleared", "5"],
    ]);
  });
});

