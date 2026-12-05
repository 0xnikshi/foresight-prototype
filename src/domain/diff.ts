import type { FlatAssignment } from "./resolver.js";

export interface AssignmentDiff {
  added: FlatAssignment[];
  removed: FlatAssignment[];
  /** Same policy, but a different rule is now responsible for it (matters for audit, not for the employee). */
  reattributed: Array<FlatAssignment & { previousRuleId: string | null; previousRuleVersion: number | null }>;
}

const key = (a: FlatAssignment) => `${a.employeeId}|${a.policyTypeId}|${a.policyId}`;

export function diffAssignments(before: FlatAssignment[], after: FlatAssignment[]): AssignmentDiff {
  const prev = new Map(before.map((a) => [key(a), a]));
  const next = new Map(after.map((a) => [key(a), a]));
  const diff: AssignmentDiff = { added: [], removed: [], reattributed: [] };
  for (const [k, a] of next) {
    const p = prev.get(k);
    if (!p) diff.added.push(a);
    else if (p.ruleId !== a.ruleId || p.ruleVersion !== a.ruleVersion)
      diff.reattributed.push({ ...a, previousRuleId: p.ruleId, previousRuleVersion: p.ruleVersion });
  }
  for (const [k, p] of prev) if (!next.has(k)) diff.removed.push(p);
  return diff;
}

export const isEmptyDiff = (d: AssignmentDiff) => !d.added.length && !d.removed.length && !d.reattributed.length;
