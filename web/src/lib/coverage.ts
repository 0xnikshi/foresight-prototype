/**
 * Coverage wording for the onboarding preview: "Priya will have no Holiday calendar".
 * A gap is a required slot with no rule and no default; an exclusion is one a rule emptied on purpose.
 */
import type { CoverageEntry, CoverageSpan } from "@/api/types";
import { fmtDate } from "./format";

/** "Priya Sharma" → "Priya". An empty name becomes "This person". */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || "This person";

/** "A", "A or B", "A, B or C". */
const either = (items: string[]) => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`);

/**
 * "Priya will have no Holiday calendar", or null when nothing is missing. Given `date` (the first day checked) and
 * dated gaps, gaps that don't simply start that day say when: "Priya will have no Holiday calendar, and no Work
 * schedule from Mar 1, 2027".
 */
export function missingSentence(name: string, gaps: (CoverageEntry & { from?: string; until?: string | null })[], date?: string): string | null {
  if (!gaps.length) return null;
  const byWhen = new Map<string, string[]>();
  for (const g of gaps) {
    const w = date && g.from ? when({ from: g.from, until: g.until }, date) : "";
    byWhen.set(w, [...(byWhen.get(w) ?? []), g.policyTypeName]);
  }
  return `${firstName(name)} will have ${[...byWhen].map(([w, types]) => `no ${either(types)}${w}`).join(", and ")}`;
}

/** "After this change, Emma will have no Holiday calendar", or null. For the attribute-change preview. */
export function changeSentence(name: string, gaps: CoverageEntry[]): string | null {
  const s = missingSentence(name, gaps);
  return s && `After this change, ${s}`;
}

/** "Work schedule (Excluded by rule "Contractors set their own hours")" per deliberate exclusion. */
export const excludedNote = (excluded: CoverageEntry[]) => excluded.map((e) => `${e.policyTypeName} (${e.reason})`).join("; ");

/** "Ava Chen will have no X", "Ava Chen and Ben Okafor will …"; beyond three names "5 people will … (Ava Chen, …)". */
function sentence(names: string[], rest: string): string {
  const list = names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return names.length > 3 ? `${names.length} people ${rest} (${list})` : `${list} ${rest}`;
}

/** " from Dec 5, 2026 until Jun 1, 2027", " from Mar 1, 2027", or "" when it simply holds from the preview date on. */
function when(e: { from: string; until?: string | null }, date: string): string {
  if (e.until) return ` from ${fmtDate(e.from)} until ${fmtDate(e.until)}`;
  return e.from === date ? "" : ` from ${fmtDate(e.from)}`;
}

/** One sentence per distinct predicate (slot and span), naming everyone it applies to, in first-seen order. */
function grouped<T extends CoverageEntry>(entries: T[], predicate: (e: T) => string): string[] {
  const groups = new Map<string, string[]>();
  for (const e of entries) groups.set(predicate(e), [...(groups.get(predicate(e)) ?? []), e.employeeName]);
  return [...groups].map(([rest, names]) => sentence(names, rest));
}

/**
 * For rule previews, one sentence per slot and span: "5 people will have no Holiday calendar (Ava Chen, …)", or with
 * the span when it isn't simply "from `date` (the preview date) on": "… from Dec 5, 2026 until Jun 1, 2027 (…)".
 */
export const peopleMissing = (gaps: CoverageSpan[], date: string) => grouped(gaps, (g) => `will have no ${g.policyTypeName}${when(g, date)}`);

/** Gaps a rule change fixes: "Priya Sharma will now have a Holiday calendar" (" from Jan 1, 2027" if later). */
export const peopleResolved = (resolved: (CoverageEntry & { from: string })[], date: string) =>
  grouped(resolved, (r) => `will now have a ${r.policyTypeName}${when(r, date)}`);
