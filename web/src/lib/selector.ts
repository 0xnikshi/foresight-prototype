/**
 * Rule conditions (selectors) in plain English for admins, using display labels rather than stored codes:
 *   {"all":[{"attr":"country","op":"eq","value":"US"},{"attr":"tenureYears","op":"gte","value":2}]}
 *   → "country is United States and at least 2 years at the company"
 * The server has its own describe() for API consumers; this one is for reading in the UI.
 */
import type { AttrValue, Selector } from "@/api/types";
import { isOptionKey, OPT } from "./options";

export interface SelectorNames {
  groupName: (id: string) => string;
  employeeName: (id: string) => string;
}

const ATTR: Record<string, string> = {
  employmentType: "employment type",
  payType: "pay type",
  country: "country",
  state: "state",
  department: "department",
  title: "title",
  level: "level",
  directReports: "direct reports",
};

const value = (attr: string, v: AttrValue | undefined): string => {
  if (v === null || v === undefined) return "not set";
  if (isOptionKey(attr)) return OPT[attr].find(([code]) => code === v)?.[1] ?? String(v);
  return String(v);
};
const values = (attr: string, v: AttrValue | AttrValue[] | undefined, joiner: string) =>
  Array.isArray(v) ? v.map((x) => value(attr, x)).join(joiner) : value(attr, v);

const years = (n: unknown) => `${n} year${n === 1 ? "" : "s"}`;

function condition(attr: string, op: string, v: AttrValue | AttrValue[] | undefined): string {
  if (attr === "tenureYears") {
    const phrase: Record<string, string> = {
      gte: `at least ${years(v)} at the company`,
      gt: `more than ${years(v)} at the company`,
      lt: `less than ${years(v)} at the company`,
      lte: `at most ${years(v)} at the company`,
      eq: `exactly ${years(v)} at the company`,
    };
    return phrase[op] ?? `tenure ${op} ${v}`;
  }
  if (attr === "isManager") return (op === "eq") === !!v ? "is a manager" : "is not a manager";
  const label = ATTR[attr] ?? attr;
  switch (op) {
    case "eq":
      return `${label} is ${value(attr, v as AttrValue)}`;
    case "neq":
      return `${label} is not ${value(attr, v as AttrValue)}`;
    case "in":
      return `${label} is ${values(attr, v, " or ")}`;
    case "notIn":
      return `${label} is neither ${values(attr, v, " nor ")}`;
    case "gt":
      return `${label} above ${v}`;
    case "gte":
      return `${label} of at least ${v}`;
    case "lt":
      return `${label} below ${v}`;
    case "lte":
      return `${label} of at most ${v}`;
    case "exists":
      return `${label} is set`;
    default:
      return `${label} ${op} ${values(attr, v, ", ")}`;
  }
}

/** "reports to Ben Okafor" / "does not report to Ava Chen or Ben Okafor": manager ids shown as names. */
function reportsTo(op: string, v: AttrValue | AttrValue[] | undefined, names: SelectorNames): string | null {
  const who = (Array.isArray(v) ? v : [v]).map((id) => (id == null ? "no one" : names.employeeName(String(id)))).join(" or ");
  if (op === "eq" || op === "in") return `reports to ${who}`;
  if (op === "neq" || op === "notIn") return `does not report to ${who}`;
  return null;
}

export function describeSelector(sel: Selector, names: SelectorNames): string {
  const nested = (s: Selector) => {
    const text = describeSelector(s, names);
    return ("all" in s && s.all.length > 1) || ("any" in s && s.any.length > 1) ? `(${text})` : text;
  };
  if ("all" in sel) return sel.all.length ? sel.all.map(nested).join(" and ") : "everyone";
  if ("any" in sel) return sel.any.length ? sel.any.map(nested).join(" or ") : "no one";
  if ("not" in sel) {
    // Say "is not a manager" / "is not CA" / "not in the … group" rather than "not (…)" where we can.
    const inner = sel.not;
    const flip: Record<string, string> = { eq: "neq", neq: "eq", in: "notIn", notIn: "in" };
    if ("attr" in inner && flip[inner.op]) return describeSelector({ attr: inner.attr, op: flip[inner.op]!, value: inner.value }, names);
    if ("group" in inner) return `not in the "${names.groupName(inner.group)}" group`;
    return `not ${nested(inner)}`;
  }
  if ("group" in sel) return `in the "${names.groupName(sel.group)}" group`;
  if ("employees" in sel) return `only ${sel.employees.map(names.employeeName).join(", ")}`;
  if (sel.attr === "managerId") return reportsTo(sel.op, sel.value, names) ?? condition(sel.attr, sel.op, sel.value);
  return condition(sel.attr, sel.op, sel.value);
}
