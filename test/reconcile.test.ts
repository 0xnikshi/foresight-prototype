import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db/connection.js";
import { seed } from "../src/db/seed.js";
import * as cmd from "../src/services/commands.js";

let db: DB;
beforeEach(() => {
  db = openDb();
  seed(db);
});

const has = (emp: string, policy: string) =>
  !!db.prepare(`SELECT 1 FROM assignments WHERE employee_id = ? AND policy_id = ?`).get(emp, policy);
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("reconciliation", () => {
  it("a relocation moves location-based policies", () => {
    const r = cmd.updateEmployee(db, "E-003", { effectiveDate: "2026-12-05", changes: { state: "CA" } }, "t");
    expect(r.assignments.added.map((a) => a.policyId).sort()).toEqual(["sick.ca", "trn.ca_harassment"]);
    expect(r.assignments.removed.map((a) => a.policyId).sort()).toEqual(["ben.commuter_ny", "sick.standard"]);
  });

  it("future-dated changes apply when the nightly job reaches them", () => {
    // Hector's CA -> TX move was entered on 2026-11-20, effective 2027-01-15.
    expect(has("E-006", "sick.ca")).toBe(true);
    cmd.setClock(db, "2027-01-14", "t");
    expect(has("E-006", "shift.ca_hourly")).toBe(true);
    cmd.setClock(db, "2027-01-15", "t");
    expect(has("E-006", "sick.ca")).toBe(false);
    expect(has("E-006", "shift.us_hourly")).toBe(true);
  });

  it("crossing a tenure threshold changes the vacation policy", () => {
    expect(has("E-003", "pto.standard")).toBe(true);
    const r = cmd.setClock(db, "2026-12-20", "t");
    expect(r.assignments.added.map((a) => `${a.employeeId}:${a.policyId}`)).toEqual(["E-003:pto.tenured"]);
  });

  it("an org-chart change updates the new manager's assignments", () => {
    expect(has("E-005", "trn.manager_harassment")).toBe(false);
    cmd.updateEmployee(db, "E-006", { effectiveDate: "2026-12-01", changes: { managerId: "E-005" } }, "t");
    expect(has("E-005", "trn.manager_harassment")).toBe(true);
  });

  it("group membership changes reconcile", () => {
    cmd.addGroupMember(db, "oncall", "E-006", "2026-12-05", "t");
    expect(has("E-006", "app.pagerduty")).toBe(true);
    cmd.removeGroupMember(db, "oncall", "E-006", "2026-12-05", "t");
    expect(has("E-006", "app.pagerduty")).toBe(false);
  });

  it("editing a rule creates a new version and reconciles", () => {
    cmd.updateRule(db, "R-024", { selector: { attr: "department", op: "in", value: ["Engineering", "Sales"] } }, "t");
    expect(has("E-005", "app.github")).toBe(true);
    const ev = db.prepare(`SELECT rule_version FROM assignment_events WHERE employee_id = 'E-005' AND policy_id = 'app.github'`).get() as { rule_version: number };
    expect(ev.rule_version).toBe(2);
  });

  it("termination removes all assignments", () => {
    cmd.terminateEmployee(db, "E-005", "2026-12-05", "t");
    expect(count("assignments WHERE employee_id = 'E-005'")).toBe(0);
  });

  it("previews never write anything", () => {
    const before = [count("assignments"), count("change_log"), count("rule_versions"), count("employee_versions")];
    const p = cmd.previewRuleCreate(
      db,
      { name: "x", policyId: "app.github", tier: "rule", effect: "include", priority: 10, selector: { all: [] }, effectiveFrom: "2026-01-01", effectiveTo: null },
      "t",
    );
    expect(p.diff.added.length).toBeGreaterThan(0);
    cmd.previewUpdate(db, "E-003", { effectiveDate: "2027-01-01", changes: { country: "GB", state: null } }, "t");
    expect([count("assignments"), count("change_log"), count("rule_versions"), count("employee_versions")]).toEqual(before);
  });

  it("event-driven (scoped) reconciliation never drifts from a full recompute", () => {
    const depts = ["Engineering", "Sales", "Operations", "Executive"];
    const states = ["CA", "NY", "TX"];
    const ids = (db.prepare(`SELECT id FROM employees`).all() as { id: string }[]).map((r) => r.id);
    let seedN = 42;
    const rand = (k: number) => ((seedN = (seedN * 1103515245 + 12345) % 2 ** 31) % k);
    for (let i = 0; i < 60; i++) {
      const e = ids[rand(ids.length)]!;
      const op = rand(4);
      if (op === 0) cmd.updateEmployee(db, e, { effectiveDate: "2026-12-05", changes: { department: depts[rand(depts.length)]! } }, "fuzz");
      if (op === 1) cmd.updateEmployee(db, e, { effectiveDate: "2026-12-05", changes: { state: states[rand(states.length)]! } }, "fuzz");
      if (op === 2) cmd.updateEmployee(db, e, { effectiveDate: "2026-12-05", changes: { managerId: ids[rand(ids.length)]! } }, "fuzz");
      if (op === 3) cmd.updateRule(db, "R-005", { priority: rand(50) }, "fuzz");
    }
    const drift = cmd.reconcileAll(db, "check");
    expect(drift.assignments).toEqual({ added: [], removed: [], reattributed: [] });
  });

  it("every assignment change is linked to the change that caused it", () => {
    cmd.updateEmployee(db, "E-003", { effectiveDate: "2026-12-05", changes: { state: "CA" } }, "alice");
    const rows = db
      .prepare(`SELECT l.actor FROM assignment_events e JOIN change_log l ON l.id = e.change_id WHERE e.employee_id = 'E-003' ORDER BY e.id DESC LIMIT 4`)
      .all() as { actor: string }[];
    expect(rows.every((r) => r.actor === "alice")).toBe(true);
  });
});

