import { describe, expect, it } from "vitest";
import { yearsBetween } from "../src/domain/dates.js";
import { resolveEmployee, type Catalog } from "../src/domain/resolver.js";
import type { EmployeeSnapshot, Rule } from "../src/domain/types.js";

const snap = (over: Partial<EmployeeSnapshot> = {}): EmployeeSnapshot => ({
  employeeId: "E1",
  name: "Test",
  date: "2026-06-01",
  hireDate: "2020-01-01",
  attributes: { country: "US", state: "CA", department: "Engineering", employmentType: "full_time" },
  derived: { tenureYears: 6.4, isManager: false, directReports: 0 },
  groups: [],
  ...over,
});

let n = 0;
const rule = (policyId: string, over: Partial<Rule> = {}): Rule => ({
  id: `R-${String(++n).padStart(3, "0")}`,
  version: 1,
  name: `rule for ${policyId}`,
  policyId,
  tier: "rule",
  effect: "include",
  priority: 10,
  selector: { all: [] },
  effectiveFrom: "2000-01-01",
  effectiveTo: null,
  ...over,
});

const catalog = (rules: Rule[]): Catalog => ({
  policyTypes: [
    { id: "pay", name: "Pay", cardinality: "single", defaultPolicyId: "pay.bw", required: true },
    { id: "apps", name: "Apps", cardinality: "multi", defaultPolicyId: null, required: false },
  ],
  policies: [
    { id: "pay.bw", policyTypeId: "pay", name: "Bi-weekly" },
    { id: "pay.m", policyTypeId: "pay", name: "Monthly" },
    { id: "pay.w", policyTypeId: "pay", name: "Weekly" },
    { id: "app.a", policyTypeId: "apps", name: "A" },
    { id: "app.b", policyTypeId: "apps", name: "B" },
  ],
  rules,
});

const slot = (rules: Rule[], id: string, s = snap()) => resolveEmployee(s, catalog(rules)).slots.find((x) => x.policyTypeId === id)!;

describe("single-cardinality resolution", () => {
  it("falls back to the slot default when nothing matches", () => {
    const s = slot([], "pay");
    expect(s.policies.map((p) => p.policyId)).toEqual(["pay.bw"]);
    expect(s.policies[0]!.decidedBy.tier).toBe("default");
  });

  it("higher priority wins and the loser is explained", () => {
    const s = slot([rule("pay.bw", { priority: 10 }), rule("pay.m", { priority: 20 })], "pay");
    expect(s.policies[0]!.policyId).toBe("pay.m");
    expect(s.rejected[0]!.policyId).toBe("pay.bw");
    expect(s.rejected[0]!.reason).toMatch(/higher priority \(20 > 10\)/);
  });

  it("a manual override beats any rule priority", () => {
    const s = slot([rule("pay.m", { priority: 999 }), rule("pay.w", { tier: "override", priority: 1, selector: { employees: ["E1"] } })], "pay");
    expect(s.policies[0]!.policyId).toBe("pay.w");
  });

  it("ties break on the older rule id, deterministically, and are flagged", () => {
    const older = rule("pay.m");
    const newer = rule("pay.w");
    for (const order of [[older, newer], [newer, older]]) {
      const s = slot(order, "pay");
      expect(s.policies[0]!.policyId).toBe("pay.m");
      expect(s.tieBroken).toBe(true);
    }
  });

  it("only applies rules inside their effective window", () => {
    const r = rule("pay.m", { effectiveFrom: "2027-01-01" });
    expect(slot([r], "pay").policies[0]!.policyId).toBe("pay.bw");
    expect(slot([r], "pay", snap({ date: "2027-01-01" })).policies[0]!.policyId).toBe("pay.m");
  });
});

describe("multi-cardinality resolution", () => {
  it("unions matches and records every granting rule", () => {
    const r1 = rule("app.a");
    const r2 = rule("app.a", { selector: { attr: "department", op: "eq", value: "Engineering" } });
    const s = slot([r1, r2, rule("app.b")], "apps");
    expect(s.policies.map((p) => p.policyId)).toEqual(["app.a", "app.b"]);
    expect(s.policies[0]!.alsoGrantedBy).toHaveLength(1);
  });

  it("exclude wins over include in the same tier", () => {
    const s = slot([rule("app.a"), rule("app.a", { effect: "exclude" })], "apps");
    expect(s.policies).toHaveLength(0);
    expect(s.rejected[0]!.reason).toMatch(/Excluded/);
  });

  it("a manual override include beats a rule-tier exclude", () => {
    const s = slot([rule("app.a", { effect: "exclude" }), rule("app.a", { tier: "override", selector: { employees: ["E1"] } })], "apps");
    expect(s.policies.map((p) => p.policyId)).toEqual(["app.a"]);
  });
});

describe("selectors", () => {
  it("evaluate tenure, org chart, groups and boolean logic", () => {
    const sel = {
      all: [
        { attr: "tenureYears", op: "gte" as const, value: 5 },
        { any: [{ group: "oncall" }, { attr: "isManager", op: "eq" as const, value: true }] },
        { not: { attr: "employmentType", op: "eq" as const, value: "contractor" } },
      ],
    };
    const r = rule("app.a", { selector: sel });
    expect(slot([r], "apps").policies).toHaveLength(0);
    expect(slot([r], "apps", snap({ groups: ["oncall"] })).policies).toHaveLength(1);
  });
});

describe("dates", () => {
  it("tenure crosses a whole year exactly on the anniversary", () => {
    expect(yearsBetween("2024-12-20", "2026-12-19")).toBeLessThan(2);
    expect(yearsBetween("2024-12-20", "2026-12-20")).toBe(2);
  });
});
