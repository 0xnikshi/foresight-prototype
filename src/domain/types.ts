/**
 * Core domain types. Everything in src/domain is pure (no I/O), so the
 * resolver can be used for live reads, previews ("what if"), and
 * reconciliation with exactly the same logic.
 */

/** ISO calendar date, e.g. "2026-12-05". Ranges are half-open: [from, to). */
export type ISODate = string;

export type Cardinality = "single" | "multi";

/**
 * A policy type is a "slot" on the employee. `single` slots hold exactly one
 * policy (pay schedule, vacation policy); `multi` slots hold a set (apps, trainings).
 * "One time-off policy per category" is modelled as one slot per category
 * (timeoff.vacation, timeoff.sick), which keeps cardinality a property of the slot.
 */
export interface PolicyType {
  id: string;
  name: string;
  cardinality: Cardinality;
  /** Fallback for single slots when no rule matches (e.g. everyone needs a pay schedule). */
  defaultPolicyId: string | null;
  /**
   * Every employee must hold a policy in this slot (pay schedule, holiday calendar …). The resolver ignores it;
   * the coverage check flags anyone left without one. Eligibility slots (retirement, shift policy) aren't required.
   */
  required: boolean;
}

export interface Policy {
  id: string;
  policyTypeId: string;
  name: string;
  description?: string;
}

/** Scalar attribute values an employee snapshot may carry. */
export type AttrValue = string | number | boolean | null;

/**
 * Everything the selector language can see about an employee on one date.
 * `attributes` holds stored (effective-dated) facts; `derived` holds facts
 * computed for the date (tenure, isManager) so they never go stale.
 */
export interface EmployeeSnapshot {
  employeeId: string;
  name: string;
  date: ISODate;
  hireDate: ISODate;
  attributes: Record<string, AttrValue>;
  derived: {
    tenureYears: number;
    isManager: boolean;
    directReports: number;
  };
  groups: string[];
}

// ---------------------------------------------------------------- Selectors

export type CompareOp = "eq" | "neq" | "in" | "notIn" | "gt" | "gte" | "lt" | "lte" | "exists";

/**
 * A small, serialisable boolean expression language. It is deliberately
 * data (JSON), not code: it can be stored, versioned, diffed, rendered as
 * English for admins, and analysed (e.g. "which attributes does this rule read?").
 */
export type Selector =
  | { all: Selector[] } // AND; `{all: []}` matches everyone
  | { any: Selector[] } // OR
  | { not: Selector }
  | { attr: string; op: CompareOp; value?: AttrValue | AttrValue[] }
  | { group: string } // member of a group on the date
  | { employees: string[] }; // explicit list (manual assignment)

// ---------------------------------------------------------------- Rules

/**
 * Precedence tiers, highest first. A manual override always beats an
 * attribute rule, which always beats the slot default. Within a tier,
 * higher `priority` wins. Ties break on lowest rule id (oldest rule), and
 * the result is flagged so the admin can see it.
 */
export type Tier = "override" | "rule" | "default";
export const TIER_RANK: Record<Tier, number> = { override: 2, rule: 1, default: 0 };

/** include = grant the policy; exclude = deny it (multi slots: deny always wins). */
export type Effect = "include" | "exclude";

export interface Rule {
  id: string;
  version: number;
  name: string;
  policyId: string;
  tier: Exclude<Tier, "default">;
  effect: Effect;
  priority: number;
  selector: Selector;
  /** Business-time window during which the rule applies. */
  effectiveFrom: ISODate;
  effectiveTo: ISODate | null;
}

// ---------------------------------------------------------------- Resolution output

export interface RuleRef {
  ruleId: string | null; // null for slot defaults
  ruleVersion: number | null;
  ruleName: string;
  tier: Tier;
  effect: Effect;
  priority: number;
  /** Human-readable form of the selector, e.g. `department is "Engineering" AND tenure ≥ 2 years`. */
  condition: string;
}

export interface Candidate extends RuleRef {
  policyId: string;
  policyName: string;
}

export interface ResolvedPolicy {
  policyId: string;
  policyName: string;
  /** The rule that decided this assignment. */
  decidedBy: RuleRef;
  /** Other matching rules that also granted it (multi slots). */
  alsoGrantedBy: RuleRef[];
}

export interface SlotResolution {
  policyTypeId: string;
  policyTypeName: string;
  cardinality: Cardinality;
  policies: ResolvedPolicy[];
  /** Rules that matched but did not take effect, with the reason. Powers "why not?". */
  rejected: Array<Candidate & { reason: string }>;
  /** True when the single-slot winner was decided by the id tie-breaker; worth flagging to admins. */
  tieBroken: boolean;
}

export interface EmployeeResolution {
  employeeId: string;
  employeeName: string;
  date: ISODate;
  snapshot: EmployeeSnapshot;
  slots: SlotResolution[];
}