describe("forecast", () => {
  it("predicts exactly what the nightly job will do", async () => {
    const { forecast } = await import("../src/services/forecast.js");
    const upcoming = forecast(db, 60);
    const byDate = Object.fromEntries(upcoming.map((e) => [e.date, e]));
    expect(Object.keys(byDate)).toEqual(["2026-12-20", "2027-01-01", "2027-01-15"]);
    expect(byDate["2026-12-20"]!.causes).toContain("Carla Diaz: 2-year anniversary");
    expect(byDate["2027-01-15"]!.causes[0]).toMatch(/Hector Ruiz: state CA → TX/);
    // The forecast for a date must equal the diff the nightly job produces when the clock gets there.
    for (const e of upcoming) {
      const r = cmd.setClock(db, e.date, "t");
      const key = (a: { employeeId: string; policyId: string }) => `${a.employeeId}:${a.policyId}`;
      expect(r.assignments.added.map(key).sort()).toEqual(e.diff.added.map(key).sort());
      expect(r.assignments.removed.map(key).sort()).toEqual(e.diff.removed.map(key).sort());
    }
  });
});

describe("seeded history", () => {
  const events = (emp: string, policy: string) =>
    db
      .prepare(
        `SELECT e.as_of, e.action, l.actor, l.entity_type AS cause, l.entity_id AS causeId, substr(l.at, 1, 10) AS at
         FROM assignment_events e JOIN change_log l ON l.id = e.change_id WHERE e.employee_id = ? AND e.policy_id = ? ORDER BY e.id`,
      )
      .all(emp, policy) as { as_of: string; action: string; actor: string; cause: string; causeId: string; at: string }[];

  it("replays six people over seven years with historical timestamps", () => {
    expect(count("employees")).toBe(6);
    const span = db.prepare(`SELECT MIN(at) AS first, MAX(at) AS last FROM change_log`).get() as { first: string; last: string };
    expect(span.first.slice(0, 10)).toBe("2019-03-01");
    expect(span.last.slice(0, 10)).toBe("2026-12-05");
    // The demo admin has no history; everything was done by the founder, people ops or the nightly job.
    const actors = (db.prepare(`SELECT DISTINCT actor FROM change_log ORDER BY actor`).all() as { actor: string }[]).map((r) => r.actor);
    expect(actors).toEqual(["ava.chen@foresight.com", "nightly-job", "people-ops@foresight.com"]);
  });

  it("the nightly job applied time-driven changes on their real dates", () => {
    // A two-year rule window: added when the rule was created, removed by the nightly job when it ended.
    expect(events("E-001", "ben.home_office").map((e) => [e.as_of, e.action, e.actor])).toEqual([
      ["2020-04-01", "added", "ava.chen@foresight.com"],
      ["2022-04-01", "removed", "nightly-job"],
    ]);
    // Five-year anniversary.
    expect(events("E-001", "ret.401k_enhanced")[0]).toMatchObject({ as_of: "2024-03-01", actor: "nightly-job", at: "2024-03-01" });
  });

  it("a rule edit is the recorded cause of the change it made", () => {
    // R-005 went from 3+ to 2+ years on 2023-03-01; Ben (2.7 years) got Tenured PTO from the edit, not from an anniversary.
    expect(events("E-002", "pto.tenured")[0]).toMatchObject({ as_of: "2023-03-01", cause: "rule", causeId: "R-005" });
    expect(cmd.reconcileAll(db, "check").assignments).toEqual({ added: [], removed: [], reattributed: [] });
  });

  it("effective-dated attributes answer 'what did they have back then?'", async () => {
    const { resolveFlat } = await import("../src/services/reconciler.js");
    const on = (date: string, emp: string) => resolveFlat(db, date, [emp]).map((a) => a.policyId);
    // Carla as a contractor (early 2025) vs after converting to full-time.
    expect(on("2025-03-01", "E-003")).toEqual(expect.arrayContaining(["pto.none", "pay.monthly"]));
    expect(on("2025-03-01", "E-003")).not.toContain("app.google");
    expect(on("2025-08-01", "E-003")).toEqual(expect.arrayContaining(["pto.standard", "pay.biweekly", "app.google", "ben.us_medical"]));
    // Emma in London vs Berlin.
    expect(on("2022-01-01", "E-005")).toEqual(expect.arrayContaining(["hol.uk", "ret.uk_pension"]));
    expect(on("2024-01-01", "E-005")).toContain("hol.de");
    expect(on("2024-01-01", "E-005")).not.toContain("ret.uk_pension");
  });
});


