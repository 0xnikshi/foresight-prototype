import { z } from "zod";
import type { AttrValue, CompareOp, EmployeeSnapshot, Selector } from "./types.js";

/** Attributes computed per date rather than stored. Rules can read them like any other attribute. */
export const DERIVED_ATTRS = ["tenureYears", "isManager", "directReports"] as const;

const attrValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const selectorSchema: z.ZodType<Selector> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(selectorSchema) }).strict(),
    z.object({ any: z.array(selectorSchema) }).strict(),
    z.object({ not: selectorSchema }).strict(),
    z
      .object({
        attr: z.string().min(1),
        op: z.enum(["eq", "neq", "in", "notIn", "gt", "gte", "lt", "lte", "exists"]),
        value: z.union([attrValue, z.array(attrValue)]).optional(),
      })
      .strict(),
    z.object({ group: z.string().min(1) }).strict(),
    z.object({ employees: z.array(z.string()) }).strict(),
  ]),
) as z.ZodType<Selector>;

export function readAttr(s: EmployeeSnapshot, attr: string): AttrValue | undefined {
  if ((DERIVED_ATTRS as readonly string[]).includes(attr)) {
    return s.derived[attr as (typeof DERIVED_ATTRS)[number]];
  }
  return s.attributes[attr];
}

function compare(actual: AttrValue | undefined, op: CompareOp, expected: AttrValue | AttrValue[] | undefined): boolean {
  switch (op) {
    case "exists":
      return actual !== undefined && actual !== null;
    case "eq":
      return actual === expected;
    case "neq":
      return actual !== expected;
    case "in":
      return Array.isArray(expected) && expected.includes(actual as AttrValue);
    case "notIn":
      return Array.isArray(expected) && !expected.includes(actual as AttrValue);
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (actual === undefined || actual === null || expected === undefined || expected === null) return false;
      const a = actual as number | string;
      const e = expected as number | string;
      if (op === "gt") return a > e;
      if (op === "gte") return a >= e;
      if (op === "lt") return a < e;
      return a <= e;
    }
  }
}

export function evaluate(sel: Selector, s: EmployeeSnapshot): boolean {
  if ("all" in sel) return sel.all.every((c) => evaluate(c, s));
  if ("any" in sel) return sel.any.some((c) => evaluate(c, s));
  if ("not" in sel) return !evaluate(sel.not, s);
  if ("group" in sel) return s.groups.includes(sel.group);
  if ("employees" in sel) return sel.employees.includes(s.employeeId);
  return compare(readAttr(s, sel.attr), sel.op, sel.value);
}

// ---------------------------------------------------------------- English rendering

const ATTR_LABELS: Record<string, string> = {
  tenureYears: "tenure (years)",
  isManager: "is a manager",
  directReports: "direct reports",
  employmentType: "employment type",
  payType: "pay type",
  country: "country",
  state: "state",
  department: "department",
  title: "title",
  level: "level",
};

const OP_LABELS: Record<CompareOp, string> = {
  eq: "is",
  neq: "is not",
  in: "is one of",
  notIn: "is not one of",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  exists: "is set",
};

function fmt(v: unknown): string {
  if (Array.isArray(v)) return v.map(fmt).join(", ");
  return typeof v === "string" ? `"${v}"` : String(v);
}

export interface DescribeContext {
  groupName?: (id: string) => string;
  employeeName?: (id: string) => string;
}

/** Render a selector as English for admins and audit explanations. */
export function describe(sel: Selector, ctx: DescribeContext = {}): string {
  if ("all" in sel) {
    if (sel.all.length === 0) return "everyone";
    return sel.all.map((c) => wrap(c, ctx)).join(" AND ");
  }
  if ("any" in sel) {
    if (sel.any.length === 0) return "no one";
    return sel.any.map((c) => wrap(c, ctx)).join(" OR ");
  }
  if ("not" in sel) return `NOT ${wrap(sel.not, ctx)}`;
  if ("group" in sel) return `member of group ${fmt(ctx.groupName?.(sel.group) ?? sel.group)}`;
  if ("employees" in sel) {
    const names = sel.employees.map((id) => ctx.employeeName?.(id) ?? id);
    return `employee is ${names.join(", ")}`;
  }
  const label = ATTR_LABELS[sel.attr] ?? sel.attr;
  if (sel.attr === "isManager" && sel.op === "eq") return sel.value ? "is a manager" : "is not a manager";
  if (sel.op === "exists") return `${label} is set`;
  return `${label} ${OP_LABELS[sel.op]} ${fmt(sel.value)}`;
}

function wrap(sel: Selector, ctx: DescribeContext): string {
  const text = describe(sel, ctx);
  return ("all" in sel && sel.all.length > 1) || ("any" in sel && sel.any.length > 1) ? `(${text})` : text;
}

// ---------------------------------------------------------------- Static analysis

export interface SelectorInputs {
  attrs: Set<string>;
  groups: Set<string>;
  employees: Set<string>;
  /** Reads a date-derived fact (tenure), so it can change with no write at all. */
  timeDependent: boolean;
  /** Reads the org chart (isManager/directReports), so a *report's* change can affect this employee. */
  orgDependent: boolean;
}

/**
 * Which inputs a selector depends on. The reconciler uses this to skip work:
 * if an employee's `title` changes and no rule reads `title`, nothing to do.
 */
export function inputsOf(sel: Selector, acc?: SelectorInputs): SelectorInputs {
  const out = acc ?? { attrs: new Set(), groups: new Set(), employees: new Set(), timeDependent: false, orgDependent: false };
  if ("all" in sel) sel.all.forEach((c) => inputsOf(c, out));
  else if ("any" in sel) sel.any.forEach((c) => inputsOf(c, out));
  else if ("not" in sel) inputsOf(sel.not, out);
  else if ("group" in sel) out.groups.add(sel.group);
  else if ("employees" in sel) sel.employees.forEach((e) => out.employees.add(e));
  else {
    out.attrs.add(sel.attr);
    if (sel.attr === "tenureYears") out.timeDependent = true;
    if (sel.attr === "isManager" || sel.attr === "directReports") out.orgDependent = true;
  }
  return out;
}

/** Every number a selector compares tenure with, e.g. [2] for "tenureYears ≥ 2". */
export function tenureThresholds(sel: Selector): number[] {
  if ("all" in sel) return sel.all.flatMap(tenureThresholds);
  if ("any" in sel) return sel.any.flatMap(tenureThresholds);
  if ("not" in sel) return tenureThresholds(sel.not);
  if ("attr" in sel && sel.attr === "tenureYears") return [sel.value].flat().filter((v): v is number => typeof v === "number");
  return [];
}
