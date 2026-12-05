import { inRange } from "./dates.js";
import { describe, evaluate, type DescribeContext } from "./selector.js";
import {
  TIER_RANK,
  type Candidate,
  type EmployeeResolution,
  type EmployeeSnapshot,
  type Policy,
  type PolicyType,
  type ResolvedPolicy,
  type Rule,
  type RuleRef,
  type SlotResolution,
} from "./types.js";

/** Everything the resolver needs besides the employee. Loaded once per batch. */
export interface Catalog {
  policyTypes: PolicyType[];
  policies: Policy[];
  rules: Rule[];
  describe?: DescribeContext;
}

/**
 * Total order over candidates. This ordering is the whole precedence model:
 *   1. tier      override > rule > default
 *   2. priority  higher number wins (admins reorder rules in the UI)
 *   3. rule id   lower (older) id wins: a stable last-resort tie-breaker
 * Because it is total, resolution is deterministic regardless of load order.
 */
export function compareCandidates(a: RuleRef, b: RuleRef): number {
  return (
    TIER_RANK[b.tier] - TIER_RANK[a.tier] ||
    b.priority - a.priority ||
    (a.ruleId ?? "￿").localeCompare(b.ruleId ?? "￿")
  );
}

const TIER_LABEL = { override: "a manual override", rule: "an assignment rule", default: "the default" } as const;

/** An exclude rule cancels includes for the same policy at the same or lower tier. Deny wins within a tier. */
function excludes(exclude: Candidate, include: Candidate): boolean {
  return exclude.policyId === include.policyId && TIER_RANK[exclude.tier] >= TIER_RANK[include.tier];
}

export function resolveEmployee(snapshot: EmployeeSnapshot, catalog: Catalog): EmployeeResolution {
  const policyById = new Map(catalog.policies.map((p) => [p.id, p]));
  const ctx = catalog.describe ?? {};

  const toCandidate = (rule: Rule): Candidate | null => {
    const policy = policyById.get(rule.policyId);
    if (!policy) return null;
    return {
      ruleId: rule.id,
      ruleVersion: rule.version,
      ruleName: rule.name,
      tier: rule.tier,
      effect: rule.effect,
      priority: rule.priority,
      condition: describe(rule.selector, ctx),
      policyId: policy.id,
      policyName: policy.name,
    };
  };

  // 1. Match: which rules are in effect on the date and select this employee?
  const byType = new Map<string, Candidate[]>();
  for (const rule of catalog.rules) {
    if (!inRange(snapshot.date, rule.effectiveFrom, rule.effectiveTo)) continue;
    if (!evaluate(rule.selector, snapshot)) continue;
    const c = toCandidate(rule);
    if (!c) continue;
    const typeId = policyById.get(c.policyId)!.policyTypeId;
    if (!byType.has(typeId)) byType.set(typeId, []);
    byType.get(typeId)!.push(c);
  }

  // 2. Decide each slot according to its cardinality.
  const slots: SlotResolution[] = [...catalog.policyTypes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((type) => {
      const matched = (byType.get(type.id) ?? []).sort(compareCandidates);
      return type.cardinality === "single"
        ? resolveSingle(type, matched, policyById)
        : resolveMulti(type, matched);
    });

  return { employeeId: snapshot.employeeId, employeeName: snapshot.name, date: snapshot.date, snapshot, slots };
}

function splitExcluded(matched: Candidate[]) {
  const excl = matched.filter((c) => c.effect === "exclude");
  const live: Candidate[] = [];
  const rejected: SlotResolution["rejected"] = [];
  for (const c of matched) {
    if (c.effect === "exclude") continue;
    const by = excl.find((e) => excludes(e, c));
    if (by) rejected.push({ ...c, reason: `Excluded by rule "${by.ruleName}" (${by.condition})` });
    else live.push(c);
  }
  return { excl, live, rejected };
}

function resolveSingle(type: PolicyType, matched: Candidate[], policyById: Map<string, Policy>): SlotResolution {
  const { excl, live, rejected } = splitExcluded(matched);
  const base = { policyTypeId: type.id, policyTypeName: type.name, cardinality: type.cardinality } as const;

  let winner: Candidate | undefined = live[0];
  if (!winner && type.defaultPolicyId) {
    const p = policyById.get(type.defaultPolicyId);
    const def: Candidate | undefined = p && {
      ruleId: null,
      ruleVersion: null,
      ruleName: `Default for ${type.name}`,
      tier: "default",
      effect: "include",
      priority: 0,
      condition: "no other rule matched",
      policyId: p.id,
      policyName: p.name,
    };
    if (def) {
      const by = excl.find((e) => excludes(e, def));
      if (by) rejected.push({ ...def, reason: `Excluded by rule "${by.ruleName}"` });
      else winner = def;
    }
  }
  if (!winner) return { ...base, policies: [], rejected, tieBroken: false };

  const runnerUp = live[1];
  const tieBroken = !!runnerUp && runnerUp.tier === winner.tier && runnerUp.priority === winner.priority && runnerUp.policyId !== winner.policyId;

  const alsoGrantedBy: RuleRef[] = [];
  for (const c of live.slice(1)) {
    if (c.policyId === winner.policyId) {
      alsoGrantedBy.push(strip(c));
      continue;
    }
    const why =
      c.tier !== winner.tier
        ? `"${winner.ruleName}" is ${TIER_LABEL[winner.tier]}, which outranks ${TIER_LABEL[c.tier]}`
        : c.priority !== winner.priority
          ? `"${winner.ruleName}" has higher priority (${winner.priority} > ${c.priority})`
          : `Tie at priority ${c.priority}: "${winner.ruleName}" wins because its rule id is older (${winner.ruleId} < ${c.ruleId})`;
    rejected.push({ ...c, reason: `Only one ${type.name} allowed; ${why}` });
  }

  const resolved: ResolvedPolicy = { policyId: winner.policyId, policyName: winner.policyName, decidedBy: strip(winner), alsoGrantedBy };
  return { ...base, policies: [resolved], rejected, tieBroken };
}

function resolveMulti(type: PolicyType, matched: Candidate[]): SlotResolution {
  const { live, rejected } = splitExcluded(matched);
  const byPolicy = new Map<string, Candidate[]>();
  for (const c of live) {
    if (!byPolicy.has(c.policyId)) byPolicy.set(c.policyId, []);
    byPolicy.get(c.policyId)!.push(c);
  }
  const policies: ResolvedPolicy[] = [...byPolicy.values()]
    .map(([first, ...rest]) => ({
      policyId: first!.policyId,
      policyName: first!.policyName,
      decidedBy: strip(first!),
      alsoGrantedBy: rest.map(strip),
    }))
    .sort((a, b) => a.policyId.localeCompare(b.policyId));
  return { policyTypeId: type.id, policyTypeName: type.name, cardinality: "multi", policies, rejected, tieBroken: false };
}

function strip(c: Candidate): RuleRef {
  const { policyId: _p, policyName: _n, ...ref } = c;
  return ref;
}

/** Flatten to (slot, policy) pairs: the shape that gets materialised and diffed. */
export function flatten(res: EmployeeResolution) {
  return res.slots.flatMap((s) =>
    s.policies.map((p) => ({
      employeeId: res.employeeId,
      policyTypeId: s.policyTypeId,
      policyId: p.policyId,
      ruleId: p.decidedBy.ruleId,
      ruleVersion: p.decidedBy.ruleVersion,
    })),
  );
}

export type FlatAssignment = ReturnType<typeof flatten>[number];
