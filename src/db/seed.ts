/**
 * Sample company "Foresight Inc": six people and seven years of history.
 *
 * Nothing is inserted directly except the policy catalogue. The seed *replays*
 * the company's life from its founding (2019-03-01) to today, in date order,
 * through the real commands: rules are created as the company grows, people are
 * hired, promoted, relocated, converted and moved between groups, and a rule is
 * edited. Before each event the nightly job runs on every date where something
 * changed on its own (anniversaries, rule windows), exactly as production would.
 * Audit timestamps are stamped with the historical date (see wallclock.ts), so
 * the audit log, assignment events and "Policies as of" views tell a real story.
 *
 * The clock is pinned (default 2026-12-05) so the demo is reproducible. Upcoming:
 *  - 2026-12-20  Carla (E-003) reaches 2 years and moves to Tenured PTO.
 *  - 2027-01-01  The gym-stipend rule (R-035) takes effect for full-time staff.
 *  - 2027-01-15  Hector (E-006) relocates CA -> TX (entered by HR on 2026-11-20). He moves to
 *                the Austin clock-in kiosk that opened for Texas warehouse staff the same day.
 */
import { addGroupMember, createRule, hireEmployee, removeGroupMember, setClock, updateEmployee, updateRule, type RuleInput } from "../services/commands.js";
import { forecast } from "../services/forecast.js";
import { addDays } from "../domain/dates.js";
import type { AttrValue, ISODate, Selector } from "../domain/types.js";
import type { DB } from "./connection.js";
import { withWallClock } from "./wallclock.js";

export const SEED_CLOCK = "2026-12-05";
export const FOUNDED = "2019-03-01";

/** Who did what in the sample history. The signed-in demo admin (admin@foresight.com) has no history. */
const FOUNDER = "ava.chen@foresight.com";
const PEOPLE_OPS = "people-ops@foresight.com";
const NIGHTLY = "nightly-job";

/** `required`: everyone must hold one (the dashboard's coverage check). Eligibility-based slots are not. */
type PT = [id: string, name: string, cardinality: "single" | "multi", defaultPolicyId: string | null, required?: "required"];
const POLICY_TYPES: PT[] = [
  ["pay_schedule", "Pay schedule", "single", "pay.biweekly", "required"],
  ["work_schedule", "Work schedule", "single", "ws.standard", "required"],
  ["timeoff.vacation", "Vacation policy", "single", "pto.standard", "required"],
  ["timeoff.sick", "Sick leave policy", "single", "sick.standard", "required"],
  ["timeoff.parental", "Parental leave policy", "single", null],
  ["holiday_calendar", "Holiday calendar", "single", null, "required"],
  ["shift_policy", "Shift & overtime policy", "single", null],
  ["clock_in", "Clock-in locations", "multi", null],
  ["retirement", "Retirement plan", "single", null],
  ["benefits", "Benefits & stipends", "multi", null],
  ["app_access", "Application access", "multi", null],
  ["training", "Compliance trainings", "multi", null],
];

