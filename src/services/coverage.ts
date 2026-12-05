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
import { resolveMany } from "./reconciler.js";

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
  gaps: ChangedCoverageEntry[];
  excluded: ChangedCoverageEntry[];
}

/** Compare one employee's coverage before and after a change, marking what the change itself causes. */
export function compareCoverage(before: Pick<Coverage, "gaps" | "excluded">, after: Pick<Coverage, "gaps" | "excluded">): ChangeCoverage {
  const mark = (now: CoverageEntry[], was: CoverageEntry[]) => {
    const had = new Set(was.map((e) => e.policyTypeId));
    return now.map((e) => ({ ...e, isNew: !had.has(e.policyTypeId) }));
  };
  return { gaps: mark(after.gaps, before.gaps), excluded: mark(after.excluded, before.excluded) };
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

export function coverage(db: DB, date: ISODate): Coverage {
  const required = getPolicyTypes(db).filter((t) => t.required);
  const requiredIds = new Set(required.map((t) => t.id));
  const resolutions = resolveMany(db, date, "all");
  const names = new Map((db.prepare(`SELECT id, name FROM employees`).all() as { id: string; name: string }[]).map((e) => [e.id, e.name]));

  const gaps: CoverageEntry[] = [];
  const excluded: CoverageEntry[] = [];
  for (const r of resolutions) {
    const c = coverageOf(r, requiredIds, names.get(r.employeeId) ?? r.employeeId);
    gaps.push(...c.gaps);
    excluded.push(...c.excluded);
  }
  return { date, employees: resolutions.length, requiredTypes: required.map((t) => ({ id: t.id, name: t.name })), gaps, excluded };
}
