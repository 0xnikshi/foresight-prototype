/** Turns ids in diffs/events into names, so API consumers (and the admin UI) don't need extra lookups. */
import type { DB } from "../db/connection.js";
import type { AssignmentDiff } from "../domain/diff.js";
import type { FlatAssignment } from "../domain/resolver.js";

export function namer(db: DB) {
  const emp = new Map((db.prepare(`SELECT id, name FROM employees`).all() as { id: string; name: string }[]).map((r) => [r.id, r.name]));
  const pol = new Map((db.prepare(`SELECT id, name FROM policies`).all() as { id: string; name: string }[]).map((r) => [r.id, r.name]));
  const typ = new Map((db.prepare(`SELECT id, name FROM policy_types`).all() as { id: string; name: string }[]).map((r) => [r.id, r.name]));
  const rule = new Map(
    (
      db.prepare(`SELECT v.rule_id AS id, v.name FROM rule_versions v JOIN rules r ON r.id = v.rule_id AND r.current_version = v.version`).all() as {
        id: string;
        name: string;
      }[]
    ).map((r) => [r.id, r.name]),
  );
  return {
    assignment: <T extends FlatAssignment>(a: T) => ({
      ...a,
      employeeName: emp.get(a.employeeId) ?? a.employeeId,
      policyName: pol.get(a.policyId) ?? a.policyId,
      policyTypeName: typ.get(a.policyTypeId) ?? a.policyTypeId,
      ruleName: a.ruleId ? (rule.get(a.ruleId) ?? a.ruleId) : "Slot default",
    }),
  };
}

export function presentDiff(db: DB, diff: AssignmentDiff) {
  const n = namer(db);
  return {
    added: diff.added.map(n.assignment),
    removed: diff.removed.map(n.assignment),
    reattributed: diff.reattributed.map(n.assignment),
    summary: `${diff.added.length} added, ${diff.removed.length} removed, ${diff.reattributed.length} re-attributed`,
  };
}