describe("groups and termination", () => {
  it("groups can be created, renamed and deleted, but never in a way that silently changes assignments", () => {
    cmd.createGroup(db, { id: "sales-leads", name: "Sales leads" }, "t");
    expect(() => cmd.createGroup(db, { id: "sales-leads", name: "Again" }, "t")).toThrow(/already exists/);
    expect(() => cmd.createGroup(db, { id: "Bad Id", name: "x" }, "t")).toThrow(/lowercase/);
    cmd.renameGroup(db, "sales-leads", "Sales leadership", "t");
    // Membership in a group no rule targets changes nothing.
    expect(cmd.addGroupMember(db, "sales-leads", "E-005", "2026-12-05", "t").assignments.added).toEqual([]);
    expect(() => cmd.deleteGroup(db, "sales-leads", "t")).toThrow(/member/);
    cmd.removeGroupMember(db, "sales-leads", "E-005", "2026-12-05", "t");
    cmd.deleteGroup(db, "sales-leads", "t");
    expect(() => cmd.addGroupMember(db, "sales-leads", "E-005", "2026-12-06", "t")).toThrow(/not found/);
    // A group a rule uses can't be deleted.
    expect(() => cmd.deleteGroup(db, "oncall", "t")).toThrow(/R-027/);
  });

  it("membership and termination previews match what saving does, and write nothing", () => {
    const before = count("change_log");
    const add = cmd.previewAddMember(db, "oncall", "E-006", "2026-12-05", "t");
    expect(add.diff.added.map((a) => a.policyId)).toEqual(["app.pagerduty"]);
    const end = cmd.previewTermination(db, "E-004", "2026-12-05", "t");
    expect(end.diff.removed.length).toBe(count("assignments WHERE employee_id = 'E-004'"));
    expect(count("change_log")).toBe(before);
    expect(cmd.addGroupMember(db, "oncall", "E-006", "2026-12-05", "t").assignments.added.map((a) => a.policyId)).toEqual(["app.pagerduty"]);
  });
});

