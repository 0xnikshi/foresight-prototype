/**
 * Forecast: "what will change on its own, and when?"
 *
 * Assignments change without any write when the calendar reaches an
 * effective-dated input: a scheduled attribute change, a membership start or
 * end, a rule's window opening or closing, or a work anniversary (tenure).
 * We collect those candidate dates, then for each one diff resolve(day before)
 * against resolve(day). It uses the same resolver as everything else, so the
 * forecast is exactly what the nightly job will do on that date.
 */
import type { DB } from "../db/connection.js";
import { getClock, getRules } from "../db/repo.js";
import { addDays, addYears } from "../domain/dates.js";
import { diffAssignments, isEmptyDiff, type AssignmentDiff } from "../domain/diff.js";
import type { AttrValue, ISODate } from "../domain/types.js";
import { resolveFlat } from "./reconciler.js";

export interface ForecastEntry {
  date: ISODate;
  causes: string[];
  diff: AssignmentDiff;
}

export function forecast(db: DB, days: number): ForecastEntry[] {
  const causes = changeDates(db, getClock(db), addDays(getClock(db), days));
  return [...causes.keys()]
    .sort()
    .map((date) => ({ date, causes: causes.get(date)!, diff: diffAssignments(resolveFlat(db, addDays(date, -1), "all"), resolveFlat(db, date, "all")) }))
    .filter((e) => !isEmptyDiff({ ...e.diff, reattributed: [] }));
}

/**
 * Every date in (from, to] when an effective-dated input takes effect, with why. Assignments can only change on
 * these dates, so checking `from` plus each of them covers every state in between (the rule-preview coverage
 * check relies on this).
 */
export function changeDates(db: DB, from: ISODate, to: ISODate): Map<ISODate, string[]> {
  const inWindow = (d: string | null): d is string => !!d && d > from && d <= to;
  const causes = new Map<ISODate, string[]>();
  const add = (d: ISODate, why: string) => {
    if (!causes.has(d)) causes.set(d, []);
    causes.get(d)!.push(why);
  };

  const names = new Map((db.prepare(`SELECT id, name, hire_date FROM employees`).all() as { id: string; name: string; hire_date: string }[]).map((e) => [e.id, e]));

  // Scheduled attribute changes (a version starting) and terminations (the last version ending).
  const versions = db
    .prepare(`SELECT employee_id, valid_from, valid_to, attributes FROM employee_versions ORDER BY employee_id, valid_from`)
    .all() as { employee_id: string; valid_from: string; valid_to: string | null; attributes: string }[];
  versions.forEach((v, i) => {
    const who = names.get(v.employee_id)?.name ?? v.employee_id;
    const prev = versions[i - 1]?.employee_id === v.employee_id ? versions[i - 1] : undefined;
    if (inWindow(v.valid_from)) {
      if (!prev) add(v.valid_from, `${who} starts`);
      else {
        const a = JSON.parse(prev.attributes) as Record<string, AttrValue>;
        const b = JSON.parse(v.attributes) as Record<string, AttrValue>;
        const changed = Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]).map((k) => `${k} ${a[k] ?? "—"} → ${b[k] ?? "—"}`);
        add(v.valid_from, `${who}: ${changed.join(", ") || "record update"}`);
      }
    }
    const next = versions[i + 1]?.employee_id === v.employee_id ? versions[i + 1] : undefined;
    if (inWindow(v.valid_to) && !next) add(v.valid_to, `${who} leaves`);
  });

  for (const g of db.prepare(`SELECT g.name, m.employee_id, m.valid_from, m.valid_to FROM group_memberships m JOIN groups g ON g.id = m.group_id`).all() as {
    name: string;
    employee_id: string;
    valid_from: string;
    valid_to: string | null;
  }[]) {
    const who = names.get(g.employee_id)?.name ?? g.employee_id;
    if (inWindow(g.valid_from)) add(g.valid_from, `${who} joins ${g.name}`);
    if (inWindow(g.valid_to)) add(g.valid_to, `${who} leaves ${g.name}`);
  }

  for (const r of getRules(db)) {
    if (inWindow(r.effectiveFrom)) add(r.effectiveFrom, `Rule ${r.id} "${r.name}" takes effect`);
    if (inWindow(r.effectiveTo)) add(r.effectiveTo, `Rule ${r.id} "${r.name}" ends`);
  }

  // Work anniversaries. Tenure rules in practice use whole-year thresholds; the diff below drops any anniversary that changes nothing.
  for (const e of names.values()) {
    for (let y = 1; y <= 50; y++) {
      const d = addYears(e.hire_date, y);
      if (d > to) break;
      if (inWindow(d)) add(d, `${e.name}: ${y}-year anniversary`);
    }
  }

  return causes;
}

/**
 * The last date any effective-dated input takes effect (a rule window opening or closing, a scheduled attribute
 * change or termination, a membership starting or ending), or null. After it, only anniversaries change anything.
 */
export function lastScheduledDate(db: DB): ISODate | null {
  const row = db
    .prepare(
      `SELECT MAX(d) AS d FROM (SELECT valid_from AS d FROM employee_versions UNION ALL SELECT valid_to FROM employee_versions
       UNION ALL SELECT valid_from FROM group_memberships UNION ALL SELECT valid_to FROM group_memberships)`,
    )
    .get() as { d: string | null };
  const dates = [row.d, ...getRules(db).flatMap((r) => [r.effectiveFrom, r.effectiveTo])].filter((d): d is string => !!d);
  return dates.length ? dates.reduce((a, b) => (b > a ? b : a)) : null;
}

/** Headline numbers for the dashboard. */
export function stats(db: DB) {
  const one = (sql: string, ...p: unknown[]) => (db.prepare(sql).get(...p) as { n: number }).n;
  const clock = getClock(db);
  const rules = getRules(db);
  return {
    clock,
    employees: one(`SELECT COUNT(DISTINCT employee_id) AS n FROM employee_versions WHERE valid_from <= ? AND (valid_to IS NULL OR valid_to > ?)`, clock, clock),
    managers: one(
      `SELECT COUNT(DISTINCT json_extract(attributes,'$.managerId')) AS n FROM employee_versions WHERE valid_from <= ? AND (valid_to IS NULL OR valid_to > ?) AND json_extract(attributes,'$.managerId') IS NOT NULL`,
      clock,
      clock,
    ),
    contractors: one(
      `SELECT COUNT(*) AS n FROM employee_versions WHERE valid_from <= ? AND (valid_to IS NULL OR valid_to > ?) AND json_extract(attributes,'$.employmentType') = 'contractor'`,
      clock,
      clock,
    ),
    rules: rules.length,
    overrides: rules.filter((r) => r.tier === "override").length,
    exclusions: rules.filter((r) => r.effect === "exclude").length,
    policyTypes: one(`SELECT COUNT(*) AS n FROM policy_types`),
    singleTypes: one(`SELECT COUNT(*) AS n FROM policy_types WHERE cardinality = 'single'`),
    policies: one(`SELECT COUNT(*) AS n FROM policies`),
    assignments: one(`SELECT COUNT(*) AS n FROM assignments`),
    fromDefaults: one(`SELECT COUNT(*) AS n FROM assignments WHERE rule_id IS NULL`),
    changes: one(`SELECT COUNT(*) AS n FROM change_log`),
    events: one(`SELECT COUNT(*) AS n FROM assignment_events`),
  };
}
