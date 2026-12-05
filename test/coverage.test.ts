import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import { openDb, type DB } from "../src/db/connection.js";
import { seed } from "../src/db/seed.js";
import { ensureUser } from "../src/services/auth.js";
import * as cmd from "../src/services/commands.js";
import { coverage } from "../src/services/coverage.js";
import { resolveMany } from "../src/services/reconciler.js";

let db: DB;
beforeEach(() => {
  db = openDb();
  seed(db);
});

const TODAY = "2026-12-05";
const gapsOf = (date = TODAY) => coverage(db, date).gaps.map((g) => `${g.employeeId}:${g.policyTypeId}`);
const hirePriya = () =>
  cmd.hireEmployee(
    db,
    {
      id: "E-007",
      name: "Priya Sharma",
      hireDate: TODAY,
      attributes: { department: "Engineering", title: "Software Engineer", country: "IN", state: null, employmentType: "full_time", payType: "salaried", managerId: "E-002" },
    },
    "t",
  );
const rule = (name: string, policyId: string, selector: cmd.RuleInput["selector"]) =>
  cmd.createRule(db, { name, policyId, selector, tier: "rule", effect: "include", priority: 10, effectiveFrom: TODAY, effectiveTo: null }, "t");

describe("coverage check", () => {
  it("the sample company has no gaps; Dev's missing work schedule is an exclusion on purpose, not a gap", () => {
    const c = coverage(db, TODAY);
    expect(c.employees).toBe(6);
    expect(c.requiredTypes.map((t) => t.id)).toEqual(["holiday_calendar", "pay_schedule", "timeoff.sick", "timeoff.vacation", "work_schedule"]);
    expect(c.gaps).toEqual([]);
    expect(c.excluded).toEqual([
      {
        employeeId: "E-004",
        employeeName: "Dev Patel",
        policyTypeId: "work_schedule",
        policyTypeName: "Work schedule",
        reason: 'Excluded by rule "Contractors set their own hours"',
      },
    ]);
  });

  it("flags the first hire in a country nobody wrote rules for, and a rule clears it", () => {
    hirePriya();
    expect(coverage(db, TODAY).gaps).toEqual([
      {
        employeeId: "E-007",
        employeeName: "Priya Sharma",
        policyTypeId: "holiday_calendar",
        policyTypeName: "Holiday calendar",
        reason: "No rule matches and Holiday calendar has no default",
      },
    ]);
    // Slots with a default (pay schedule, vacation, sick, work schedule) are covered even with no rule.
    rule("Indian holiday calendar", "hol.in", { attr: "country", op: "eq", value: "IN" });
    expect(gapsOf()).toEqual([]);
  });

  it("only checks required slots: missing eligibility-based policies are not gaps", () => {
    const ben = resolveMany(db, TODAY, ["E-002"])[0]!;
    const empty = ben.slots.filter((s) => s.policies.length === 0).map((s) => s.policyTypeId);
    // Ben is salaried: no shift policy or clock-in location, and that's expected.
    expect(empty).toEqual(expect.arrayContaining(["shift_policy", "clock_in"]));
    expect(gapsOf().filter((g) => g.startsWith("E-002"))).toEqual([]);
    // Dev (contractor) has no retirement plan or parental leave; neither is required.
    expect(coverage(db, TODAY).excluded.map((e) => e.policyTypeId)).toEqual(["work_schedule"]);
  });

  it("works for any date, and catches a gap a rule change creates", () => {
    // On the founding day only Ava was employed, and she had every required policy.
    const founding = coverage(db, "2019-03-01");
    expect([founding.employees, founding.gaps]).toEqual([1, []]);
    // Deleting the US holiday-calendar rule leaves all five US employees without one.
    cmd.deleteRule(db, "R-010", "t");
    expect(gapsOf()).toEqual(["E-001", "E-002", "E-003", "E-004", "E-006"].map((id) => `${id}:holiday_calendar`));
  });

  it("only checks people employed on the date", () => {
    hirePriya();
    cmd.terminateEmployee(db, "E-007", "2026-12-06", "t");
    expect(gapsOf(TODAY)).toEqual(["E-007:holiday_calendar"]);
    expect(gapsOf("2026-12-06")).toEqual([]);
    expect(coverage(db, "2026-12-06").employees).toBe(6);
  });
});

describe("coverage API", () => {
  it("GET /api/coverage returns the check for a date, needs a session, and rejects bad dates", async () => {
    ensureUser(db, { username: "admin", name: "Admin", email: "admin@foresight.com", role: "HR administrator", password: "foresight@123" });
    const app = createApp(db);
    const login = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "foresight@123" }),
    });
    const { token } = (await login.json()) as { token: string };
    const get = (path: string, auth = true) => app.request(path, { headers: auth ? { authorization: `Bearer ${token}` } : {} });

    expect((await get("/api/coverage", false)).status).toBe(401);
    hirePriya();
    const res = await get("/api/coverage");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(JSON.parse(JSON.stringify(coverage(db, TODAY))));
    expect(((await (await get("/api/coverage?date=2019-03-01")).json()) as { employees: number }).employees).toBe(1);
    expect((await get("/api/coverage?date=yesterday")).status).toBe(400);

    // The policy catalogue says which slots are required, so the UI can label them.
    const types = (await (await get("/api/policy-types")).json()) as { id: string; required: boolean }[];
    expect(types.find((t) => t.id === "holiday_calendar")!.required).toBe(true);
    expect(types.find((t) => t.id === "retirement")!.required).toBe(false);
  });
});
