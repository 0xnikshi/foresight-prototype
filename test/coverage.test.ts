import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/api/app.js";
import { openDb, type DB } from "../src/db/connection.js";
import { getRule } from "../src/db/repo.js";
import { seed } from "../src/db/seed.js";
import { ensureUser } from "../src/services/auth.js";
import * as cmd from "../src/services/commands.js";
import { compareCoverage, coverage, type CoverageEntry } from "../src/services/coverage.js";
import { resolveMany } from "../src/services/reconciler.js";
import { tenureCrossing } from "../src/domain/dates.js";
import { tenureThresholds } from "../src/domain/selector.js";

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

/** The API, signed in as the admin: `get(path)` and `post(path, body)`. */
async function signedInApi() {
  ensureUser(db, { username: "admin", name: "Admin", email: "admin@foresight.com", role: "HR administrator", password: "foresight@123" });
  const app = createApp(db);
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "foresight@123" }),
  });
  const { token } = (await login.json()) as { token: string };
  const headers = (auth: boolean): Record<string, string> => (auth ? { authorization: `Bearer ${token}` } : {});
  return {
    get: (path: string, auth = true) => app.request(path, { headers: headers(auth) }),
    post: (path: string, body: unknown) =>
      app.request(path, { method: "POST", headers: { ...headers(true), "content-type": "application/json" }, body: JSON.stringify(body) }),
    patch: (path: string, body: unknown) =>
      app.request(path, { method: "PATCH", headers: { ...headers(true), "content-type": "application/json" }, body: JSON.stringify(body) }),
    del: (path: string) => app.request(path, { method: "DELETE", headers: headers(true) }),
  };
}

