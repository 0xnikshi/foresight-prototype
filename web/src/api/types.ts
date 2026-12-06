/**
 * Shapes returned by the Hono API (src/api/app.ts). Kept by hand: the server is the source of truth,
 * these mirror what its routes return after presentDiff() has added display names.
 */

export type ISODate = string;
export type AttrValue = string | number | boolean | null;
export type Cardinality = "single" | "multi";
export type Tier = "override" | "rule" | "default";
export type Effect = "include" | "exclude";

export interface Attributes {
  department?: string;
  title?: string;
  country?: string;
  state?: string | null;
  employmentType?: string;
  payType?: string;
  managerId?: string | null;
  [key: string]: AttrValue | undefined;
}

export interface Derived {
  tenureYears: number;
  isManager: boolean;
  directReports: number;
}

/** GET /employees: everyone employed on the date; with ?upcoming=true also future hires (flagged by startsOn). */
export interface Person {
  id: string;
  name: string;
  hireDate: ISODate;
  attributes: Attributes;
  derived: Derived;
  groups: string[];
  startsOn?: ISODate;
}

export interface Policy {
  id: string;
  policyTypeId: string;
  name: string;
  description?: string;
}

export interface PolicyType {
  id: string;
  name: string;
  cardinality: Cardinality;
  defaultPolicyId: string | null;
  /** Everyone must hold a policy in this slot; the coverage check flags anyone without one. */
  required: boolean;
  policies: Policy[];
}

// ------------------------------------------------------------ Resolution

export interface RuleRef {
  ruleId: string | null;
  ruleVersion: number | null;
  ruleName: string;
  tier: Tier;
  effect: Effect;
  priority: number;
  condition: string;
}

export interface ResolvedPolicy {
  policyId: string;
  policyName: string;
  decidedBy: RuleRef;
  alsoGrantedBy: RuleRef[];
}

export interface SlotResolution {
  policyTypeId: string;
  policyTypeName: string;
  cardinality: Cardinality;
  policies: ResolvedPolicy[];
  rejected: Array<RuleRef & { policyId: string; policyName: string; reason: string }>;
  tieBroken: boolean;
}

export interface EmployeeSnapshot {
  employeeId: string;
  name: string;
  date: ISODate;
  hireDate: ISODate;
  attributes: Attributes;
  derived: Derived;
  groups: string[];
}

export interface EmployeeResolution {
  employeeId: string;
  employeeName: string;
  date: ISODate;
  snapshot: EmployeeSnapshot;
  slots: SlotResolution[];
}

export interface HistoryEntry {
  id: number;
  asOf: ISODate;
  policyTypeId: string;
  policyId: string;
  action: "added" | "removed" | "reattributed";
  ruleId: string | null;
  ruleVersion: number | null;
  actor: string | null;
  causeType: string | null;
  causeId: string | null;
  causeAction: string | null;
  causeAt: string | null;
}

export interface Explanation {
  employeeId: string;
  employeeName: string;
  date: ISODate;
  history: HistoryEntry[];
}

// ------------------------------------------------------------ Diffs, previews, command results

export interface PresentedAssignment {
  employeeId: string;
  policyTypeId: string;
  policyId: string;
  ruleId: string | null;
  ruleVersion: number | null;
  employeeName: string;
  policyName: string;
  policyTypeName: string;
  ruleName: string;
}

export interface PresentedDiff {
  added: PresentedAssignment[];
  removed: PresentedAssignment[];
  reattributed: PresentedAssignment[];
  summary: string;
}

/** Any `?dryRun=true` write: the assignment diff it would cause on `date`. */
export interface Preview {
  dryRun: true;
  date: ISODate;
  diff: PresentedDiff;
  warnings: string[];
}

/** Any real write: the change id and how it changed today's assignments. */
export interface CommandResult {
  changeId: number;
  scope: "all" | string[];
  assignments: PresentedDiff;
  warnings: string[];
}

export interface HirePreview {
  dryRun: true;
  resolution: EmployeeResolution;
  /**
   * Required slots the new hire would have empty, from their first day (or today, if backdated) onward: gaps
   * (no rule, no default) and deliberate exclusions, each with the span it lasts (`from`/`until`).
   */
  coverage: { gaps: CoverageSpan[]; excluded: CoverageSpan[] };
  impact: Preview;
}