const POLICIES: [id: string, type: string, name: string][] = [
  ["pay.biweekly", "pay_schedule", "Bi-weekly"],
  ["pay.semimonthly", "pay_schedule", "Semi-monthly"],
  ["pay.monthly", "pay_schedule", "Monthly"],
  ["pay.weekly", "pay_schedule", "Weekly"],
  ["ws.standard", "work_schedule", "Standard week (Mon–Fri, 9:00–17:00)"],
  ["ws.part_time", "work_schedule", "Part-time mornings (Mon–Fri, 8:00–12:00)"],
  ["ws.warehouse", "work_schedule", "Warehouse 4×10 (Mon–Thu, 7:00–17:30)"],
  ["pto.standard", "timeoff.vacation", "Standard PTO (15 days)"],
  ["pto.tenured", "timeoff.vacation", "Tenured PTO (20 days)"],
  ["pto.unlimited", "timeoff.vacation", "Executive Unlimited PTO"],
  ["pto.eu", "timeoff.vacation", "European Statutory PTO (25 days)"],
  ["pto.none", "timeoff.vacation", "No paid vacation"],
  ["sick.standard", "timeoff.sick", "Standard Sick Leave (5 days)"],
  ["sick.ca", "timeoff.sick", "California Paid Sick Leave (40 hours)"],
  ["pl.us_paid", "timeoff.parental", "Paid Parental Leave (12 weeks, US)"],
  ["pl.uk_statutory", "timeoff.parental", "UK Statutory Maternity & Paternity Leave"],
  ["pl.de", "timeoff.parental", "German Maternity Protection & Parental Leave (Mutterschutz / Elternzeit)"],
  ["hol.us", "holiday_calendar", "US Holidays"],
  ["hol.uk", "holiday_calendar", "UK Bank Holidays"],
  ["hol.de", "holiday_calendar", "German Public Holidays"],
  ["hol.in", "holiday_calendar", "Indian Public Holidays"], // in the catalogue, but no rule uses it yet (see the coverage check)
  ["shift.us_hourly", "shift_policy", "US Hourly (weekly OT after 40h)"],
  ["shift.ca_hourly", "shift_policy", "California Hourly (daily OT after 8h)"],
  ["cl.mobile", "clock_in", "Mobile app, within 150 m of a work site"],
  ["cl.oakland", "clock_in", "Oakland warehouse kiosk"],
  ["cl.austin", "clock_in", "Austin warehouse kiosk"],
  ["ret.401k_standard", "retirement", "401(k), 4% match"],
  ["ret.401k_enhanced", "retirement", "401(k), 6% match"],
  ["ret.uk_pension", "retirement", "UK Workplace Pension"],
  ["ben.us_medical", "benefits", "US Medical / Dental / Vision"],
  ["ben.commuter_ny", "benefits", "NYC Commuter Benefit"],
  ["ben.equipment", "benefits", "Monitor & Keyboard Stipend"],
  ["ben.gym", "benefits", "Gym Stipend"],
  ["ben.home_office", "benefits", "Home Office Stipend (remote work)"],
  ["app.slack", "app_access", "Slack"],
  ["app.google", "app_access", "Google Workspace"],
  ["app.github", "app_access", "GitHub"],
  ["app.aws", "app_access", "AWS Console"],
  ["app.salesforce", "app_access", "Salesforce"],
  ["app.pagerduty", "app_access", "PagerDuty"],
  ["app.netsuite", "app_access", "NetSuite"],
  ["trn.security", "training", "Security Awareness"],
  ["trn.harassment", "training", "Workplace Harassment Prevention"],
  ["trn.ca_harassment", "training", "California SB 1343 Harassment Prevention"],
  ["trn.manager_harassment", "training", "Manager Harassment Prevention (2h)"],
  ["trn.ca_meal", "training", "CA Meal & Rest Break Acknowledgement"],
];

const emp = (department: string, title: string, country: string, state: string | null, employmentType: string, payType: string, managerId: string | null) => ({
  department,
  title,
  country,
  state,
  employmentType,
  payType,
  managerId,
});

const GROUPS: [id: string, name: string][] = [
  ["oncall", "On-call rotation"],
  ["security-champions", "Security champions"],
];

const everyone: Selector = { all: [] };
const attr = (attr: string, op: "eq" | "neq" | "in" | "gte", value: AttrValue | AttrValue[]): Selector => ({ attr, op, value });
const all = (...s: Selector[]): Selector => ({ all: s });

/** A rule definition: id, name, policy, priority, selector, extras. effectiveFrom defaults to the day it is created. */
type R = [id: string, name: string, policyId: string, priority: number, selector: Selector, extra?: Partial<RuleInput>];

/** One dated event in the company's history. */
type Event = { on: ISODate; by: string; what: string; run: (db: DB, on: ISODate, by: string) => void };

const rules = (...defs: R[]) => (db: DB, on: ISODate, by: string) => {
  for (const [id, name, policyId, priority, selector, extra] of defs)
    createRule(db, { name, policyId, priority, selector, tier: "rule", effect: "include", effectiveFrom: on, effectiveTo: null, ...extra }, by, id);
};
const hire = (id: string, name: string, attributes: Record<string, AttrValue>) => (db: DB, on: ISODate, by: string) =>
  hireEmployee(db, { id, name, hireDate: on, attributes }, by);