describe("work schedules, parental leave and clock-in locations", () => {
  const slot = async (date: string, emp: string, type: string) => {
    const { resolveMany } = await import("../src/services/reconciler.js");
    return resolveMany(db, date, [emp])[0]!.slots.find((s) => s.policyTypeId === type)!;
  };
  const events = (emp: string, policy: string) =>
    db
      .prepare(`SELECT e.as_of, e.action, l.actor FROM assignment_events e JOIN change_log l ON l.id = e.change_id WHERE e.employee_id = ? AND e.policy_id = ? ORDER BY e.id`)
      .all(emp, policy) as { as_of: string; action: string; actor: string }[];

  it("work schedule: the default applies unless a rule picks another, and contractors are excluded from it", async () => {
    expect(has("E-001", "ws.standard")).toBe(true); // nobody overrides the default for the CEO
    expect(has("E-006", "ws.warehouse")).toBe(true); // full-time hourly warehouse staff work 4×10
    // Dev is a contractor: the exclude rule removes the default, so he has no work schedule at all.
    const dev = await slot("2026-12-05", "E-004", "work_schedule");
    expect(dev.policies).toEqual([]);
    expect(dev.rejected[0]).toMatchObject({ policyId: "ws.standard", reason: 'Excluded by rule "Contractors set their own hours"' });
  });

  it("work schedule follows employment type: Hector went from part-time mornings to 4×10 when he went full-time", () => {
    expect(events("E-006", "ws.part_time").map((e) => [e.as_of, e.action])).toEqual([["2023-09-18", "added"], ["2024-05-01", "removed"]]);
    expect(events("E-006", "ws.warehouse").map((e) => [e.as_of, e.action])).toEqual([["2024-05-01", "added"]]);
    // A part-time hire today would get mornings; going full-time outside the warehouse falls back to the default.
    cmd.updateEmployee(db, "E-003", { effectiveDate: "2026-12-05", changes: { employmentType: "part_time" } }, "t");
    expect(has("E-003", "ws.part_time")).toBe(true);
    expect(has("E-003", "ws.standard")).toBe(false);
  });

  it("parental leave is tenure-gated in the US: the nightly job grants it on the first anniversary", () => {
    // Ben joined 2020-06-15, after the policy launched (2021-01-04), so he got it a year after joining.
    expect(events("E-002", "pl.us_paid")).toEqual([{ as_of: "2021-06-15", action: "added", actor: "nightly-job" }]);
    // Ava already had a year when it launched, so the rule itself granted it.
    expect(events("E-001", "pl.us_paid")).toEqual([{ as_of: "2021-01-04", action: "added", actor: "people-ops@foresight.com" }]);
    expect(has("E-004", "pl.us_paid")).toBe(false); // contractors don't get it
  });

  it("parental leave is one policy per employee and follows the country", async () => {
    const { resolveFlat } = await import("../src/services/reconciler.js");
    const parental = (date: string) => resolveFlat(db, date, ["E-005"]).filter((a) => a.policyTypeId === "timeoff.parental").map((a) => a.policyId);
    expect(parental("2022-01-01")).toEqual(["pl.uk_statutory"]); // London
    expect(parental("2024-01-01")).toEqual(["pl.de"]); // Berlin: swapped, never both
    expect(events("E-005", "pl.uk_statutory").at(-1)).toMatchObject({ as_of: "2023-09-01", action: "removed" });
  });

  it("clock-in locations are many-to-many: Hector has the mobile app and a site kiosk, and the kiosk follows his move", async () => {
    const sites = async (date: string) => (await slot(date, "E-006", "clock_in")).policies.map((p) => p.policyId);
    expect(await sites("2026-12-05")).toEqual(["cl.mobile", "cl.oakland"]);
    expect(await sites("2027-01-15")).toEqual(["cl.austin", "cl.mobile"]);
    // Salaried staff don't clock in anywhere.
    expect((await slot("2026-12-05", "E-002", "clock_in")).policies).toEqual([]);
    // The nightly job makes the swap on the move date.
    const r = cmd.setClock(db, "2027-01-15", "t");
    const key = (a: { employeeId: string; policyId: string }) => `${a.employeeId}:${a.policyId}`;
    expect(r.assignments.added.map(key)).toContain("E-006:cl.austin");
    expect(r.assignments.removed.map(key)).toContain("E-006:cl.oakland");
    expect(has("E-006", "cl.mobile")).toBe(true);
  });

  it("no employee ever holds two policies in a single-cardinality slot", () => {
    const dupes = db
      .prepare(
        `SELECT a.employee_id, a.policy_type_id, COUNT(*) AS n FROM assignments a JOIN policy_types t ON t.id = a.policy_type_id
         WHERE t.cardinality = 'single' GROUP BY 1, 2 HAVING n > 1`,
      )
      .all();
    expect(dupes).toEqual([]);
    const types = (db.prepare(`SELECT id, cardinality FROM policy_types WHERE id IN ('work_schedule','timeoff.parental','clock_in') ORDER BY id`).all() as { id: string; cardinality: string }[]);
    expect(types).toEqual([
      { id: "clock_in", cardinality: "multi" },
      { id: "timeoff.parental", cardinality: "single" },
      { id: "work_schedule", cardinality: "single" },
    ]);
  });
});
