import { describe, expect, it } from "vitest";
import type { Selector } from "../api/types";
import { blankCondition, changeField, EVERYONE, fromSelector, opsFor, problems, toSelector, type Builder, type Condition } from "./ruleBuilder";
import { describeSelector } from "./selector";

const names = {
  employeeName: (id: string) => ({ "E-004": "Dev Patel", "E-006": "Hector Ruiz", "E-002": "Ben Okafor" })[id] ?? id,
  groupName: (id: string) => ({ oncall: "On-call rotation" })[id] ?? id,
};
const cond = (c: Partial<Condition> & Pick<Condition, "field">): Condition => ({ ...blankCondition(c.field), ...c });
const english = (b: Builder) => describeSelector(toSelector(b), names);

/** Every selector shape used by the sample company's rules (src/db/seed.ts). */
const SEEDED: Selector[] = [
  { all: [] },
  { attr: "country", op: "eq", value: "US" },
  { attr: "country", op: "in", value: ["GB", "DE"] },
  { attr: "employmentType", op: "neq", value: "contractor" },
  { attr: "isManager", op: "eq", value: true },
  { group: "oncall" },
  { employees: ["E-004"] },
  { all: [{ attr: "country", op: "eq", value: "US" }, { attr: "tenureYears", op: "gte", value: 2 }] },
  { all: [{ attr: "country", op: "eq", value: "US" }, { attr: "employmentType", op: "in", value: ["full_time", "part_time"] }, { attr: "tenureYears", op: "gte", value: 1 }] },
  { all: [{ attr: "payType", op: "eq", value: "hourly" }, { attr: "country", op: "eq", value: "US" }, { attr: "employmentType", op: "neq", value: "contractor" }] },
];

describe("rule builder: selector ⇄ form", () => {
  it("opens every sample rule in the form and saves it back unchanged", () => {
    for (const s of SEEDED) {
      const b = fromSelector(s);
      expect(b, JSON.stringify(s)).not.toBeNull();
      expect(toSelector(b!)).toEqual(s);
    }
  });

  it("builds the JSON an admin would otherwise type: one value is 'eq', several are 'in'", () => {
    const b: Builder = {
      match: "all",
      conditions: [cond({ field: "department", values: ["Engineering"] }), cond({ field: "tenureYears", op: "gte", number: 2 })],
    };
    expect(toSelector(b)).toEqual({ all: [{ attr: "department", op: "eq", value: "Engineering" }, { attr: "tenureYears", op: "gte", value: 2 }] });
    expect(english(b)).toBe("department is Engineering and at least 2 years at the company");

    const many = cond({ field: "state", op: "isNot", values: ["CA", "NY"] });
    expect(toSelector({ match: "all", conditions: [many] })).toEqual({ attr: "state", op: "notIn", value: ["CA", "NY"] });
  });

  it("supports 'any', groups, managers, specific people, and no conditions meaning everyone", () => {
    const b: Builder = {
      match: "any",
      conditions: [cond({ field: "isManager" }), cond({ field: "group", op: "isNot", values: ["oncall"] }), cond({ field: "managerId", values: ["E-002"] })],
    };
    expect(toSelector(b)).toEqual({
      any: [{ attr: "isManager", op: "eq", value: true }, { not: { group: "oncall" } }, { attr: "managerId", op: "eq", value: "E-002" }],
    });
    expect(english(b)).toBe('is a manager or not in the "On-call rotation" group or reports to Ben Okafor');
    expect(toSelector({ match: "all", conditions: [cond({ field: "employees", values: ["E-004", "E-006"] })] })).toEqual({ employees: ["E-004", "E-006"] });
    expect(toSelector(EVERYONE)).toEqual({ all: [] });
    expect(english(EVERYONE)).toBe("everyone");
  });

  it("reads negations back as 'is not' conditions", () => {
    expect(fromSelector({ not: { attr: "department", op: "in", value: ["Sales", "Design"] } })).toEqual({
      match: "all",
      conditions: [{ field: "department", op: "isNot", values: ["Sales", "Design"], number: null }],
    });
    expect(fromSelector({ attr: "isManager", op: "eq", value: false })!.conditions[0]!.op).toBe("isNot");
    expect(fromSelector({ not: { attr: "isManager", op: "eq", value: true } })!.conditions[0]!.op).toBe("isNot");
  });

  it("leaves anything it can't show to the JSON editor instead of rewriting it", () => {
    const unsupported: Selector[] = [
      { any: [{ all: [{ attr: "country", op: "eq", value: "US" }, { group: "oncall" }] }, { attr: "department", op: "eq", value: "Sales" }] }, // nested
      { attr: "state", op: "exists" },
      { attr: "level", op: "eq", value: "L5" }, // an attribute the form doesn't know
      { attr: "tenureYears", op: "in", value: [1, 2] },
      { not: { all: [{ group: "oncall" }] } },
      { any: [] }, // no one
    ];
    for (const s of unsupported) expect(fromSelector(s), JSON.stringify(s)).toBeNull();
  });
});

describe("rule builder: editing and validation", () => {
  it("offers operators that fit the field", () => {
    expect(opsFor("department").map(([op]) => op)).toEqual(["is", "isNot"]);
    expect(opsFor("tenureYears").map(([op]) => op)).toEqual(["gte", "gt", "lt", "lte", "eq"]);
    expect(opsFor("employees").map(([, label]) => label)).toEqual(["is one of"]);
  });

  it("changing the field starts the condition over rather than carrying a department into a country", () => {
    const c = cond({ field: "department", values: ["Engineering"] });
    expect(changeField(c, "country")).toEqual({ field: "country", op: "is", values: [], number: null });
    expect(changeField(c, "tenureYears")).toMatchObject({ op: "gte", number: 1 });
    expect(changeField(c, "department")).toBe(c);
  });

  it("explains what's missing before a rule can be saved", () => {
    expect(problems(EVERYONE)).toEqual([]);
    const b: Builder = {
      match: "all",
      conditions: [cond({ field: "department" }), cond({ field: "tenureYears", number: -1 }), cond({ field: "group" }), cond({ field: "isManager" }), cond({ field: "title", values: ["  "] })],
    };
    expect(problems(b)).toEqual([
      "Department: pick at least one value (condition 1).",
      "Tenure (years): enter a number of 0 or more (condition 2).",
      "Group: pick a group (condition 3).",
      "Title: enter a value (condition 5).",
    ]);
    expect(problems({ match: "all", conditions: [cond({ field: "employees" })] })).toEqual(["Specific people: pick at least one person."]);
  });
});
