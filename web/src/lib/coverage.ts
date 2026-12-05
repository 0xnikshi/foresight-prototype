/**
 * Coverage wording for the onboarding preview: "Priya will have no Holiday calendar".
 * A gap is a required slot with no rule and no default; an exclusion is one a rule emptied on purpose.
 */
import type { CoverageEntry } from "@/api/types";

/** "Priya Sharma" → "Priya". An empty name becomes "This person". */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || "This person";

/** "A", "A or B", "A, B or C". */
const either = (items: string[]) => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`);

/** "Priya will have no Holiday calendar", or null when nothing is missing. */
export function missingSentence(name: string, gaps: CoverageEntry[]): string | null {
  if (!gaps.length) return null;
  return `${firstName(name)} will have no ${either(gaps.map((g) => g.policyTypeName))}`;
}

/** "After this change, Emma will have no Holiday calendar", or null. For the attribute-change preview. */
export function changeSentence(name: string, gaps: CoverageEntry[]): string | null {
  const s = missingSentence(name, gaps);
  return s && `After this change, ${s}`;
}

/** "Work schedule (Excluded by rule "Contractors set their own hours")" per deliberate exclusion. */
export const excludedNote = (excluded: CoverageEntry[]) => excluded.map((e) => `${e.policyTypeName} (${e.reason})`).join("; ");
