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

/** A coverage entry in a change preview: `isNew` when the change causes it, false when it was already so. */
export type ChangedCoverageEntry = CoverageEntry & { isNew: boolean };
export interface ChangeCoverage {
  /** Gaps after the change. */
  gaps: ChangedCoverageEntry[];
  /** Deliberate exclusions after the change. */
  excluded: ChangedCoverageEntry[];
  /** Gaps the change fixes (there before, gone after), e.g. writing the first India holiday-calendar rule. */
  resolved: CoverageEntry[];
}
type Entries = Pick<Coverage, "gaps" | "excluded">;

/** Compare coverage before and after a change (one employee or many), marking what the change itself causes. */
export function compareCoverage(before: Entries, after: Entries): ChangeCoverage {
  const key = (e: CoverageEntry) => `${e.employeeId}\u0000${e.policyTypeId}`;
  const mark = (now: CoverageEntry[], was: CoverageEntry[]) => {
    const had = new Set(was.map(key));
    return now.map((e) => ({ ...e, isNew: !had.has(key(e)) }));
  };
  const stillMissing = new Set(after.gaps.map(key));
  return {
    gaps: mark(after.gaps, before.gaps),
    excluded: mark(after.excluded, before.excluded),
    resolved: before.gaps.filter((g) => !stillMissing.has(key(g))),
  };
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
export function coverageIn(db: DB, date: ISODate, scope: Scope): Entries & { employees: number } {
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
  return { employees: resolutions.length, gaps, excluded };
}

export function coverage(db: DB, date: ISODate): Coverage {
  const required = getPolicyTypes(db).filter((t) => t.required);
  return { date, ...coverageIn(db, date, "all"), requiredTypes: required.map((t) => ({ id: t.id, name: t.name })) };
}