describe("coverage API", () => {
  it("GET /api/coverage returns the check for a date, needs a session, and rejects bad dates", async () => {
    const { get } = await signedInApi();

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

describe("onboarding preview flags coverage gaps before the hire is saved", () => {
  type HirePreview = { dryRun: true; coverage: { gaps: { employeeName: string; policyTypeId: string; reason: string }[]; excluded: { policyTypeId: string; reason: string }[] } };
  const hire = (attrs: Record<string, unknown>) => ({
    id: "E-007",
    name: "Priya Sharma",
    hireDate: TODAY,
    attributes: { department: "Engineering", title: "Software Engineer", country: "IN", state: null, employmentType: "full_time", payType: "salaried", managerId: "E-002", ...attrs },
  });
  const employees = () => (db.prepare(`SELECT COUNT(*) AS n FROM employees`).get() as { n: number }).n;

  it("a first hire in India would have no holiday calendar; the preview says so and saves nothing", async () => {
    const { post } = await signedInApi();
    const res = await post("/api/employees?dryRun=true", hire({}));
    expect(res.status).toBe(200);
    const p = (await res.json()) as HirePreview;
    expect(p.coverage).toEqual({
      gaps: [
        {
          employeeId: "E-007",
          employeeName: "Priya Sharma",
          policyTypeId: "holiday_calendar",
          policyTypeName: "Holiday calendar",
          reason: "No rule matches and Holiday calendar has no default",
          isNew: true,
          from: TODAY,
          until: null,
        },
      ],
      excluded: [],
    });
    expect(employees()).toBe(6);
    // The dashboard's check agrees once she's hired.
    expect((await post("/api/employees", hire({}))).status).toBe(201);
    expect(gapsOf()).toEqual(["E-007:holiday_calendar"]);
  });

  it("a hire covered by the existing rules has no gaps, and a rule written first clears the warning", async () => {
    const { post } = await signedInApi();
    const us = (await (await post("/api/employees?dryRun=true", hire({ country: "US", state: "CA" }))).json()) as HirePreview;
    expect(us.coverage.gaps).toEqual([]);
    rule("Indian holiday calendar", "hol.in", { attr: "country", op: "eq", value: "IN" });
    const india = (await (await post("/api/employees?dryRun=true", hire({}))).json()) as HirePreview;
    expect(india.coverage.gaps).toEqual([]);
  });

  it("a contractor's missing work schedule is shown as deliberate, not as a gap", async () => {
    const { post } = await signedInApi();
    const p = (await (await post("/api/employees?dryRun=true", hire({ country: "US", state: "NY", employmentType: "contractor" }))).json()) as HirePreview;
    expect(p.coverage.gaps).toEqual([]);
    expect(p.coverage.excluded).toEqual([expect.objectContaining({ policyTypeId: "work_schedule", reason: 'Excluded by rule "Contractors set their own hours"' })]);
  });
});

describe("attribute-change preview flags coverage gaps the change would cause", () => {
  const relocate = (id: string, country: string, effectiveDate = TODAY) =>
    cmd.previewUpdate(db, id, { effectiveDate, changes: { country, state: null } }, "t");
  const attrsOf = (id: string) =>
    (db.prepare(`SELECT attributes FROM employee_versions WHERE employee_id = ? ORDER BY valid_from DESC LIMIT 1`).get(id) as { attributes: string }).attributes;

  it("relocating Emma from Berlin to India would leave her without a holiday calendar; the preview says so and saves nothing", () => {
    const before = attrsOf("E-005");
    const p = relocate("E-005", "IN");
    expect(p.coverage).toEqual({
      gaps: [
        {
          employeeId: "E-005",
          employeeName: "Emma Schmidt",
          policyTypeId: "holiday_calendar",
          policyTypeName: "Holiday calendar",
          reason: "No rule matches and Holiday calendar has no default",
          isNew: true,
          from: TODAY,
          until: null,
        },
      ],
      excluded: [],
      resolved: [],
    });
    expect(p.diff.removed.map((a) => a.policyId)).toContain("hol.de");
    expect(attrsOf("E-005")).toBe(before);
    expect(gapsOf()).toEqual([]);
  });

  it("a change that keeps everyone covered has no gaps, and a rule written first clears the warning", () => {
    expect(cmd.previewUpdate(db, "E-003", { effectiveDate: TODAY, changes: { state: "CA" } }, "t").coverage).toEqual({ gaps: [], excluded: [], resolved: [] });
    rule("Indian holiday calendar", "hol.in", { attr: "country", op: "eq", value: "IN" });
    expect(relocate("E-005", "IN").coverage.gaps).toEqual([]);
  });

  it("marks gaps that were already there as not caused by the change", () => {
    cmd.deleteRule(db, "R-010", "t"); // every US employee now lacks a holiday calendar
    const p = cmd.previewUpdate(db, "E-003", { effectiveDate: TODAY, changes: { department: "Sales" } }, "t");
    expect(p.coverage.gaps.map((g) => [g.policyTypeId, g.isNew])).toEqual([["holiday_calendar", false]]);
  });

  it("checks a future-dated change on its effective date", () => {
    const p = relocate("E-002", "IN", "2027-02-01");
    expect(p.date).toBe("2027-02-01");
    expect(p.coverage.gaps.map((g) => `${g.employeeId}:${g.policyTypeId}:${g.isNew}`)).toEqual(["E-002:holiday_calendar:true"]);
  });

  it("a new exclusion (Carla becoming a contractor) is listed as deliberate, not as a gap", () => {
    const p = cmd.previewUpdate(db, "E-003", { effectiveDate: TODAY, changes: { employmentType: "contractor" } }, "t");
    expect(p.coverage.gaps).toEqual([]);
    expect(p.coverage.excluded).toEqual([expect.objectContaining({ policyTypeId: "work_schedule", isNew: true, reason: 'Excluded by rule "Contractors set their own hours"' })]);
    // Dev was already excluded, so changing his department doesn't flag it as new.
    const dev = cmd.previewUpdate(db, "E-004", { effectiveDate: TODAY, changes: { department: "Sales" } }, "t");
    expect(dev.coverage.excluded.map((e) => e.isNew)).toEqual([false]);
  });

  it("PATCH /api/employees/:id?dryRun=true returns the coverage, and saving produces the gap the dashboard shows", async () => {
    const { patch } = await signedInApi();
    const change = { effectiveDate: TODAY, changes: { country: "IN", state: null } };
    const res = await patch("/api/employees/E-005?dryRun=true", change);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { dryRun: boolean; coverage: { gaps: { policyTypeId: string; isNew: boolean }[] } };
    expect(body.dryRun).toBe(true);
    expect(body.coverage.gaps).toEqual([expect.objectContaining({ policyTypeId: "holiday_calendar", isNew: true })]);
    expect((await patch("/api/employees/E-005", change)).status).toBe(200);
    expect(gapsOf()).toEqual(["E-005:holiday_calendar"]);
  });
});

describe("rule previews flag coverage gaps company-wide", () => {
  const who = (entries: { employeeId: string; policyTypeId: string; isNew?: boolean }[]) =>
    entries.map((e) => `${e.employeeId}:${e.policyTypeId}${e.isNew === undefined ? "" : e.isNew ? ":new" : ":old"}`);
  const US = ["E-001", "E-002", "E-003", "E-004", "E-006"];

  it("deleting the US holiday-calendar rule would leave all five US employees without one, and saves nothing", () => {
    const p = cmd.previewRuleDelete(db, "R-010", "t");
    expect(who(p.coverage.gaps)).toEqual(US.map((id) => `${id}:holiday_calendar:new`));
    expect(p.coverage.gaps[0]!.reason).toBe("No rule matches and Holiday calendar has no default");
    expect(who(p.coverage.excluded)).toEqual(["E-004:work_schedule:old"]); // Dev's existing exclusion, not caused by this
    expect(p.coverage.resolved).toEqual([]);
    expect(gapsOf()).toEqual([]);
  });

  it("narrowing the rule to California leaves only the New York employee uncovered", () => {
    const p = cmd.previewRuleUpdate(db, "R-010", { selector: { all: [{ attr: "country", op: "eq", value: "US" }, { attr: "state", op: "eq", value: "CA" }] } }, "t");
    expect(who(p.coverage.gaps)).toEqual(["E-003:holiday_calendar:new"]);
  });

  it("a new rule that fills a gap is reported as resolving it", () => {
    hirePriya();
    const p = cmd.previewRuleCreate(
      db,
      { name: "Indian holiday calendar", policyId: "hol.in", selector: { attr: "country", op: "eq", value: "IN" }, tier: "rule", effect: "include", priority: 10, effectiveFrom: TODAY, effectiveTo: null },
      "t",
    );
    expect(p.coverage.gaps).toEqual([]);
    expect(who(p.coverage.resolved)).toEqual(["E-007:holiday_calendar"]);
  });

  it("an exclude rule that empties a slot is a new deliberate exclusion, not a gap", () => {
    const p = cmd.previewRuleCreate(
      db,
      { name: "Contractors follow their client's holidays", policyId: "hol.us", selector: { attr: "employmentType", op: "eq", value: "contractor" }, tier: "rule", effect: "exclude", priority: 10, effectiveFrom: TODAY, effectiveTo: null },
      "t",
    );
    expect(p.coverage.gaps).toEqual([]);
    expect(who(p.coverage.excluded)).toEqual(["E-004:holiday_calendar:new", "E-004:work_schedule:old"]);
  });

  it("an unrelated rule change doesn't claim gaps that were already there", () => {
    hirePriya();
    const p = cmd.previewRuleDelete(db, "R-024", "t"); // GitHub for Engineering
    expect(who(p.coverage.gaps)).toEqual(["E-007:holiday_calendar:old"]);
    expect(p.coverage.resolved).toEqual([]);
  });

  it("the rule preview endpoints return the coverage, and deleting for real produces the gaps", async () => {
    const { patch, del } = await signedInApi();
    type Body = { dryRun: boolean; coverage: { gaps: { employeeId: string; policyTypeId: string; isNew: boolean }[] } };
    const preview = (await (await del("/api/rules/R-010?dryRun=true")).json()) as Body;
    expect(preview.dryRun).toBe(true);
    expect(who(preview.coverage.gaps)).toEqual(US.map((id) => `${id}:holiday_calendar:new`));
    const edit = (await (await patch("/api/rules/R-010?dryRun=true", { selector: { attr: "country", op: "eq", value: "GB" } })).json()) as Body;
    expect(who(edit.coverage.gaps)).toEqual(US.map((id) => `${id}:holiday_calendar:new`));
    expect((await del("/api/rules/R-010")).status).toBe(200);
    expect(gapsOf()).toEqual(US.map((id) => `${id}:holiday_calendar`));
  });
});

describe("rule previews check every date until the change takes effect, not just the day it does", () => {
  const spans = (entries: { employeeId: string; policyTypeId: string; isNew: boolean; from: string; until: string | null }[]) =>
    entries.map((e) => `${e.employeeId}:${e.policyTypeId}:${e.isNew ? "new" : "old"}:${e.from}→${e.until ?? "…"}`);
  const US = ["E-001", "E-002", "E-003", "E-004", "E-006"];
  const startOf = (id: string) => getRule(db, id)!.effectiveFrom;

  it("moving the US holiday-calendar rule's start to next June leaves US staff without one from today until then", () => {
    const start = startOf("R-010");
    const p = cmd.previewRuleUpdate(db, "R-010", { effectiveFrom: "2027-06-01" }, "t");
    expect(p.date).toBe("2027-06-01"); // on the new start date itself everyone is covered again …
    expect(p.diff.removed).toEqual([]);
    expect(spans(p.coverage.gaps)).toEqual(US.map((id) => `${id}:holiday_calendar:new:${TODAY}→2027-06-01`)); // … but not before it
    expect(startOf("R-010")).toBe(start); // nothing saved
    expect(gapsOf()).toEqual([]);
  });

  it("an earlier end date is checked too: ending the rule next March leaves them without one from then on", () => {
    const p = cmd.previewRuleUpdate(db, "R-010", { effectiveTo: "2027-03-01" }, "t");
    expect(p.date).toBe(TODAY);
    expect(spans(p.coverage.gaps)).toEqual(US.map((id) => `${id}:holiday_calendar:new:2027-03-01→…`));
  });

  it("a future-dated rule that fills a gap: the gap stays until it starts, and is resolved from then", () => {
    hirePriya();
    const p = cmd.previewRuleCreate(
      db,
      { name: "Indian holiday calendar", policyId: "hol.in", selector: { attr: "country", op: "eq", value: "IN" }, tier: "rule", effect: "include", priority: 10, effectiveFrom: "2027-01-01", effectiveTo: null },
      "t",
    );
    expect(spans(p.coverage.gaps)).toEqual([`E-007:holiday_calendar:old:${TODAY}→2027-01-01`]);
    expect(p.coverage.resolved.map((r) => `${r.employeeId}:${r.policyTypeId}:${r.from}`)).toEqual(["E-007:holiday_calendar:2027-01-01"]);
  });

  it("a gap that closes and reopens is reported as two spans, each saying whether the change caused it", () => {
    const g = (id: string): CoverageEntry => ({ employeeId: id, employeeName: id, policyTypeId: "holiday_calendar", policyTypeName: "Holiday calendar", reason: "No rule" });
    const none = { gaps: [], excluded: [] };
    const c = compareCoverage([
      { date: "2027-01-01", before: { gaps: [g("B")], excluded: [] }, after: { gaps: [g("A")], excluded: [] } },
      { date: "2027-02-01", before: none, after: none },
      { date: "2027-03-01", before: { gaps: [g("A")], excluded: [] }, after: { gaps: [g("A")], excluded: [] } },
    ]);
    expect(spans(c.gaps)).toEqual(["A:holiday_calendar:new:2027-01-01→2027-02-01", "A:holiday_calendar:old:2027-03-01→…"]);
    expect(c.resolved.map((r) => `${r.employeeId}:${r.from}`)).toEqual(["B:2027-01-01"]);
  });

  it("PATCH /api/rules/:id?dryRun=true returns the span", async () => {
    const { patch } = await signedInApi();
    const body = (await (await patch("/api/rules/R-010?dryRun=true", { effectiveFrom: "2027-06-01" })).json()) as { coverage: { gaps: { from: string; until: string | null }[] } };
    expect(body.coverage.gaps).toHaveLength(5);
    expect(body.coverage.gaps.every((g) => g.from === TODAY && g.until === "2027-06-01")).toBe(true);
  });
});

describe("group membership and termination previews check coverage from today until the change takes effect", () => {
  const spans = (entries: { employeeId: string; policyTypeId: string; isNew: boolean; from: string; until: string | null }[]) =>
    entries.map((e) => `${e.employeeId}:${e.policyTypeId}:${e.isNew ? "new" : "old"}:${e.from}→${e.until ?? "…"}`);
  const resolvedOf = (p: cmd.CoveragePreview) => p.coverage.resolved.map((r) => `${r.employeeId}:${r.policyTypeId}:${r.from}`);
  /** Priya, in India, gets her holiday calendar only through the on-call group. */
  const priyaCoveredByOnCall = (joined = true) => {
    hirePriya();
    rule("On-call follows Indian holidays", "hol.in", { group: "oncall" });
    if (joined) cmd.addGroupMember(db, "oncall", "E-007", TODAY, "t");
  };

  it("removing someone from a group that gave them a required policy flags the gap from that date, and saves nothing", () => {
    priyaCoveredByOnCall();
    const p = cmd.previewRemoveMember(db, "oncall", "E-007", "2027-02-01", "t");
    expect(p.date).toBe("2027-02-01");
    expect(spans(p.coverage.gaps)).toEqual(["E-007:holiday_calendar:new:2027-02-01→…"]);
    expect(gapsOf("2027-02-01")).toEqual([]); // still a member
  });

  it("adding someone to that group on a later date: their gap stays until then, and is resolved from that date", () => {
    priyaCoveredByOnCall(false);
    const p = cmd.previewAddMember(db, "oncall", "E-007", "2027-01-01", "t");
    expect(spans(p.coverage.gaps)).toEqual([`E-007:holiday_calendar:old:${TODAY}→2027-01-01`]);
    expect(resolvedOf(p)).toEqual(["E-007:holiday_calendar:2027-01-01"]);
  });

  it("ending someone's employment can leave their manager without a policy that came with managing", () => {
    hirePriya();
    rule("Managers in India follow Indian holidays", "hol.in", { all: [{ attr: "country", op: "eq", value: "IN" }, { attr: "isManager", op: "eq", value: true }] });
    cmd.hireEmployee(
      db,
      { id: "E-008", name: "Ravi Kumar", hireDate: TODAY, attributes: { department: "Engineering", title: "Software Engineer", country: "US", state: "CA", employmentType: "full_time", payType: "salaried", managerId: "E-007" } },
      "t",
    );
    expect(gapsOf()).toEqual([]); // Priya manages Ravi, so she is covered
    const p = cmd.previewTermination(db, "E-008", "2027-03-01", "t");
    expect(spans(p.coverage.gaps)).toEqual(["E-007:holiday_calendar:new:2027-03-01→…"]);
  });

  it("a leaver's own gap just ends with their employment; it isn't reported as resolved", () => {
    hirePriya();
    const p = cmd.previewTermination(db, "E-007", "2027-01-01", "t");
    expect(spans(p.coverage.gaps)).toEqual([`E-007:holiday_calendar:old:${TODAY}→2027-01-01`]);
    expect(p.coverage.resolved).toEqual([]);
  });

  it("the membership and termination dry runs return the coverage", async () => {
    priyaCoveredByOnCall();
    const { post, del } = await signedInApi();
    type Body = { dryRun: boolean; coverage: { gaps: { employeeId: string; isNew: boolean; from: string }[] } };
    const removal = (await (await del("/api/groups/oncall/members/E-007?date=2027-02-01&dryRun=true")).json()) as Body;
    expect(removal.coverage.gaps).toEqual([expect.objectContaining({ employeeId: "E-007", isNew: true, from: "2027-02-01" })]);
    const leaving = (await (await post("/api/employees/E-007/terminate?dryRun=true", { terminationDate: "2027-02-01" })).json()) as Body;
    expect(leaving.dryRun).toBe(true);
    expect(leaving.coverage).toEqual({ gaps: [], excluded: [], resolved: [] });
    const joining = (await (await post("/api/groups/oncall/members?dryRun=true", { employeeId: "E-005", effectiveDate: TODAY })).json()) as Body;
    expect(joining.coverage.gaps).toEqual([]);
  });
});

describe("onboarding preview checks coverage from the hire date onward", () => {
  const spans = (entries: { employeeId: string; policyTypeId: string; isNew: boolean; from: string; until: string | null }[]) =>
    entries.map((e) => `${e.employeeId}:${e.policyTypeId}:${e.isNew ? "new" : "old"}:${e.from}→${e.until ?? "…"}`);
  const hireOn = (hireDate: string, country = "IN", state: string | null = null) =>
    cmd.previewHire(
      db,
      {
        id: "E-007",
        name: "Priya Sharma",
        hireDate,
        attributes: { department: "Engineering", title: "Software Engineer", country, state, employmentType: "full_time", payType: "salaried", managerId: "E-002" },
      },
      "t",
    );

  it("a future hire is flagged for a gap that opens after their first day (the US holiday-calendar rule ends in March)", () => {
    cmd.updateRule(db, "R-010", { effectiveTo: "2027-03-01" }, "t");
    const p = hireOn("2027-01-15", "US", "CA");
    expect(spans(p.coverage.gaps)).toEqual(["E-007:holiday_calendar:new:2027-03-01→…"]); // covered on Jan 15 itself
    expect(p.coverage.resolved).toEqual([]);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM employees`).get() as { n: number }).n).toBe(6); // nothing saved
  });

  it("a gap until a scheduled rule starts is reported with its end date", () => {
    cmd.createRule(db, { name: "Indian holiday calendar", policyId: "hol.in", selector: { attr: "country", op: "eq", value: "IN" }, tier: "rule", effect: "include", priority: 10, effectiveFrom: "2027-04-01", effectiveTo: null }, "t");
    expect(spans(hireOn("2027-02-01").coverage.gaps)).toEqual(["E-007:holiday_calendar:new:2027-02-01→2027-04-01"]);
  });

  it("follows tenure past the last scheduled date: a rule that covers people only from their first anniversary", () => {
    rule("Indian holidays after the first year", "hol.in", { all: [{ attr: "country", op: "eq", value: "IN" }, { attr: "tenureYears", op: "gte", value: 1 }] });
    expect(spans(hireOn("2027-01-15").coverage.gaps)).toEqual(["E-007:holiday_calendar:new:2027-01-15→2028-01-15"]);
  });

  it("a backdated hire is checked from today, not from the past hire date", () => {
    const p = hireOn("2026-06-01");
    expect(p.date).toBe("2026-06-01"); // the diff is still on the hire date
    expect(spans(p.coverage.gaps)).toEqual([`E-007:holiday_calendar:new:${TODAY}→…`]);
  });

  it("finds the tenure thresholds rules use, and the days tenure crosses them", () => {
    expect(tenureThresholds({ all: [{ attr: "country", op: "eq", value: "US" }, { not: { attr: "tenureYears", op: "in", value: [2, 5] } }, { attr: "tenureYears", op: "gte", value: 1 }] })).toEqual([2, 5, 1]);
    expect(tenureCrossing("2027-01-15", 1)).toEqual(["2028-01-14", "2028-01-15", "2028-01-16"]);
    expect(tenureCrossing("2027-01-15", 0.5)).toEqual(["2027-07-16", "2027-07-17", "2027-07-18"]);
  });
});