const change = (id: string, changes: Record<string, AttrValue>, effectiveDate?: ISODate) => (db: DB, on: ISODate, by: string) =>
  updateEmployee(db, id, { effectiveDate: effectiveDate ?? on, changes }, by);
const join = (group: string, id: string) => (db: DB, on: ISODate, by: string) => addGroupMember(db, group, id, on, by);
const leave = (group: string, id: string) => (db: DB, on: ISODate, by: string) => removeGroupMember(db, group, id, on, by);

const HISTORY: Event[] = [
  // 2019: founding. The basics every US company needs.
  { on: "2019-03-01", by: FOUNDER, what: "Company policies set up", run: rules(
    ["R-001", "US employees are paid bi-weekly", "pay.biweekly", 10, attr("country", "eq", "US")],
    ["R-005", "US employees with 3+ years get Tenured PTO", "pto.tenured", 20, all(attr("country", "eq", "US"), attr("tenureYears", "gte", 3))],
    ["R-006", "Executives get unlimited PTO", "pto.unlimited", 30, attr("department", "eq", "Executive")],
    ["R-010", "US holiday calendar", "hol.us", 10, attr("country", "eq", "US")],
    ["R-015", "US full-time employees get the standard 401(k)", "ret.401k_standard", 10, all(attr("country", "eq", "US"), attr("employmentType", "eq", "full_time"))],
    ["R-016", "5+ years tenure: enhanced 401(k) match", "ret.401k_enhanced", 20, all(attr("country", "eq", "US"), attr("employmentType", "eq", "full_time"), attr("tenureYears", "gte", 5))],
    ["R-018", "US W-2 employees get medical", "ben.us_medical", 10, all(attr("country", "eq", "US"), attr("employmentType", "in", ["full_time", "part_time"]))],
    ["R-021", "Everyone gets Slack", "app.slack", 10, everyone],
    ["R-022", "Everyone gets Google Workspace", "app.google", 10, everyone],
    ["R-030", "Everyone completes security awareness", "trn.security", 10, everyone],
    ["R-033", "Managers complete manager harassment training", "trn.manager_harassment", 10, attr("isManager", "eq", true)],
  ) },
  { on: "2019-03-01", by: FOUNDER, what: "Ava founds the company", run: hire("E-001", "Ava Chen", emp("Executive", "CEO", "US", "CA", "full_time", "salaried", null)) },

  // 2020: remote work, first engineer.
  { on: "2020-04-01", by: FOUNDER, what: "Temporary home-office stipend (two years)", run: rules(
    ["R-036", "Remote-work home office stipend (2020-2022)", "ben.home_office", 10, everyone, { effectiveTo: "2022-04-01" }],
  ) },
  { on: "2020-06-15", by: FOUNDER, what: "Engineering tooling", run: rules(
    ["R-020", "Engineering gets a monitor & keyboard stipend", "ben.equipment", 10, attr("department", "eq", "Engineering")],
    ["R-024", "Engineering gets GitHub", "app.github", 10, attr("department", "eq", "Engineering")],
    ["R-025", "Engineering gets AWS", "app.aws", 10, attr("department", "eq", "Engineering")],
  ) },
  { on: "2020-06-15", by: PEOPLE_OPS, what: "Ben joins as the first engineer (Ava becomes a manager)", run: hire("E-002", "Ben Okafor", emp("Engineering", "Software Engineer", "US", "NY", "full_time", "salaried", "E-001")) },
  { on: "2020-09-01", by: PEOPLE_OPS, what: "NY commuter benefit and harassment training", run: rules(
    ["R-019", "NY employees get the commuter benefit", "ben.commuter_ny", 10, all(attr("state", "eq", "NY"), attr("employmentType", "neq", "contractor"))],
    ["R-031", "Employees complete harassment prevention", "trn.harassment", 10, attr("employmentType", "neq", "contractor")],
  ) },

  // 2021: parental leave, UK expansion.
  { on: "2021-01-04", by: PEOPLE_OPS, what: "Paid parental leave for US employees after one year", run: rules(
    ["R-037", "US W-2 employees with 1+ year get paid parental leave", "pl.us_paid", 10, all(attr("country", "eq", "US"), attr("employmentType", "in", ["full_time", "part_time"]), attr("tenureYears", "gte", 1))],
  ) },
  { on: "2021-04-01", by: PEOPLE_OPS, what: "International and sales policies", run: rules(
    ["R-002", "International employees are paid monthly", "pay.monthly", 10, attr("country", "in", ["GB", "DE"])],
    ["R-007", "European employees get statutory PTO", "pto.eu", 25, attr("country", "in", ["GB", "DE"])],
    ["R-011", "UK holiday calendar", "hol.uk", 10, attr("country", "eq", "GB")],
    ["R-017", "UK employees get the workplace pension", "ret.uk_pension", 10, attr("country", "eq", "GB")],
    ["R-038", "UK employees get statutory maternity & paternity leave", "pl.uk_statutory", 10, attr("country", "eq", "GB")],
    ["R-026", "Sales gets Salesforce", "app.salesforce", 10, attr("department", "eq", "Sales")],
  ) },
  { on: "2021-04-01", by: PEOPLE_OPS, what: "Emma joins Sales in London", run: hire("E-005", "Emma Schmidt", emp("Sales", "Account Executive", "GB", null, "full_time", "salaried", "E-001")) },

  // 2022: first contractor, Ben becomes a manager, California rules, Ben moves west.
  { on: "2022-01-10", by: PEOPLE_OPS, what: "Contractor policies", run: rules(
    ["R-003", "Contractors are paid monthly", "pay.monthly", 20, attr("employmentType", "eq", "contractor")],
    ["R-008", "Contractors have no paid vacation", "pto.none", 40, attr("employmentType", "eq", "contractor")],
    ["R-023", "Contractors do not get Google Workspace", "app.google", 10, attr("employmentType", "eq", "contractor"), { effect: "exclude" }],
    ["R-004", "Dev is always paid weekly (contract terms)", "pay.weekly", 100, { employees: ["E-004"] }, { tier: "override" }],
    ["R-040", "Contractors set their own hours", "ws.standard", 10, attr("employmentType", "eq", "contractor"), { effect: "exclude" }],
  ) },
  { on: "2022-01-10", by: PEOPLE_OPS, what: "Dev joins as a contract platform engineer", run: hire("E-004", "Dev Patel", emp("Engineering", "Platform Engineer (Contract)", "US", "CA", "contractor", "hourly", "E-002")) },
  { on: "2022-01-10", by: PEOPLE_OPS, what: "Ben becomes Engineering Manager", run: change("E-002", { title: "Engineering Manager" }) },
  { on: "2022-06-01", by: PEOPLE_OPS, what: "California sick leave and SB 1343 training", run: rules(
    ["R-009", "California employees get CA paid sick leave", "sick.ca", 20, attr("state", "eq", "CA")],
    ["R-032", "California employees complete SB 1343 training", "trn.ca_harassment", 10, attr("state", "eq", "CA")],
  ) },
  { on: "2022-09-01", by: PEOPLE_OPS, what: "Ben relocates from New York to California", run: change("E-002", { state: "CA" }) },

  // 2023: security champions, a policy change, on-call, Germany, first hourly hire.
  { on: "2023-01-15", by: PEOPLE_OPS, what: "Security champions get AWS", run: rules(
    ["R-028", "Security champions get AWS", "app.aws", 10, { group: "security-champions" }],
  ) },
  { on: "2023-01-15", by: PEOPLE_OPS, what: "Emma becomes a security champion", run: join("security-champions", "E-005") },
  { on: "2023-03-01", by: PEOPLE_OPS, what: "Tenured PTO now starts at 2 years instead of 3", run: (db, _on, by) =>
    updateRule(db, "R-005", { name: "US employees with 2+ years get Tenured PTO", selector: all(attr("country", "eq", "US"), attr("tenureYears", "gte", 2)) }, by) },
  { on: "2023-03-01", by: PEOPLE_OPS, what: "On-call rotation gets PagerDuty", run: rules(
    ["R-027", "On-call rotation gets PagerDuty", "app.pagerduty", 10, { group: "oncall" }],
  ) },
  { on: "2023-03-01", by: PEOPLE_OPS, what: "Ben joins on-call", run: join("oncall", "E-002") },
  { on: "2023-03-01", by: PEOPLE_OPS, what: "Dev joins on-call", run: join("oncall", "E-004") },
  { on: "2023-06-01", by: PEOPLE_OPS, what: "Ben promoted to VP Engineering", run: change("E-002", { title: "VP Engineering" }) },
  { on: "2023-06-01", by: PEOPLE_OPS, what: "Ben leaves on-call", run: leave("oncall", "E-002") },
  { on: "2023-09-01", by: PEOPLE_OPS, what: "German holiday calendar and parental leave", run: rules(
    ["R-012", "German holiday calendar", "hol.de", 10, attr("country", "eq", "DE")],
    ["R-039", "German employees get maternity protection & parental leave", "pl.de", 10, attr("country", "eq", "DE")],
  ) },
  { on: "2023-09-01", by: PEOPLE_OPS, what: "Emma relocates from London to Berlin", run: change("E-005", { country: "DE" }) },
  { on: "2023-09-18", by: PEOPLE_OPS, what: "Hourly and operations policies (overtime, schedules, clock-in)", run: rules(
    ["R-013", "Hourly US W-2 employees use shift tracking", "shift.us_hourly", 10, all(attr("payType", "eq", "hourly"), attr("country", "eq", "US"), attr("employmentType", "neq", "contractor"))],
    ["R-014", "Hourly California employees get daily overtime", "shift.ca_hourly", 20, all(attr("payType", "eq", "hourly"), attr("state", "eq", "CA"), attr("employmentType", "neq", "contractor"))],
    ["R-029", "Operations gets NetSuite", "app.netsuite", 10, attr("department", "eq", "Operations")],
    ["R-034", "Hourly California employees acknowledge meal breaks", "trn.ca_meal", 10, all(attr("state", "eq", "CA"), attr("payType", "eq", "hourly"))],
    ["R-041", "Part-time employees work mornings", "ws.part_time", 10, attr("employmentType", "eq", "part_time")],
    ["R-042", "Full-time warehouse staff work 4×10 shifts", "ws.warehouse", 20, all(attr("department", "eq", "Operations"), attr("payType", "eq", "hourly"), attr("employmentType", "eq", "full_time"))],
    ["R-043", "Hourly US W-2 employees can clock in from the mobile app on site", "cl.mobile", 10, all(attr("payType", "eq", "hourly"), attr("country", "eq", "US"), attr("employmentType", "neq", "contractor"))],
    ["R-044", "California warehouse staff clock in at the Oakland kiosk", "cl.oakland", 10, all(attr("department", "eq", "Operations"), attr("payType", "eq", "hourly"), attr("state", "eq", "CA"))],
  ) },
  { on: "2023-09-18", by: PEOPLE_OPS, what: "Hector joins the warehouse part-time", run: hire("E-006", "Hector Ruiz", emp("Operations", "Warehouse Associate", "US", "CA", "part_time", "hourly", "E-001")) },

  // 2024: promotions and a contractor who will convert.
  { on: "2024-04-01", by: PEOPLE_OPS, what: "Emma promoted to Senior Account Executive", run: change("E-005", { title: "Senior Account Executive" }) },
  { on: "2024-05-01", by: PEOPLE_OPS, what: "Hector goes full-time", run: change("E-006", { employmentType: "full_time" }) },
  { on: "2024-12-20", by: PEOPLE_OPS, what: "Carla joins as a contract engineer in New York", run: hire("E-003", "Carla Diaz", emp("Engineering", "Software Engineer (Contract)", "US", "NY", "contractor", "salaried", "E-002")) },

  // 2025: security champions rotate, Carla converts.
  { on: "2025-01-15", by: PEOPLE_OPS, what: "Emma hands security champion over to Dev", run: leave("security-champions", "E-005") },
  { on: "2025-01-15", by: PEOPLE_OPS, what: "Dev becomes a security champion", run: join("security-champions", "E-004") },
  { on: "2025-07-01", by: PEOPLE_OPS, what: "Carla converts to a full-time employee", run: change("E-003", { employmentType: "full_time", title: "Software Engineer" }) },
  { on: "2025-07-01", by: PEOPLE_OPS, what: "Carla joins on-call", run: join("oncall", "E-003") },

  // 2026: a future rule and a future relocation, both entered ahead of time.
  { on: "2026-06-01", by: PEOPLE_OPS, what: "Gym stipend announced for 2027", run: rules(
    ["R-035", "Full-time employees get a gym stipend from 2027", "ben.gym", 10, attr("employmentType", "eq", "full_time"), { effectiveFrom: "2027-01-01" }],
  ) },
  { on: "2026-11-20", by: PEOPLE_OPS, what: "Austin warehouse kiosk for Texas staff", run: rules(
    ["R-045", "Texas warehouse staff clock in at the Austin kiosk", "cl.austin", 10, all(attr("department", "eq", "Operations"), attr("payType", "eq", "hourly"), attr("state", "eq", "TX"))],
  ) },
  { on: "2026-11-20", by: PEOPLE_OPS, what: "Hector's move to Texas scheduled for 2027-01-15", run: change("E-006", { state: "TX" }, "2027-01-15") },
];