// ------------------------------------------------------------ Rules

export type Selector =
  | { all: Selector[] }
  | { any: Selector[] }
  | { not: Selector }
  | { attr: string; op: string; value?: AttrValue | AttrValue[] }
  | { group: string }
  | { employees: string[] };

export interface RuleInput {
  name: string;
  policyId: string;
  tier: "override" | "rule";
  effect: Effect;
  priority: number;
  selector: Selector;
  effectiveFrom: ISODate;
  effectiveTo: ISODate | null;
}

export interface Rule extends RuleInput {
  id: string;
  version: number;
  policyName?: string;
  policyTypeId?: string;
  condition: string;
}

// ------------------------------------------------------------ Groups

export interface Group {
  id: string;
  name: string;
  members: { id: string; since: ISODate; until: ISODate | null }[];
  upcoming: { id: string; since: ISODate }[];
  rules: { id: string; name: string; policyId: string }[];
}

// ------------------------------------------------------------ Dashboard

export interface Stats {
  clock: ISODate;
  employees: number;
  managers: number;
  contractors: number;
  rules: number;
  overrides: number;
  exclusions: number;
  policyTypes: number;
  singleTypes: number;
  policies: number;
  assignments: number;
  fromDefaults: number;
  changes: number;
  events: number;
}

/**
 * A coverage entry in a change preview. `isNew`: caused by this change (false: it was already so).
 * `from`/`until`: when it starts and stops within the dates checked (`until` null: still so on the last one).
 */
export type CoverageSpan = CoverageEntry & { isNew: boolean; from: string; until: string | null };

/**
 * An attribute-change or rule preview: the diff, plus who would be left without a required policy.
 * Rule previews check every date from today to the rule's latest start/end, so a later start shows the gap
 * until then. `resolved`: gaps the change fixes, from the date it fixes them.
 */
export interface CoveragePreview extends Preview {
  coverage: { gaps: CoverageSpan[]; excluded: CoverageSpan[]; resolved: (CoverageEntry & { from: string })[] };
}

/** One employee missing a required policy type, and why. */
export interface CoverageEntry {
  employeeId: string;
  employeeName: string;
  policyTypeId: string;
  policyTypeName: string;
  reason: string;
}
export interface Coverage {
  date: ISODate;
  employees: number;
  requiredTypes: { id: string; name: string }[];
  /** No rule and no default: needs an admin. */
  gaps: CoverageEntry[];
  /** Emptied by an exclude rule on purpose: listed for review. */
  excluded: CoverageEntry[];
}

export interface UpcomingEntry {
  date: ISODate;
  causes: string[];
  diff: PresentedDiff;
}

// ------------------------------------------------------------ Audit

/** `account`: an admin unlocked an account locked after too many failed sign-ins (entity_id = username). */
export type EntityType = "employee" | "rule" | "group" | "group_membership" | "clock" | "reconcile" | "account";

/** One row of change_log: what was written, by whom, and the before/after values. */
export interface AuditChange {
  id: number;
  at: string;
  actor: string;
  entity_type: EntityType;
  entity_id: string;
  action: string;
  effective_date: ISODate | null;
  /** Logged snapshot before the write (shape depends on entity_type). */
  before: Record<string, any> | null;
  after: Record<string, any> | null;
}

/** One row of assignment_events joined with the change that caused it. */
export interface AssignmentEvent {
  id: number;
  at: string;
  as_of: ISODate;
  employee_id: string;
  policy_type_id: string;
  policy_id: string;
  action: "added" | "removed" | "reattributed";
  rule_id: string | null;
  rule_version: number | null;
  change_id: number;
  actor: string;
  cause_type: EntityType;
  cause_id: string;
  cause_action: string;
}

/** Error body returned by the API (validation errors carry zod issues). */
export interface ApiErrorBody {
  error: string;
  /** Machine-readable reason, e.g. "session_expired" or "unauthorized" on a 401. */
  code?: string;
  message?: string;
  issues?: { path: (string | number)[]; message: string }[];
}
