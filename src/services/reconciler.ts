/**
 * Reconciliation keeps the materialised `assignments` table equal to
 * resolve(inputs, clock date), and records every difference as an event.
 *
 * Correctness does not depend on the scoping being clever: reconcile() is a
 * pure "recompute and diff" that is idempotent, so a full sweep can always
 * heal any drift. Scoping (which employees to recompute) only saves work.
 */
import type { DB } from "../db/connection.js";
import { getClock, loadCatalog, loadSnapshots } from "../db/repo.js";
import { nowISO } from "../db/wallclock.js";
import { diffAssignments, type AssignmentDiff } from "../domain/diff.js";
import { flatten, resolveEmployee, type FlatAssignment } from "../domain/resolver.js";
import type { EmployeeResolution, ISODate } from "../domain/types.js";

export type Scope = "all" | string[];

export function resolveMany(db: DB, date: ISODate, scope: Scope): EmployeeResolution[] {
  const catalog = loadCatalog(db);
  return loadSnapshots(db, date, scope === "all" ? undefined : scope).map((s) => resolveEmployee(s, catalog));
}

export function resolveFlat(db: DB, date: ISODate, scope: Scope): FlatAssignment[] {
  return resolveMany(db, date, scope).flatMap(flatten);
}

function materialised(db: DB, scope: Scope): FlatAssignment[] {
  const filter = scope === "all" ? "" : `WHERE employee_id IN (SELECT value FROM json_each(?))`;
  const rows = db
    .prepare(
      `SELECT employee_id AS employeeId, policy_type_id AS policyTypeId, policy_id AS policyId,
              rule_id AS ruleId, rule_version AS ruleVersion FROM assignments ${filter}`,
    )
    .all(...(scope === "all" ? [] : [JSON.stringify(scope)])) as FlatAssignment[];
  return rows;
}

export function reconcile(db: DB, scope: Scope, changeId: number | null): AssignmentDiff {
  if (Array.isArray(scope) && scope.length === 0) return { added: [], removed: [], reattributed: [] };
  const asOf = getClock(db);
  const now = nowISO();

  return db.transaction(() => {
    const diff = diffAssignments(materialised(db, scope), resolveFlat(db, asOf, scope));

    const insert = db.prepare(
      `INSERT INTO assignments (employee_id, policy_type_id, policy_id, rule_id, rule_version, assigned_since) VALUES (?,?,?,?,?,?)`,
    );
    const remove = db.prepare(`DELETE FROM assignments WHERE employee_id = ? AND policy_type_id = ? AND policy_id = ?`);
    const reattr = db.prepare(
      `UPDATE assignments SET rule_id = ?, rule_version = ? WHERE employee_id = ? AND policy_type_id = ? AND policy_id = ?`,
    );
    const event = db.prepare(
      `INSERT INTO assignment_events (at, as_of, employee_id, policy_type_id, policy_id, action, rule_id, rule_version, change_id)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    );

    for (const a of diff.removed) {
      remove.run(a.employeeId, a.policyTypeId, a.policyId);
      event.run(now, asOf, a.employeeId, a.policyTypeId, a.policyId, "removed", a.ruleId, a.ruleVersion, changeId);
    }
    for (const a of diff.added) {
      insert.run(a.employeeId, a.policyTypeId, a.policyId, a.ruleId, a.ruleVersion, asOf);
      event.run(now, asOf, a.employeeId, a.policyTypeId, a.policyId, "added", a.ruleId, a.ruleVersion, changeId);
    }
    for (const a of diff.reattributed) {
      reattr.run(a.ruleId, a.ruleVersion, a.employeeId, a.policyTypeId, a.policyId);
      event.run(now, asOf, a.employeeId, a.policyTypeId, a.policyId, "reattributed", a.ruleId, a.ruleVersion, changeId);
    }
    return diff;
  })();
}
