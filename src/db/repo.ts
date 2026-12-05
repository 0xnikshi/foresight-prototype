/**
 * Read side: turns rows into domain objects for the resolver.
 * Snapshots are loaded in bulk per date so batch resolution is a handful of queries, not N+1.
 */
import { yearsBetween } from "../domain/dates.js";
import type { Catalog } from "../domain/resolver.js";
import type { AttrValue, EmployeeSnapshot, ISODate, Policy, PolicyType, Rule, Selector } from "../domain/types.js";
import type { DB } from "./connection.js";

interface RuleRow {
  rule_id: string;
  version: number;
  name: string;
  policy_id: string;
  tier: Rule["tier"];
  effect: Rule["effect"];
  priority: number;
  selector: string;
  effective_from: string;
  effective_to: string | null;
  recorded_at: string;
  recorded_by: string;
}

export function ruleFromRow(r: RuleRow): Rule {
  return {
    id: r.rule_id,
    version: r.version,
    name: r.name,
    policyId: r.policy_id,
    tier: r.tier,
    effect: r.effect,
    priority: r.priority,
    selector: JSON.parse(r.selector) as Selector,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
  };
}

export function getPolicyTypes(db: DB): PolicyType[] {
  const rows = db
    .prepare(`SELECT id, name, cardinality, default_policy_id AS defaultPolicyId, required FROM policy_types ORDER BY id`)
    .all() as (Omit<PolicyType, "required"> & { required: number })[];
  return rows.map((r) => ({ ...r, required: r.required === 1 }));
}

export function getPolicies(db: DB): Policy[] {
  return db.prepare(`SELECT id, policy_type_id AS policyTypeId, name, description FROM policies ORDER BY id`).all() as Policy[];
}

/** Current version of every live rule. */
export function getRules(db: DB): Rule[] {
  const rows = db
    .prepare(
      `SELECT v.* FROM rules r JOIN rule_versions v ON v.rule_id = r.id AND v.version = r.current_version
       WHERE r.deleted_at IS NULL ORDER BY r.id`,
    )
    .all() as RuleRow[];
  return rows.map(ruleFromRow);
}

export function getRule(db: DB, id: string): (Rule & { deleted: boolean }) | null {
  const row = db
    .prepare(
      `SELECT v.*, r.deleted_at FROM rules r JOIN rule_versions v ON v.rule_id = r.id AND v.version = r.current_version WHERE r.id = ?`,
    )
    .get(id) as (RuleRow & { deleted_at: string | null }) | undefined;
  return row ? { ...ruleFromRow(row), deleted: row.deleted_at !== null } : null;
}

export function getRuleVersions(db: DB, id: string) {
  const rows = db.prepare(`SELECT * FROM rule_versions WHERE rule_id = ? ORDER BY version`).all(id) as RuleRow[];
  return rows.map((r) => ({ ...ruleFromRow(r), recordedAt: r.recorded_at, recordedBy: r.recorded_by }));
}

export function loadCatalog(db: DB): Catalog {
  const groupNames = new Map(
    (db.prepare(`SELECT id, name FROM groups`).all() as { id: string; name: string }[]).map((g) => [g.id, g.name]),
  );
  const empNames = new Map(
    (db.prepare(`SELECT id, name FROM employees`).all() as { id: string; name: string }[]).map((e) => [e.id, e.name]),
  );
  return {
    policyTypes: getPolicyTypes(db),
    policies: getPolicies(db),
    rules: getRules(db),
    describe: { groupName: (id) => groupNames.get(id) ?? id, employeeName: (id) => empNames.get(id) ?? id },
  };
}

/**
 * Snapshots of employees employed on `date` (an attribute version covers the date).
 * Pass `ids` to restrict; omit for the whole company.
 */
export function loadSnapshots(db: DB, date: ISODate, ids?: string[]): EmployeeSnapshot[] {
  const filter = ids ? `AND e.id IN (SELECT value FROM json_each(?))` : "";
  const params: unknown[] = [date, date];
  if (ids) params.push(JSON.stringify(ids));
  const rows = db
    .prepare(
      `SELECT e.id, e.name, e.hire_date, v.attributes FROM employees e
       JOIN employee_versions v ON v.employee_id = e.id
       WHERE v.valid_from <= ? AND (v.valid_to IS NULL OR v.valid_to > ?) ${filter}
       ORDER BY e.id`,
    )
    .all(...params) as { id: string; name: string; hire_date: string; attributes: string }[];

  // Org chart on the date: how many direct reports each manager has.
  const reports = new Map(
    (
      db
        .prepare(
          `SELECT json_extract(attributes, '$.managerId') AS mgr, COUNT(*) AS n FROM employee_versions
           WHERE valid_from <= ? AND (valid_to IS NULL OR valid_to > ?) AND json_extract(attributes, '$.managerId') IS NOT NULL
           GROUP BY mgr`,
        )
        .all(date, date) as { mgr: string; n: number }[]
    ).map((r) => [r.mgr, r.n]),
  );

  const groups = new Map<string, string[]>();
  for (const g of db
    .prepare(
      `SELECT employee_id, group_id FROM group_memberships
       WHERE valid_from <= ? AND (valid_to IS NULL OR valid_to > ?) ORDER BY group_id`,
    )
    .all(date, date) as { employee_id: string; group_id: string }[]) {
    if (!groups.has(g.employee_id)) groups.set(g.employee_id, []);
    groups.get(g.employee_id)!.push(g.group_id);
  }

  return rows.map((r) => {
    const n = reports.get(r.id) ?? 0;
    return {
      employeeId: r.id,
      name: r.name,
      date,
      hireDate: r.hire_date,
      attributes: JSON.parse(r.attributes) as Record<string, AttrValue>,
      derived: { tenureYears: yearsBetween(r.hire_date, date), isManager: n > 0, directReports: n },
      groups: groups.get(r.id) ?? [],
    };
  });
}

export function getEmployee(db: DB, id: string) {
  const emp = db.prepare(`SELECT id, name, hire_date AS hireDate FROM employees WHERE id = ?`).get(id) as
    | { id: string; name: string; hireDate: string }
    | undefined;
  if (!emp) return null;
  const versions = (
    db
      .prepare(`SELECT valid_from AS validFrom, valid_to AS validTo, attributes FROM employee_versions WHERE employee_id = ? ORDER BY valid_from`)
      .all(id) as { validFrom: string; validTo: string | null; attributes: string }[]
  ).map((v) => ({ ...v, attributes: JSON.parse(v.attributes) as Record<string, AttrValue> }));
  const groups = db
    .prepare(`SELECT group_id AS groupId, valid_from AS validFrom, valid_to AS validTo FROM group_memberships WHERE employee_id = ? ORDER BY valid_from`)
    .all(id);
  return { ...emp, versions, groups };
}

export function getClock(db: DB): ISODate {
  const row = db.prepare(`SELECT value FROM system_state WHERE key = 'clock'`).get() as { value: string } | undefined;
  return row?.value ?? new Date().toISOString().slice(0, 10);
}
