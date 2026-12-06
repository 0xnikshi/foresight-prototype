/**
 * Coverage check: who is missing a policy they must have?
 *
 * A policy type marked `required` (pay schedule, holiday calendar …) must hold a policy for every employee.
 * A required slot can be empty for two reasons, and they mean different things:
 *  - a **gap**: no rule matched and the slot has no default. Nobody decided this, so it's flagged
 *    (e.g. the first hire in a new country, before anyone wrote that country's holiday-calendar rule).
 *  - an **exclusion**: rules matched but an exclude rule removed them (e.g. "contractors set their own hours").
 *    That was a decision, so it's listed for review but not flagged.
 *
 * Read-only: it resolves everyone employed on the date with the same resolver as everything else.
 * `coverageOf` checks one resolution, so the onboarding preview can flag gaps before a hire is saved.
 */
import type { DB } from "../db/connection.js";
import { getPolicyTypes } from "../db/repo.js";
import type { EmployeeResolution, ISODate } from "../domain/types.js";
import { resolveMany, type Scope } from "./reconciler.js";

export interface CoverageEntry {
  employeeId: string;
  employeeName: string;
  policyTypeId: string;
  policyTypeName: string;
  /** Plain-English reason, e.g. "No rule matches and Holiday calendar has no default". */
  reason: string;
}

/**
 * A coverage entry in a change preview. `isNew`: the change causes it (false: it was already so).
 * `from`/`until`: the span it lasts within the dates checked; `until` null means it is still so on the last date.
 */
export type ChangedCoverageEntry = CoverageEntry & { isNew: boolean; from: ISODate; until: ISODate | null };
export interface ChangeCoverage {
  /** Gaps after the change. */
  gaps: ChangedCoverageEntry[];
  /** Deliberate exclusions after the change. */
  excluded: ChangedCoverageEntry[];
  /** Gaps the change fixes, from the first date it fixes them, e.g. writing the first India holiday-calendar rule. */
  resolved: (CoverageEntry & { from: ISODate })[];
}
/** Gaps and exclusions on a date; `employeeIds`, when given, is everyone checked (employed and in scope). */
type Entries = Pick<Coverage, "gaps" | "excluded"> & { employeeIds?: string[] };

/** Coverage on one date, before and after a change. */
export interface CoverageCheck {
  date: ISODate;
  before: Entries;
  after: Entries;
}

const keyOf = (e: CoverageEntry) => `${e.employeeId}\u0000${e.policyTypeId}`;

/** One entry per unbroken span of dates a person is missing a slot after the change (it can close and reopen). */
function spans(checks: CoverageCheck[], kind: "gaps" | "excluded"): ChangedCoverageEntry[] {
  const out: ChangedCoverageEntry[] = [];
  const open = new Map<string, ChangedCoverageEntry>();
  for (const { date, before, after } of checks) {
    const had = new Set(before[kind].map(keyOf));
    const now = new Map(after[kind].map((e) => [keyOf(e), e]));
    for (const [k, span] of open) if (!now.has(k)) (span.until = date), open.delete(k);
    for (const [k, e] of now) {
      const span = open.get(k);
      if (span) span.isNew ||= !had.has(k);
      else {
        const fresh = { ...e, isNew: !had.has(k), from: date, until: null };
        open.set(k, fresh);
        out.push(fresh);
      }
    }
  }
  return out;
}

/**
 * Compare coverage before and after a change (one employee or many), on one date or several in date order,
 * marking what the change itself causes. Rule previews pass every date from today to the rule's latest
 * boundary, so moving a rule's start later reports the people left uncovered until then.
 */
export function compareCoverage(checks: CoverageCheck[]): ChangeCoverage {
  const resolved = new Map<string, ChangeCoverage["resolved"][number]>();
  for (const { date, before, after } of checks) {
    const stillMissing = new Set(after.gaps.map(keyOf));
    // Someone who has left isn't "now covered": their gap just stops being checked (e.g. a termination preview).
    const employed = after.employeeIds && new Set(after.employeeIds);
    for (const g of before.gaps)
      if (!stillMissing.has(keyOf(g)) && !resolved.has(keyOf(g)) && (!employed || employed.has(g.employeeId))) resolved.set(keyOf(g), { ...g, from: date });
  }
  return { gaps: spans(checks, "gaps"), excluded: spans(checks, "excluded"), resolved: [...resolved.values()] };
}

export interface Coverage {
  date: ISODate;
  /** Employees employed on the date (everyone checked). */
  employees: number;
  /** The slots everyone must have. */
  requiredTypes: { id: string; name: string }[];
  /** Unintended: no rule and no default. These need an admin. */
  gaps: CoverageEntry[];
  /** Intended: emptied by an exclude rule. Listed so they can be reviewed. */
  excluded: CoverageEntry[];
}

/** The ids of the policy types everyone must have. */
export const requiredTypeIds = (db: DB) => new Set(getPolicyTypes(db).filter((t) => t.required).map((t) => t.id));

/** Required slots this one employee would have empty, split into gaps and deliberate exclusions. */
export function coverageOf(r: EmployeeResolution, required: Set<string>, employeeName: string): Pick<Coverage, "gaps" | "excluded"> {
  const gaps: CoverageEntry[] = [];
  const excluded: CoverageEntry[] = [];
  for (const slot of r.slots) {
    if (!required.has(slot.policyTypeId) || slot.policies.length > 0) continue;
    const entry = { employeeId: r.employeeId, employeeName, policyTypeId: slot.policyTypeId, policyTypeName: slot.policyTypeName };
    // An empty slot with rejected candidates means everything that matched was excluded on purpose.
    if (slot.rejected.length > 0) excluded.push({ ...entry, reason: [...new Set(slot.rejected.map((c) => c.reason))].join("; ") });
    else gaps.push({ ...entry, reason: `No rule matches and ${slot.policyTypeName} has no default` });
  }
  return { gaps, excluded };
}

/** `coverageOf` for everyone in `scope` employed on `date`. */
export function coverageIn(db: DB, date: ISODate, scope: Scope): Required<Entries> & { employees: number } {
  const required = requiredTypeIds(db);
  const resolutions = resolveMany(db, date, scope);
  const names = new Map((db.prepare(`SELECT id, name FROM employees`).all() as { id: string; name: string }[]).map((e) => [e.id, e.name]));
  const gaps: CoverageEntry[] = [];
  const excluded: CoverageEntry[] = [];
  for (const r of resolutions) {
    const c = coverageOf(r, required, names.get(r.employeeId) ?? r.employeeId);
    gaps.push(...c.gaps);
    excluded.push(...c.excluded);
  }
  return { employees: resolutions.length, employeeIds: resolutions.map((r) => r.employeeId), gaps, excluded };
}

export function coverage(db: DB, date: ISODate): Coverage {
  const required = getPolicyTypes(db).filter((t) => t.required);
  const { employees, gaps, excluded } = coverageIn(db, date, "all");
  return { date, employees, requiredTypes: required.map((t) => ({ id: t.id, name: t.name })), gaps, excluded };
}
