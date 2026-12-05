/**
 * The form-based rule builder's model, and its conversion to and from selector JSON.
 *
 * An admin builds "who does this rule apply to?" as a flat list of conditions joined by "all" (AND) or
 * "any" (OR), which covers every rule in the sample data and most real ones:
 *
 *   match: all  ┬ Department   is      Engineering
 *               └ Tenure       ≥       2 years
 *   →  {"all":[{"attr":"department","op":"eq","value":"Engineering"},{"attr":"tenureYears","op":"gte","value":2}]}
 *
 * Anything the form can't show (nested AND/OR, "is set", attributes it doesn't know) parses to `null`,
 * and the UI keeps that rule in the JSON editor rather than silently rewriting it.
 */
import type { AttrValue, Selector } from "@/api/types";
import { OPT, type Option } from "./options";

/** What a condition can test. Employee attributes, derived facts, group membership, or named people. */
export type Field =
  | "department"
  | "country"
  | "state"
  | "employmentType"
  | "payType"
  | "managerId"
  | "title"
  | "tenureYears"
  | "directReports"
  | "isManager"
  | "group"
  | "employees";

/** How the value is entered, which decides the operators on offer. */
export type Kind = "choice" | "text" | "number" | "flag" | "group" | "people";

/** Operators as the form shows them; `toSelector` maps them onto the selector language. */
export type Op = "is" | "isNot" | "gte" | "gt" | "lte" | "lt" | "eq";

export interface Condition {
  field: Field;
  op: Op;
  /** choice / people: the chosen codes or ids. text / group: one entry. number: unused. */
  values: string[];
  /** number fields only. */
  number: number | null;
}

export interface Builder {
  match: "all" | "any";
  /** Empty = everyone. */
  conditions: Condition[];
}

export interface FieldDef {
  label: string;
  kind: Kind;
  /** Fixed choices for `choice` fields (managers come from the people list instead). */
  options?: readonly Option[];
}

export const FIELDS: Record<Field, FieldDef> = {
  department: { label: "Department", kind: "choice", options: OPT.department },
  country: { label: "Country", kind: "choice", options: OPT.country },
  state: { label: "State (US)", kind: "choice", options: OPT.state },
  employmentType: { label: "Employment type", kind: "choice", options: OPT.employmentType },
  payType: { label: "Pay type", kind: "choice", options: OPT.payType },
  managerId: { label: "Reports to", kind: "choice" },
  title: { label: "Title", kind: "text" },
  tenureYears: { label: "Tenure (years)", kind: "number" },
  directReports: { label: "Direct reports", kind: "number" },
  isManager: { label: "Manager", kind: "flag" },
  group: { label: "Group", kind: "group" },
  employees: { label: "Specific people", kind: "people" },
};

const OPS: Record<Kind, readonly [Op, string][]> = {
  choice: [
    ["is", "is"],
    ["isNot", "is not"],
  ],
  text: [
    ["is", "is"],
    ["isNot", "is not"],
  ],
  number: [
    ["gte", "at least"],
    ["gt", "more than"],
    ["lt", "less than"],
    ["lte", "at most"],
    ["eq", "exactly"],
  ],
  flag: [
    ["is", "is a manager"],
    ["isNot", "is not a manager"],
  ],
  group: [
    ["is", "is in"],
    ["isNot", "is not in"],
  ],
  people: [["is", "is one of"]],
};

/** The operators to offer for a field, as [op, label]. */
export const opsFor = (field: Field) => OPS[FIELDS[field].kind];

/** A fresh condition for `field`, with its first operator and no value yet. */
export function blankCondition(field: Field = "department"): Condition {
  return { field, op: opsFor(field)[0]![0], values: [], number: FIELDS[field].kind === "number" ? 1 : null };
}

/** Switch a condition to another field. Values don't carry over (a department isn't a country). */
export const changeField = (c: Condition, field: Field): Condition => (c.field === field ? c : blankCondition(field));

export const EVERYONE: Builder = { match: "all", conditions: [] };

// ------------------------------------------------------------------ form → selector

const ATTR_OP: Partial<Record<Op, string>> = { gte: "gte", gt: "gt", lte: "lte", lt: "lt", eq: "eq" };

function conditionToSelector(c: Condition): Selector {
  const { kind } = FIELDS[c.field];
  const negate = c.op === "isNot";
  switch (kind) {
    case "choice":
    case "text":
      // One value reads (and stores) as eq/neq; several as in/notIn.
      return c.values.length === 1
        ? { attr: c.field, op: negate ? "neq" : "eq", value: c.values[0]! }
        : { attr: c.field, op: negate ? "notIn" : "in", value: [...c.values] };
    case "number":
      return { attr: c.field, op: ATTR_OP[c.op] ?? "gte", value: c.number ?? 0 };
    case "flag":
      return { attr: c.field, op: "eq", value: !negate };
    case "group":
      return negate ? { not: { group: c.values[0] ?? "" } } : { group: c.values[0] ?? "" };
    case "people":
      return { employees: [...c.values] };
  }
}