const daysBetween = (a: ISODate, b: ISODate) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const setClockSilently = (db: DB, date: ISODate) =>
  db.prepare(`INSERT INTO system_state (key, value) VALUES ('clock', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(date);

/** Run the nightly job on every date in (clock, until] where something changes on its own. */
function catchUp(db: DB, until: ISODate, stamp: (d: ISODate, hour: number) => () => string) {
  const from = db.prepare(`SELECT value FROM system_state WHERE key = 'clock'`).get() as { value: string };
  const days = daysBetween(from.value, until);
  if (days <= 0) return;
  for (const { date } of forecast(db, days)) withWallClock(stamp(date, 2), () => setClock(db, date, NIGHTLY));
}

export function seed(db: DB, clock: ISODate = SEED_CLOCK) {
  // Audit timestamps: events at 10:00 on their date (a minute apart), nightly runs at 02:00.
  let tick = 0;
  const stamp = (d: ISODate, hour: number) => () => new Date(Date.parse(`${d}T00:00:00Z`) + hour * 3_600_000 + tick++ * 60_000).toISOString();

  db.transaction(() => {
    // Catalog (policy types are product configuration, not audited business data in this prototype).
    db.pragma("defer_foreign_keys = ON");
    for (const [id, name, card, def, required] of POLICY_TYPES)
      db.prepare(`INSERT INTO policy_types (id, name, cardinality, default_policy_id, required) VALUES (?,?,?,?,?)`).run(id, name, card, def, required ? 1 : 0);
    for (const [id, type, name] of POLICIES) db.prepare(`INSERT INTO policies (id, policy_type_id, name) VALUES (?,?,?)`).run(id, type, name);
    for (const [id, name] of GROUPS) db.prepare(`INSERT INTO groups (id, name) VALUES (?,?)`).run(id, name);

    setClockSilently(db, FOUNDED);
    let day = "";
    for (const e of HISTORY) {
      if (e.on > clock) break;
      catchUp(db, e.on, stamp);
      setClockSilently(db, e.on);
      if (e.on !== day) [day, tick] = [e.on, 0];
      withWallClock(stamp(e.on, 10), () => e.run(db, e.on, e.by));
    }
    // Bring everything up to "today": the last nightly runs, then today's.
    catchUp(db, addDays(clock, -1), stamp);
    withWallClock(stamp(clock, 2), () => setClock(db, clock, NIGHTLY));
  })();
}
