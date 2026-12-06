/**
 * Write side. Every command follows the same shape, inside one transaction:
 *   1. validate + apply the input change (effective-dated, never destructive)
 *   2. append to change_log (who / what / before / after)
 *   3. work out which employees could be affected (scope)
 *   4. reconcile that scope -> assignment diff + assignment_events
 *
 * Previews run the *same* command inside withRollback(), so "what would change"
 * is computed by the exact code that would make the change.
 */
import { withRollback, type DB } from "../db/connection.js";
import { getClock, getEmployee, getRule, getRules, loadSnapshots } from "../db/repo.js";
import { nowISO } from "../db/wallclock.js";
import { diffAssignments, type AssignmentDiff } from "../domain/diff.js";
import { tenureCrossing } from "../domain/dates.js";
import { evaluate, inputsOf, tenureThresholds } from "../domain/selector.js";
import type { AttrValue, ISODate, Rule, Selector } from "../domain/types.js";
import { unlockUser } from "./auth.js";
import { compareCoverage, coverageIn, type ChangeCoverage } from "./coverage.js";
import { changeDates, lastScheduledDate } from "./forecast.js";
import { reconcile, resolveFlat, type Scope } from "./reconciler.js";

export class CommandError extends Error {
  constructor(
    message: string,
    public status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

export interface CommandResult {
  changeId: number;
  /** Who was recomputed: "all", or a list of employee ids. */
  scope: Scope;
  /** Changes to *today's* assignments (future-dated changes show up when the clock reaches them). */
  assignments: AssignmentDiff;
  warnings: string[];
}

interface LogEntry {
  actor: string;
  entityType: "employee" | "rule" | "group" | "group_membership" | "clock" | "reconcile" | "account";
  entityId: string;
  action: string;
  effectiveDate?: ISODate | null;
  before?: unknown;
  after?: unknown;
}

function logChange(db: DB, e: LogEntry): number {
  const r = db
    .prepare(
      `INSERT INTO change_log (at, actor, entity_type, entity_id, action, effective_date, before, after) VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(
      nowISO(),
      e.actor,
      e.entityType,
      e.entityId,
      e.action,
      e.effectiveDate ?? null,
      e.before === undefined ? null : JSON.stringify(e.before),
      e.after === undefined ? null : JSON.stringify(e.after),
    );
  return Number(r.lastInsertRowid);
}

function run(db: DB, fn: () => { changeId: number; scope: Scope; warnings?: string[] }): CommandResult {
  return db.transaction(() => {
    const { changeId, scope, warnings = [] } = fn();
    return { changeId, scope, assignments: reconcile(db, scope, changeId), warnings };
  })();
}

// ------------------------------------------------------------------ Employees

export interface HireInput {
  id: string;
  name: string;
  hireDate: ISODate;
  attributes: Record<string, AttrValue>;
}

function applyHire(db: DB, input: HireInput, actor: string) {
  if (getEmployee(db, input.id)) throw new CommandError(`Employee ${input.id} already exists`, 409);
  db.prepare(`INSERT INTO employees (id, name, hire_date) VALUES (?,?,?)`).run(input.id, input.name, input.hireDate);
  db.prepare(`INSERT INTO employee_versions (employee_id, valid_from, valid_to, attributes) VALUES (?,?,NULL,?)`).run(
    input.id,
    input.hireDate,
    JSON.stringify(input.attributes),
  );
  const changeId = logChange(db, {
    actor,
    entityType: "employee",
    entityId: input.id,
    action: "hired",
    effectiveDate: input.hireDate,
    after: input,
  });
  const mgr = input.attributes.managerId;
  return { changeId, scope: [input.id, ...(typeof mgr === "string" ? [mgr] : [])] };
}

export const hireEmployee = (db: DB, input: HireInput, actor: string) => run(db, () => applyHire(db, input, actor));

export interface UpdateInput {
  effectiveDate: ISODate;
  changes: Record<string, AttrValue>;
}

/**
 * Apply attribute changes from `effectiveDate` onwards. The version covering that
 * date is split in two, and the changed keys are applied to every version from
 * then on. History before the date is never rewritten.
 */
function applyUpdate(db: DB, id: string, input: UpdateInput, actor: string) {
  const emp = getEmployee(db, id);
  if (!emp) throw new CommandError(`Employee ${id} not found`, 404);
  const { effectiveDate: d, changes } = input;
  if (d < emp.hireDate) throw new CommandError(`effectiveDate ${d} is before hire date ${emp.hireDate}`);
  const covering = emp.versions.find((v) => v.validFrom <= d && (v.validTo === null || d < v.validTo));
  if (!covering) throw new CommandError(`Employee ${id} is not employed on ${d}`);

  if (covering.validFrom < d) {
    db.prepare(`UPDATE employee_versions SET valid_to = ? WHERE employee_id = ? AND valid_from = ?`).run(d, id, covering.validFrom);
    db.prepare(`INSERT INTO employee_versions (employee_id, valid_from, valid_to, attributes) VALUES (?,?,?,?)`).run(
      id,
      d,
      covering.validTo,
      JSON.stringify(covering.attributes),
    );
  }
  const later = db
    .prepare(`SELECT valid_from, attributes FROM employee_versions WHERE employee_id = ? AND valid_from >= ?`)
    .all(id, d) as { valid_from: string; attributes: string }[];
  for (const v of later) {
    const next = { ...(JSON.parse(v.attributes) as Record<string, AttrValue>), ...changes };
    db.prepare(`UPDATE employee_versions SET attributes = ? WHERE employee_id = ? AND valid_from = ?`).run(
      JSON.stringify(next),
      id,
      v.valid_from,
    );
  }

  const before = Object.fromEntries(Object.keys(changes).map((k) => [k, covering.attributes[k] ?? null]));
  const changeId = logChange(db, { actor, entityType: "employee", entityId: id, action: "updated", effectiveDate: d, before, after: changes });

  // Scope: this employee, plus old/new manager if the reporting line moved (their isManager may flip).
  const scope = new Set<string>();
  const readByRules = new Set(getRules(db).flatMap((r) => [...inputsOf(r.selector).attrs]));
  if (Object.keys(changes).some((k) => readByRules.has(k))) scope.add(id);
  if ("managerId" in changes) {
    for (const m of [before.managerId, changes.managerId]) if (typeof m === "string") scope.add(m);
  }
  return { changeId, scope: [...scope] };
}

export const updateEmployee = (db: DB, id: string, input: UpdateInput, actor: string) =>
  run(db, () => applyUpdate(db, id, input, actor));

function applyTermination(db: DB, id: string, date: ISODate, actor: string) {
  const emp = getEmployee(db, id);
  if (!emp) throw new CommandError(`Employee ${id} not found`, 404);
  const covering = emp.versions.find((v) => v.validFrom <= date && (v.validTo === null || date < v.validTo));
  if (!covering) throw new CommandError(`Employee ${id} is not employed on ${date}`);
  // Employment ends at `date` (half-open: not employed on `date`). Drop later versions, close the open one.
  db.prepare(`DELETE FROM employee_versions WHERE employee_id = ? AND valid_from >= ?`).run(id, date);
  db.prepare(`UPDATE employee_versions SET valid_to = ? WHERE employee_id = ? AND valid_from < ? AND (valid_to IS NULL OR valid_to > ?)`).run(date, id, date, date);
  db.prepare(`UPDATE group_memberships SET valid_to = ? WHERE employee_id = ? AND (valid_to IS NULL OR valid_to > ?)`).run(date, id, date);
  const changeId = logChange(db, { actor, entityType: "employee", entityId: id, action: "terminated", effectiveDate: date });
  const mgr = covering.attributes.managerId;
  return { changeId, scope: [id, ...(typeof mgr === "string" ? [mgr] : [])] };
}

export const terminateEmployee = (db: DB, id: string, date: ISODate, actor: string) =>
  run(db, () => applyTermination(db, id, date, actor));

// ------------------------------------------------------------------ Rules

export type RuleInput = Omit<Rule, "id" | "version">;

/** Employees a selector can possibly match, if it is bounded by an explicit list; otherwise "all". */
function boundedTo(sel: Selector): string[] | null {
  if ("employees" in sel) return sel.employees;
  if ("all" in sel) for (const c of sel.all) if ("employees" in c) return c.employees;
  return null;
}

function ruleScope(...sels: Selector[]): Scope {
  const ids = new Set<string>();
  for (const s of sels) {
    const b = boundedTo(s);
    if (!b) return "all";
    b.forEach((id) => ids.add(id));
  }
  return [...ids];
}

function nextRuleId(db: DB): string {
  const row = db.prepare(`SELECT MAX(CAST(SUBSTR(id, 3) AS INTEGER)) AS n FROM rules WHERE id LIKE 'R-%'`).get() as { n: number | null };
  return `R-${String((row.n ?? 0) + 1).padStart(3, "0")}`;
}

/**
 * Warn (don't block) when a single-slot rule ties on tier+priority with another
 * rule for a different policy in the same slot *and* both match someone today.
 * The id tie-breaker keeps results deterministic, but an admin should choose.
 */
function priorityWarnings(db: DB, rule: Rule): string[] {
  const typeOf = db.prepare(`SELECT policy_type_id AS t, (SELECT cardinality FROM policy_types WHERE id = policy_type_id) AS c FROM policies WHERE id = ?`);
  const mine = typeOf.get(rule.policyId) as { t: string; c: string } | undefined;
  if (!mine) throw new CommandError(`Policy ${rule.policyId} not found`, 404);
  if (mine.c !== "single" || rule.effect !== "include") return [];
  const rivals = getRules(db)
    .filter((r) => r.id !== rule.id && r.effect === "include" && r.tier === rule.tier && r.priority === rule.priority && r.policyId !== rule.policyId)
    .filter((r) => (typeOf.get(r.policyId) as { t: string }).t === mine.t);
  if (!rivals.length) return [];
  const people = loadSnapshots(db, getClock(db)).filter((s) => evaluate(rule.selector, s));
  return rivals.flatMap((r) => {
    const both = people.filter((s) => evaluate(r.selector, s));
    if (!both.length) return [];
    const winner = r.id < rule.id ? r : rule;
    return [
      `Ties with "${r.name}" (${r.id}) at priority ${r.priority} for ${both.length} employee(s) (${both.map((s) => s.name).join(", ")}). ` +
        `"${winner.name}" wins on the rule-id tie-breaker; set different priorities to make the intent explicit.`,
    ];
  });
}

function insertVersion(db: DB, id: string, version: number, r: RuleInput, actor: string) {
  db.prepare(
    `INSERT INTO rule_versions (rule_id, version, name, policy_id, tier, effect, priority, selector, effective_from, effective_to, recorded_at, recorded_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, version, r.name, r.policyId, r.tier, r.effect, r.priority, JSON.stringify(r.selector), r.effectiveFrom, r.effectiveTo, nowISO(), actor);
}

function applyCreateRule(db: DB, input: RuleInput, actor: string, id = nextRuleId(db)) {
  if (input.effectiveTo && input.effectiveTo <= input.effectiveFrom) throw new CommandError("effectiveTo must be after effectiveFrom");
  const rule: Rule = { ...input, id, version: 1 };
  const warnings = priorityWarnings(db, rule);
  db.prepare(`INSERT INTO rules (id, current_version) VALUES (?, 1)`).run(id);
  insertVersion(db, id, 1, input, actor);
  const changeId = logChange(db, { actor, entityType: "rule", entityId: id, action: "created", effectiveDate: input.effectiveFrom, after: rule });
  return { changeId, scope: ruleScope(input.selector), warnings, ruleId: id };
}

export function createRule(db: DB, input: RuleInput, actor: string, id?: string) {
  let ruleId = "";
  const result = run(db, () => {
    const r = applyCreateRule(db, input, actor, id);
    ruleId = r.ruleId;
    return r;
  });
  return { ...result, ruleId };
}

function applyUpdateRule(db: DB, id: string, patch: Partial<RuleInput>, actor: string) {
  const current = getRule(db, id);
  if (!current || current.deleted) throw new CommandError(`Rule ${id} not found`, 404);
  const { id: _i, version, deleted: _d, ...prev } = current;
  const next: RuleInput = { ...prev, ...patch };
  if (next.effectiveTo && next.effectiveTo <= next.effectiveFrom) throw new CommandError("effectiveTo must be after effectiveFrom");
  const warnings = priorityWarnings(db, { ...next, id, version: version + 1 });
  insertVersion(db, id, version + 1, next, actor);
  db.prepare(`UPDATE rules SET current_version = ? WHERE id = ?`).run(version + 1, id);
  const changeId = logChange(db, { actor, entityType: "rule", entityId: id, action: "updated", effectiveDate: next.effectiveFrom, before: current, after: { ...next, id, version: version + 1 } });
  return { changeId, scope: ruleScope(prev.selector, next.selector), warnings };
}

export const updateRule = (db: DB, id: string, patch: Partial<RuleInput>, actor: string) =>
  run(db, () => applyUpdateRule(db, id, patch, actor));

function applyDeleteRule(db: DB, id: string, actor: string) {
  const current = getRule(db, id);
  if (!current || current.deleted) throw new CommandError(`Rule ${id} not found`, 404);
  db.prepare(`UPDATE rules SET deleted_at = ? WHERE id = ?`).run(nowISO(), id);
  const changeId = logChange(db, { actor, entityType: "rule", entityId: id, action: "deleted", before: current });
  return { changeId, scope: ruleScope(current.selector) };
}

export const deleteRule = (db: DB, id: string, actor: string) => run(db, () => applyDeleteRule(db, id, actor));

// ------------------------------------------------------------------ Groups

type GroupRow = { id: string; name: string; deleted_at: string | null };
const getGroup = (db: DB, id: string) => db.prepare(`SELECT id, name, deleted_at FROM groups WHERE id = ?`).get(id) as GroupRow | undefined;
/** Current rules whose selector mentions the group. */
export const rulesUsingGroup = (db: DB, groupId: string) => getRules(db).filter((r) => inputsOf(r.selector).groups.has(groupId));

/** Groups are plain labels until a rule references them, so creating, renaming or deleting one never changes assignments (scope: nobody). */
export function createGroup(db: DB, input: { id: string; name: string }, actor: string): CommandResult {
  return run(db, () => {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(input.id)) throw new CommandError("Group id must be lowercase letters, digits and dashes, e.g. 'sales-leads'");
    if (!input.name.trim()) throw new CommandError("Group name is required");
    if (getGroup(db, input.id)) throw new CommandError(`Group ${input.id} already exists`, 409);
    db.prepare(`INSERT INTO groups (id, name) VALUES (?, ?)`).run(input.id, input.name.trim());
    return { changeId: logChange(db, { actor, entityType: "group", entityId: input.id, action: "created", after: input }), scope: [] };
  });
}

export function renameGroup(db: DB, id: string, name: string, actor: string): CommandResult {
  return run(db, () => {
    const g = getGroup(db, id);
    if (!g || g.deleted_at) throw new CommandError(`Group ${id} not found`, 404);
    if (!name.trim()) throw new CommandError("Group name is required");
    db.prepare(`UPDATE groups SET name = ? WHERE id = ?`).run(name.trim(), id);
    return { changeId: logChange(db, { actor, entityType: "group", entityId: id, action: "renamed", before: { name: g.name }, after: { name: name.trim() } }), scope: [] };
  });
}

/** Refused while a rule references the group or anyone is (or will be) a member, so deleting can never silently change assignments. */
export function deleteGroup(db: DB, id: string, actor: string): CommandResult {
  return run(db, () => {
    const g = getGroup(db, id);
    if (!g || g.deleted_at) throw new CommandError(`Group ${id} not found`, 404);
    const using = rulesUsingGroup(db, id);
    if (using.length) throw new CommandError(`Group ${id} is used by ${using.map((r) => r.id).join(", ")}. Change or delete those rules first.`, 409);
    const members = db.prepare(`SELECT COUNT(*) AS n FROM group_memberships WHERE group_id = ? AND (valid_to IS NULL OR valid_to > ?)`).get(id, getClock(db)) as { n: number };
    if (members.n) throw new CommandError(`Group ${id} still has ${members.n} current or scheduled member(s). Remove them first.`, 409);
    db.prepare(`UPDATE groups SET deleted_at = ? WHERE id = ?`).run(nowISO(), id);
    return { changeId: logChange(db, { actor, entityType: "group", entityId: id, action: "deleted", before: { name: g.name } }), scope: [] };
  });
}

function groupScope(db: DB, groupId: string, employeeId: string): string[] {
  const referenced = getRules(db).some((r) => inputsOf(r.selector).groups.has(groupId));
  return referenced ? [employeeId] : [];
}

function applyAddMember(db: DB, groupId: string, employeeId: string, date: ISODate, actor: string) {
  if (!getGroup(db, groupId) || getGroup(db, groupId)!.deleted_at) throw new CommandError(`Group ${groupId} not found`, 404);
  if (!getEmployee(db, employeeId)) throw new CommandError(`Employee ${employeeId} not found`, 404);
  const open = db
    .prepare(`SELECT 1 FROM group_memberships WHERE group_id = ? AND employee_id = ? AND (valid_to IS NULL OR valid_to > ?)`)
    .get(groupId, employeeId, date);
  if (open) throw new CommandError(`${employeeId} is already a member of ${groupId}`, 409);
  db.prepare(`INSERT INTO group_memberships (group_id, employee_id, valid_from, valid_to) VALUES (?,?,?,NULL)`).run(groupId, employeeId, date);
  const changeId = logChange(db, { actor, entityType: "group_membership", entityId: `${groupId}/${employeeId}`, action: "added", effectiveDate: date });
  return { changeId, scope: groupScope(db, groupId, employeeId) };
}

export const addGroupMember = (db: DB, groupId: string, employeeId: string, date: ISODate, actor: string) =>
  run(db, () => applyAddMember(db, groupId, employeeId, date, actor));

function applyRemoveMember(db: DB, groupId: string, employeeId: string, date: ISODate, actor: string) {
  const r = db
    .prepare(`UPDATE group_memberships SET valid_to = ? WHERE group_id = ? AND employee_id = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to > ?)`)
    .run(date, groupId, employeeId, date, date);
  if (r.changes === 0) throw new CommandError(`${employeeId} is not a member of ${groupId} on ${date}`, 404);
  const changeId = logChange(db, { actor, entityType: "group_membership", entityId: `${groupId}/${employeeId}`, action: "removed", effectiveDate: date });
  return { changeId, scope: groupScope(db, groupId, employeeId) };
}

export const removeGroupMember = (db: DB, groupId: string, employeeId: string, date: ISODate, actor: string) =>
  run(db, () => applyRemoveMember(db, groupId, employeeId, date, actor));

// ------------------------------------------------------------------ Time

/**
 * Advance the system clock and sweep everyone. This is the nightly job: it is
 * what picks up tenure thresholds, future-dated attribute changes and rules
 * whose effective window opens or closes. Nothing else needs to remember them.
 */
export function setClock(db: DB, date: ISODate, actor: string): CommandResult {
  return run(db, () => {
    const before = getClock(db);
    db.prepare(`INSERT INTO system_state (key, value) VALUES ('clock', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(date);
    const changeId = logChange(db, { actor, entityType: "clock", entityId: "clock", action: "advanced", effectiveDate: date, before, after: date });
    return { changeId, scope: "all" };
  });
}

/** Full recompute-and-diff. Should report no changes when event-driven scoping is correct, so it doubles as a drift check. */
export function reconcileAll(db: DB, actor: string): CommandResult {
  return run(db, () => ({ changeId: logChange(db, { actor, entityType: "reconcile", entityId: "all", action: "full_sweep" }), scope: "all" }));
}

// ------------------------------------------------------------------ Previews

export interface Preview {
  /** The date the change is evaluated at: its effective date, or today if that is in the past. */
  date: ISODate;
  diff: AssignmentDiff;
  warnings: string[];
}

/**
 * Generic dry run: resolve `scope` at `date`, apply `mutate` inside a rolled-back
 * transaction, resolve again, and diff. Uses no preview-specific logic.
 */
function preview(db: DB, date: ISODate, scope: Scope, mutate: () => { warnings?: string[] } | void): Preview {
  return previewWith(db, date, scope, mutate, () => undefined).preview;
}

/** `preview`, plus `inspect()` run before the change and again inside the rolled-back transaction after it. */
function previewWith<T>(db: DB, date: ISODate, scope: Scope, mutate: () => { warnings?: string[] } | void, inspect: () => T) {
  const before = resolveFlat(db, date, scope);
  const was = inspect();
  const { after, now, warnings } = withRollback(db, () => {
    const r = mutate();
    return { after: resolveFlat(db, date, scope), now: inspect(), warnings: (r && r.warnings) || [] };
  });
  return { preview: { date, diff: diffAssignments(before, after), warnings } as Preview, before: was, after: now };
}

const atLeastToday = (db: DB, d: ISODate) => (d > getClock(db) ? d : getClock(db));

/**
 * The hire's diff (them and their manager), plus their own coverage from their first day onward (today, if the
 * hire is backdated). After the last scheduled date in the data their policies can only change when their tenure
 * crosses a threshold some rule uses, so checking up to the later of those, on every date in between, covers
 * every state they will be in: e.g. a rule that ends after they start, or one that only covers their first year.
 */
export function previewHire(db: DB, input: HireInput, actor: string): CoveragePreview {
  const mgr = input.attributes.managerId;
  const thresholds = [...new Set(getRules(db).flatMap((r) => tenureThresholds(r.selector)))];
  const bounds = [lastScheduledDate(db), ...thresholds.flatMap((t) => tenureCrossing(input.hireDate, t))];
  const scope = [input.id, ...(typeof mgr === "string" ? [mgr] : [])];
  const opts = { from: atLeastToday(db, input.hireDate), coverageScope: [input.id] };
  return previewWindowCoverage(db, input.hireDate, scope, bounds, () => void applyHire(db, input, actor), opts);
}

/** A preview that also says who would be left without a required policy (and whose gap it fixes). */
export type CoveragePreview = Preview & { coverage: ChangeCoverage };

/**
 * `preview` plus coverage of `scope` before and after the change, checked on every date from today to the
 * latest of `date` and the change's boundaries (`bounds`), not just on `date`.
 *  - Rules: the old and new `effectiveFrom`/`effectiveTo`. Moving "US holiday calendar" to start next June
 *    leaves US staff without one until then, and an earlier end date leaves them without one from that date;
 *    neither shows on the start date alone.
 *  - Group membership and termination: their effective date, so gaps that exist meanwhile are reported with
 *    their span, and a gap the change opens is dated from when it takes effect.
 * Coverage only changes when an effective-dated input does, so today plus each `changeDates` date in the
 * window (and the change's own new boundaries, which exist only inside the rollback) is every state there is.
 */
function previewWindowCoverage(
  db: DB,
  date: ISODate,
  scope: Scope,
  bounds: (ISODate | null)[],
  mutate: () => void,
  /** `from`: where the window starts (default today). `coverageScope`: whose coverage to check (default `scope`). */
  opts: { from?: ISODate; coverageScope?: Scope } = {},
): CoveragePreview {
  const start = opts.from ?? getClock(db);
  const known = bounds.filter((d): d is ISODate => d !== null);
  const end = [start, date, ...known].reduce((a, b) => (b > a ? b : a));
  const dates = [...new Set([start, ...changeDates(db, start, end).keys(), ...known.filter((d) => d > start && d <= end)])].sort();
  const inspect = () => dates.map((d) => coverageIn(db, d, opts.coverageScope ?? scope));
  const { preview: p, before, after } = previewWith(db, date, scope, mutate, inspect);
  return { ...p, coverage: compareCoverage(dates.map((d, i) => ({ date: d, before: before[i]!, after: after[i]! }))) };
}

export function previewUpdate(db: DB, id: string, input: UpdateInput, actor: string): CoveragePreview {
  const emp = getEmployee(db, id);
  if (!emp) throw new CommandError(`Employee ${id} not found`, 404);
  const date = atLeastToday(db, input.effectiveDate);
  const current = emp.versions.find((v) => v.validFrom <= date && (v.validTo === null || date < v.validTo));
  const scope = [id];
  if ("managerId" in input.changes)
    for (const m of [current?.attributes.managerId, input.changes.managerId]) if (typeof m === "string") scope.push(m);
  // Coverage is checked for the person themselves (e.g. relocating to a country with no holiday-calendar rule).
  const { preview: p, before, after } = previewWith(db, date, scope, () => void applyUpdate(db, id, input, actor), () => coverageIn(db, date, [id]));
  return { ...p, coverage: compareCoverage([{ date, before, after }]) };
}

// Rule previews check coverage company-wide: deleting "US holiday calendar" leaves every US employee without one.
export function previewRuleCreate(db: DB, input: RuleInput, actor: string): CoveragePreview {
  const bounds = [input.effectiveFrom, input.effectiveTo ?? null];
  return previewWindowCoverage(db, atLeastToday(db, input.effectiveFrom), "all", bounds, () => void applyCreateRule(db, input, actor));
}

export function previewRuleUpdate(db: DB, id: string, patch: Partial<RuleInput>, actor: string): CoveragePreview {
  const current = getRule(db, id);
  if (!current) throw new CommandError(`Rule ${id} not found`, 404);
  const from = patch.effectiveFrom ?? current.effectiveFrom;
  const to = patch.effectiveTo === undefined ? current.effectiveTo : patch.effectiveTo;
  const bounds = [current.effectiveFrom, current.effectiveTo, from, to];
  return previewWindowCoverage(db, atLeastToday(db, from), "all", bounds, () => void applyUpdateRule(db, id, patch, actor));
}

export function previewRuleDelete(db: DB, id: string, actor: string): CoveragePreview {
  const current = getRule(db, id);
  if (!current) throw new CommandError(`Rule ${id} not found`, 404);
  return previewWindowCoverage(db, getClock(db), "all", [current.effectiveFrom, current.effectiveTo], () => {
    applyDeleteRule(db, id, actor);
  });
}

// Membership and termination previews check coverage for the people the change touches, from today to its date.
export function previewAddMember(db: DB, groupId: string, employeeId: string, date: ISODate, actor: string): CoveragePreview {
  return previewWindowCoverage(db, atLeastToday(db, date), [employeeId], [date], () => {
    applyAddMember(db, groupId, employeeId, date, actor);
  });
}

export function previewRemoveMember(db: DB, groupId: string, employeeId: string, date: ISODate, actor: string): CoveragePreview {
  return previewWindowCoverage(db, atLeastToday(db, date), [employeeId], [date], () => {
    applyRemoveMember(db, groupId, employeeId, date, actor);
  });
}

export function previewTermination(db: DB, id: string, date: ISODate, actor: string): CoveragePreview {
  // The day before the end date is their last day; show what they lose from the end date. Their manager may lose
  // manager-only policies too, possibly a required one (coverage covers both; the leaver's own gaps simply end).
  const mgr = getEmployee(db, id)?.versions.at(-1)?.attributes.managerId;
  return previewWindowCoverage(db, atLeastToday(db, date), [id, ...(typeof mgr === "string" ? [mgr] : [])], [date], () => {
    applyTermination(db, id, date, actor);
  });
}

// ------------------------------------------------------------------ Accounts

export interface UnlockOutcome {
  username: string;
  /** False if the account wasn't locked (any failed sign-ins on record are still cleared). */
  wasLocked: boolean;
  /** When the lock would have run out on its own. */
  lockedUntil: string | null;
  /** The audit entry, written only when a lock was actually lifted. */
  changeId: number | null;
}

/** Admin unlock after too many failed sign-ins. Logged as an "account unlocked" change; touches no assignments. */
export function unlockAccount(db: DB, username: string, actor: string): UnlockOutcome {
  return db.transaction(() => {
    const r = unlockUser(db, username);
    if (!r.found) throw new CommandError(`No account or lockout for "${username}"`, 404);
    const changeId = r.wasLocked
      ? logChange(db, {
          actor,
          entityType: "account",
          entityId: r.username,
          action: "unlocked",
          before: { locked: true, lockedUntil: r.lockedUntil, failedSignIns: r.failures },
          after: { locked: false, lockedUntil: null, failedSignIns: 0 },
        })
      : null;
    return { username: r.username, wasLocked: r.wasLocked, lockedUntil: r.lockedUntil, changeId };
  })();
}

