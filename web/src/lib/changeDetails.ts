/**
 * "What changed", readable: turns a change_log entry's stored before/after values into labelled rows with
 * display values (names instead of ids, labels instead of codes, formatted dates, rule conditions in English).
 *
 *   employee update  → Employment type: Contractor → Full-time
 *   rule edit        → Applies to: country is United States and at least 3 years … → … at least 2 years …
 *   hire             → Name, Start date, Job title, Department, Location, Employment type, Pay type, Manager
 */
import type { AuditChange, Selector } from "@/api/types";
import { dayBefore, fmtDate, fmtTime } from "./format";
import { optionLabel } from "./options";
import { describeSelector, type SelectorNames } from "./selector";

export interface DetailNames extends SelectorNames {
  policyName: (id: string) => string;
  policyType: (id: string) => string | undefined;
  /** For nightly-job entries: why it changed things that night. */
  nightlyReasons?: (c: AuditChange) => string[];
}

export interface DetailRow {
  label: string;
  before?: string;
  after?: string;
  /** True when before and after differ (compare mode only). */
  changed: boolean;
  hint?: string;
}

export interface ChangeDetails {
  /** compare: Before / After columns. single: one value per row (a creation, deletion or one-off event). */
  mode: "compare" | "single";
  rows: DetailRow[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

// ------------------------------------------------------------ employees

const EMPLOYEE_LABEL: Record<string, string> = {
  department: "Department",
  title: "Job title",
  country: "Country",
  state: "State",
  employmentType: "Employment type",
  payType: "Pay type",
  managerId: "Manager",
};
const EMPLOYEE_ORDER = ["title", "department", "country", "state", "employmentType", "payType", "managerId"];

function employeeValue(key: string, v: unknown, n: DetailNames): string {
  if (v === null || v === undefined || v === "") return key === "managerId" ? "No manager" : key === "state" ? "None (outside the US)" : "Not set";
  return optionLabel(key, v, n.employeeName);
}

const byOrder = (order: string[]) => (a: string, b: string) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99);

function hireRows(after: Obj, n: DetailNames): DetailRow[] {
  const a = isObj(after.attributes) ? after.attributes : {};
  const location = [a.state, optionLabel("country", a.country, n.employeeName)].filter(Boolean).join(", ");
  const rows: DetailRow[] = [
    { label: "Name", after: String(after.name ?? ""), changed: false },
    { label: "Employee ID", after: String(after.id ?? ""), changed: false },
    { label: "Start date", after: after.hireDate ? fmtDate(String(after.hireDate)) : "Not set", changed: false },
    { label: "Job title", after: employeeValue("title", a.title, n), changed: false },
    { label: "Department", after: employeeValue("department", a.department, n), changed: false },
    { label: "Location", after: location || "Not set", changed: false },
    { label: "Employment type", after: employeeValue("employmentType", a.employmentType, n), changed: false },
    { label: "Pay type", after: employeeValue("payType", a.payType, n), changed: false },
    { label: "Manager", after: employeeValue("managerId", a.managerId, n), changed: false },
  ];
  const known = new Set(["department", "title", "country", "state", "employmentType", "payType", "managerId"]);
  for (const [k, v] of Object.entries(a)) if (!known.has(k)) rows.push({ label: k, after: employeeValue(k, v, n), changed: false });
  return rows;
}

function attributeRows(before: Obj, after: Obj, n: DetailNames): DetailRow[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort(byOrder(EMPLOYEE_ORDER)).map((k) => {
    const b = employeeValue(k, before[k], n);
    const a = employeeValue(k, after[k], n);
    return { label: EMPLOYEE_LABEL[k] ?? k, before: b, after: a, changed: b !== a };
  });
}

// ------------------------------------------------------------ rules

const RULE_ORDER = ["name", "policyId", "selector", "active", "tier", "priority", "effect"];

function ruleFields(r: Obj, n: DetailNames): Record<string, string> {
  const policy = String(r.policyId ?? "");
  const type = n.policyType(policy);
  const from = r.effectiveFrom ? fmtDate(String(r.effectiveFrom)) : "the start";
  return {
    name: String(r.name ?? ""),
    policyId: `${n.policyName(policy)}${type ? ` · ${type}` : ""}`,
    selector: isObj(r.selector) ? describeSelector(r.selector as Selector, n) : "—",
    active: r.effectiveTo ? `${from} until ${fmtDate(String(r.effectiveTo))}` : `From ${from}, no end date`,
    tier: r.tier === "override" ? "Manual override (beats every normal rule)" : "Normal rule (higher priority wins)",
    priority: String(r.priority ?? "—"),
    effect: r.effect === "exclude" ? "Blocks the policy" : "Gives the policy",
  };
}
const RULE_LABEL: Record<string, string> = {
  name: "Rule name",
  policyId: "Policy",
  selector: "Applies to",
  active: "Active",
  tier: "Type",
  priority: "Priority",
  effect: "Effect",
};
const RULE_HINT: Record<string, string> = {
  priority: "Higher wins when rules compete",
};

function ruleRows(before: Obj | null, after: Obj | null, n: DetailNames): DetailRow[] {
  const b = before ? ruleFields(before, n) : null;
  const a = after ? ruleFields(after, n) : null;
  return RULE_ORDER.map((k) => ({
    label: RULE_LABEL[k] ?? k,
    before: b?.[k],
    after: a?.[k],
    changed: !!b && !!a && b[k] !== a[k],
    hint: RULE_HINT[k],
  }));
}

// ------------------------------------------------------------ entry point

/** Changed rows first, keeping each group's natural order. */
const changedFirst = (rows: DetailRow[]) => [...rows.filter((r) => r.changed), ...rows.filter((r) => !r.changed)];

export function changeDetails(c: AuditChange, n: DetailNames): ChangeDetails {
  const before = isObj(c.before) ? c.before : null;
  const after = isObj(c.after) ? c.after : null;
  const single = (rows: DetailRow[]): ChangeDetails => ({ mode: "single", rows });
  const compare = (rows: DetailRow[]): ChangeDetails => ({ mode: "compare", rows: changedFirst(rows) });
  const when = c.effective_date ?? c.at.slice(0, 10);

  switch (c.entity_type) {
    case "employee":
      if (c.action === "hired" && after) return single(hireRows(after, n));
      if (c.action === "terminated")
        return single([
          { label: "Employment ends", after: fmtDate(when), changed: false },
          { label: "Last working day", after: fmtDate(dayBefore(when)), changed: false },
          { label: "Also ends", after: "All their policies and group memberships", changed: false },
        ]);
      return compare(attributeRows(before ?? {}, after ?? {}, n));

    case "rule":
      if (c.action === "created") return single(ruleRows(null, after, n));
      if (c.action === "deleted") return single(ruleRows(before, null, n).map((r) => ({ ...r, after: r.before, before: undefined })));
      return compare(ruleRows(before, after, n));

    case "group":
      if (c.action === "renamed") return compare([{ label: "Group name", before: String(before?.name ?? ""), after: String(after?.name ?? ""), changed: true }]);
      return single([
        { label: "Group name", after: String((after ?? before)?.name ?? c.entity_id), changed: false },
        { label: "ID", after: c.entity_id, changed: false, hint: "What rule conditions use to refer to the group." },
      ]);

    case "group_membership": {
      const [g = "", e = ""] = c.entity_id.split("/");
      const joined = c.action === "added";
      return single([
        { label: "Person", after: n.employeeName(e), changed: false },
        { label: "Group", after: n.groupName(g), changed: false },
        joined
          ? { label: "Member from", after: fmtDate(when), changed: false }
          : { label: "Last day in the group", after: fmtDate(dayBefore(when)), changed: false },
      ]);
    }

    case "clock": {
      if (c.actor === "nightly-job") {
        const why = n.nightlyReasons?.(c) ?? [];
        return single(
          why.length
            ? why.map((w, i) => ({ label: i ? "" : "Why", after: w, changed: false }))
            : [{ label: "Why", after: "Date-driven changes that fell due on this date", changed: false }],
        );
      }
      const from = typeof c.before === "string" ? fmtDate(c.before) : "—";
      const to = typeof c.after === "string" ? fmtDate(c.after) : fmtDate(when);
      return compare([{ label: "Demo date (today)", before: from, after: to, changed: true }]);
    }

    case "account": {
      const until = typeof before?.lockedUntil === "string" ? fmtTime(before.lockedUntil) : null;
      const failed = Number(before?.failedSignIns ?? 0);
      return single([
        { label: "Account", after: c.entity_id, changed: false },
        { label: "Status", after: "Unlocked: can sign in again straight away", changed: true },
        ...(until ? [{ label: "Was locked until", after: until, changed: false, hint: "When the lock would have run out on its own." }] : []),
        ...(failed ? [{ label: "Failed sign-ins cleared", after: String(failed), changed: false }] : []),
      ]);
    }

    default:
      return single([]);
  }
}