/** The selector JSON for a builder. One condition is stored bare, as the sample rules are. */
export function toSelector(b: Builder): Selector {
  if (b.conditions.length === 0) return { all: [] };
  const parts = b.conditions.map(conditionToSelector);
  if (parts.length === 1) return parts[0]!;
  return b.match === "any" ? { any: parts } : { all: parts };
}

// ------------------------------------------------------------------ selector → form

const isField = (k: string): k is Field => k in FIELDS;
const str = (v: AttrValue) => (typeof v === "string" ? v : null);

/** One leaf of a selector as a form condition, or null when the form can't show it. */
function selectorToCondition(s: Selector): Condition | null {
  if ("group" in s) return { field: "group", op: "is", values: [s.group], number: null };
  if ("employees" in s) return { field: "employees", op: "is", values: [...s.employees], number: null };
  if ("not" in s) {
    const inner = s.not;
    if ("group" in inner) return { field: "group", op: "isNot", values: [inner.group], number: null };
    // not(department is X) → department is not X; anything deeper stays JSON.
    if ("attr" in inner) {
      const flipped: Record<string, string> = { eq: "neq", neq: "eq", in: "notIn", notIn: "in" };
      const op = flipped[inner.op];
      if (op) return selectorToCondition({ attr: inner.attr, op, value: inner.value });
      if (inner.attr === "isManager" && inner.op === "eq") return selectorToCondition({ attr: "isManager", op: "eq", value: !inner.value });
    }
    return null;
  }
  if (!("attr" in s) || !isField(s.attr)) return null;
  const field = s.attr;
  const { kind } = FIELDS[field];
  const v = s.value;

  if (kind === "choice" || kind === "text") {
    if ((s.op === "eq" || s.op === "neq") && v !== undefined && !Array.isArray(v) && str(v) !== null)
      return { field, op: s.op === "eq" ? "is" : "isNot", values: [str(v)!], number: null };
    if ((s.op === "in" || s.op === "notIn") && Array.isArray(v) && v.length > 0 && v.every((x) => str(x) !== null))
      return { field, op: s.op === "in" ? "is" : "isNot", values: v.map((x) => x as string), number: null };
    return null;
  }
  if (kind === "number") {
    if (typeof v !== "number" || !["gte", "gt", "lte", "lt", "eq"].includes(s.op)) return null;
    return { field, op: s.op as Op, values: [], number: v };
  }
  if (kind === "flag") {
    if (typeof v !== "boolean" || (s.op !== "eq" && s.op !== "neq")) return null;
    return { field, op: (s.op === "eq") === v ? "is" : "isNot", values: [], number: null };
  }
  return null;
}

/**
 * The builder for a selector, or null if it uses something the form can't show. Accepts a bare condition,
 * or one level of all/any whose parts are all plain conditions.
 */
export function fromSelector(sel: Selector): Builder | null {
  if ("all" in sel || "any" in sel) {
    const parts = "all" in sel ? sel.all : sel.any;
    // {any: []} matches no one; the form has no way to say that.
    if ("any" in sel && parts.length === 0) return null;
    const conditions = parts.map(selectorToCondition);
    if (conditions.some((c) => c === null)) return null;
    return { match: "all" in sel ? "all" : "any", conditions: conditions as Condition[] };
  }
  const c = selectorToCondition(sel);
  return c && { match: "all", conditions: [c] };
}

// ------------------------------------------------------------------ validation

/** What's missing before this builder can be saved, as messages for the admin. Empty when it's complete. */
export function problems(b: Builder): string[] {
  const out: string[] = [];
  b.conditions.forEach((c, i) => {
    const { label, kind } = FIELDS[c.field];
    const where = b.conditions.length > 1 ? ` (condition ${i + 1})` : "";
    if (kind === "number") {
      if (c.number === null || !Number.isFinite(c.number) || c.number < 0) out.push(`${label}: enter a number of 0 or more${where}.`);
    } else if (kind === "text") {
      if (!c.values[0]?.trim()) out.push(`${label}: enter a value${where}.`);
    } else if (kind !== "flag" && c.values.length === 0) {
      out.push(`${label}: pick ${kind === "people" ? "at least one person" : kind === "group" ? "a group" : "at least one value"}${where}.`);
    }
  });
  return out;
}
