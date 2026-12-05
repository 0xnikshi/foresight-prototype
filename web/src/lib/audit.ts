/**
 * The audit log's plain-English language. Pure functions over the loaded data (no I/O, no Vue), so the
 * wording is unit-tested in audit.test.ts.
 *
 *   sentence(c)  "Carla Diaz converted from Contractor to Full-time"
 *   effect(c)    "No paid vacation → Standard PTO · gained Retirement 401k"
 *   when(c)      the one date a row shows: when the change takes effect
 */
import type { AssignmentEvent, AuditChange, Person, Rule } from "@/api/types";
import { fmtDate } from "./format";
import { optionLabel } from "./options";
import { add, b, joinRich, plainText, rm, type Rich } from "./rich";

export interface AuditContext {
  /** Newest first, as /audit/changes returns them. */
  changes: AuditChange[];
  byChange: Record<number, AssignmentEvent[]>;
  rules: Record<string, Rule>;
  groups: Record<string, string>;
  policies: Record<string, { name: string; type: string }>;
  people: Person[];
  /** System date ("today"). */
  clock: string;
  /** The signed-in admin's actor id, shown as "you". */
  me: string;
}

export type AuditFilter = "" | "employee" | "rule" | "group" | "nightly" | "fastforward" | "account" | "mine";

export const AUDIT_FILTERS: { value: AuditFilter; label: string }[] = [
  { value: "", label: "All changes" },
  { value: "employee", label: "People" },
  { value: "rule", label: "Rules" },
  { value: "group", label: "Groups & membership" },
  { value: "nightly", label: "Nightly job" },
  { value: "fastforward", label: "Fast-forward" },
  { value: "account", label: "Account unlocks" },
  { value: "mine", label: "Made by me" },
];

const RULE_FIELD_LABEL: Record<string, string> = {
  name: "renamed",
  selector: "condition changed",
  priority: "priority changed",
  policyId: "policy changed",
  tier: "tier changed",
  effect: "effect changed",
  effectiveFrom: "start date changed",
  effectiveTo: "end date changed",
};

const FUTURE_TENSE: [RegExp, string][] = [
  [/^moved/, "will move"],
  [/^converted/, "will convert"],
  [/^switched/, "will switch"],
  [/^now reports/, "will report"],
  [/^title changed/, "title will change"],
  [/^no longer has/, "will no longer have"],
];

const list = (xs: string[]) => (xs.length <= 3 ? xs.join(", ") : `${xs.slice(0, 3).join(", ")} +${xs.length - 3} more`);
const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

export const recordedOn = (c: AuditChange) => c.at.slice(0, 10);

/** The one date a row shows: when the change takes effect. Rule edits and deletions have no effective date of their own, so they use when they were made. */
export const when = (c: AuditChange) => ((c.entity_type === "rule" && c.action !== "created") || !c.effective_date ? recordedOn(c) : c.effective_date);
export const isScheduled = (c: AuditChange) => when(c) > recordedOn(c);
export const isBackdated = (c: AuditChange) => !!c.effective_date && when(c) < recordedOn(c);

export function auditLanguage(ctx: AuditContext) {
  // People who have left are not in the directory any more; their hire entry still has their name.
  const hiredNames = new Map(ctx.changes.filter((c) => c.entity_type === "employee" && c.action === "hired").map((c) => [c.entity_id, String(c.after?.name ?? c.entity_id)]));
  const nameOf = (id: string) => ctx.people.find((p) => p.id === id)?.name ?? hiredNames.get(id) ?? id;
  const policyName = (id: string) => ctx.policies[id]?.name ?? id;
  const policyType = (id: string) => ctx.policies[id]?.type;
  const groupName = (id: string) => ctx.groups[id] ?? id;
  /** Current name of a rule (deleted rules keep their id). */
  const ruleName = (id: string) => ctx.rules[id]?.name ?? id;
  const events = (c: AuditChange) => ctx.byChange[c.id] ?? [];
  const label = (key: string, v: unknown) => optionLabel(key, v, nameOf);

  /** Human name of what a change is about: "Carla Diaz", a rule's name, "On-call rotation → Hector Ruiz". */
  function entityName(c: AuditChange): string {
    switch (c.entity_type) {
      case "employee":
        return nameOf(c.entity_id);
      case "rule":
        return ctx.rules[c.entity_id]?.name ?? c.after?.name ?? c.before?.name ?? "";
      case "group":
        return ctx.groups[c.entity_id] ?? c.after?.name ?? c.before?.name ?? "";
      case "group_membership": {
        const [g = "", e = ""] = c.entity_id.split("/");
        return `${ctx.groups[g] ?? g} → ${nameOf(e)}`;
      }
      case "account":
        return c.entity_id;
      default:
        return "";
    }
  }

  function matches(c: AuditChange, f: AuditFilter): boolean {
    if (!f) return true;
    if (f === "group") return c.entity_type === "group" || c.entity_type === "group_membership";
    if (f === "nightly") return c.entity_type === "clock" && c.actor === "nightly-job";
    if (f === "fastforward") return c.entity_type === "clock" && c.actor !== "nightly-job";
    if (f === "mine") return c.actor === ctx.me;
    return c.entity_type === f;
  }

  const actorName = (a: string) =>
    a === ctx.me
      ? "you"
      : a === "nightly-job"
        ? "the nightly job"
        : (a.split("@")[0] ?? a)
            .split(/[.\-_]/)
            .map((w) => (w[0]?.toUpperCase() ?? "") + w.slice(1))
            .join(" ");

  /** "moved from CA to TX", "converted from Contractor to Full-time" … one phrase per changed attribute. */
  function attrPhrases(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string[] {
    return Object.keys(after ?? {})
      .map((k) => {
        const bv = before?.[k] ?? null;
        const av = after?.[k] ?? null;
        switch (k) {
          case "employmentType":
            return `converted from ${label(k, bv)} to ${label(k, av)}`;
          case "state":
            return av ? `moved from ${bv || "outside the US"} to ${av}` : null;
          case "country":
            return `moved from ${label(k, bv)} to ${label(k, av)}`;
          case "department":
            return `moved from ${bv} to ${av}`;
          case "title":
            return `title changed to ${av}`;
          case "payType":
            return `switched to ${label(k, av).toLowerCase()} pay`;
          case "managerId":
            return av ? `now reports to ${nameOf(String(av))}` : "no longer has a manager";
          default:
            return `${k} changed to ${av}`;
        }
      })
      .filter((x): x is string => !!x);
  }

  /**
   * Why the nightly job changed things on its date. Each event is explained once: rule windows first,
   * then scheduled employee changes, then work anniversaries for whatever is left.
   */
  function nightlyReasons(c: AuditChange, ev: AssignmentEvent[]): string[] {
    const d = c.effective_date ?? recordedOn(c);
    const out: string[] = [];
    let left = [...ev];
    for (const r of Object.values(ctx.rules)) {
      const loggedOn = ctx.changes.find((x) => x.entity_type === "rule" && x.entity_id === r.id)?.at.slice(0, 10) ?? d;
      const opened = r.effectiveFrom === d && r.effectiveFrom > loggedOn;
      if (r.effectiveTo !== d && !opened) continue;
      const mine = left.filter((e) => e.policy_id === r.policyId);
      if (mine.length) {
        out.push(`"${r.name}" ${opened ? "started" : "ended"}`);
        left = left.filter((e) => !mine.includes(e));
      }
    }
    for (const x of ctx.changes) {
      if (x.entity_type !== "employee" || x.effective_date !== d || recordedOn(x) >= d || x.id > c.id) continue;
      if (!left.some((e) => e.employee_id === x.entity_id)) continue;
      out.push(
        x.action === "hired" ? `${entityName(x)} started` : x.action === "terminated" ? `${entityName(x)} left` : `${entityName(x)} ${attrPhrases(x.before, x.after).join(", ")}`,
      );
      left = left.filter((e) => e.employee_id !== x.entity_id);
    }
    for (const id of new Set(left.map((x) => x.employee_id))) {
      const p = ctx.people.find((x) => x.id === id);
      if (p && p.hireDate.slice(5) === d.slice(5) && d > p.hireDate) out.push(`${p.name}'s ${Number(d.slice(0, 4)) - Number(p.hireDate.slice(0, 4))}-year anniversary`);
    }
    return [...new Set(out)];
  }

  /** One plain-English sentence for a change, names in bold. */
  function sentence(c: AuditChange): Rich {
    const ev = events(c);
    const who = b(entityName(c) || c.entity_id);
    switch (c.entity_type) {
      case "employee": {
        if (c.action === "hired") {
          const a = (c.after?.attributes ?? {}) as Record<string, string | null | undefined>;
          const where = a.country ? ` · ${a.state ? `${a.state}, ` : ""}${label("country", a.country)}` : "";
          return [
            b(String(c.after?.name ?? entityName(c))),
            ` hired as ${a.title || "employee"}${a.department ? `, ${a.department}` : ""}${where}${a.employmentType === "contractor" ? " (contractor)" : ""}`,
          ];
        }
        if (c.action === "terminated") return [who, "'s employment ends"];
        let phrase = attrPhrases(c.before, c.after).join(", ") || "record updated";
        if (isScheduled(c)) for (const [re, to] of FUTURE_TENSE) phrase = phrase.replace(re, to);
        return [who, ` ${phrase}`];
      }
      case "rule": {
        const name = String(c.after?.name ?? c.before?.name ?? entityName(c));
        if (c.action === "created") return ["New rule ", b(name)];
        if (c.action === "deleted") return ["Rule ", b(name), " deleted"];
        const what = Object.keys(RULE_FIELD_LABEL).filter((k) => !same(c.before?.[k], c.after?.[k]));
        return ["Rule ", b(name), ` edited${what.length ? `: ${what.map((k) => RULE_FIELD_LABEL[k]).join(", ")}` : ""}`];
      }
      case "group":
        if (c.action === "created") return ["New group ", b(String(c.after?.name ?? c.entity_id))];
        if (c.action === "renamed") return ["Group ", b(String(c.before?.name)), " renamed to ", b(String(c.after?.name))];
        return ["Group ", b(String(c.before?.name ?? c.entity_id)), " deleted"];
      case "group_membership": {
        const [g = "", e = ""] = c.entity_id.split("/");
        return [b(nameOf(e)), c.action === "added" ? " joined " : " left ", b(ctx.groups[g] ?? g)];
      }
      case "clock": {
        if (c.actor !== "nightly-job") return ["Fast-forwarded to ", b(fmtDate(c.effective_date ?? recordedOn(c)))];
        if (!ev.length) return ["Nightly job ran: nothing changed"];
        const why = nightlyReasons(c, ev);
        return [why.length ? why.join("; ") : "Date-driven changes applied"];
      }
      case "reconcile":
        return ["Full recompute (drift check)"];
      case "account":
        return ["Account ", b(c.entity_id), " unlocked after too many failed sign-ins"];
      default:
        return [`${c.entity_type} ${c.entity_id} ${c.action}`];
    }
  }

  /** What one person's events amount to: "A → B" swaps within a slot, then gained / lost. */
  function personEffect(evs: AssignmentEvent[]): Rich {
    const gained = evs.filter((e) => e.action === "added");
    const lost = evs.filter((e) => e.action === "removed");
    const swaps: string[] = [];
    for (const a of [...gained]) {
      const r = lost.find((x) => x.policy_type_id === a.policy_type_id);
      if (!r) continue;
      swaps.push(`${policyName(r.policy_id)} → ${policyName(a.policy_id)}`);
      gained.splice(gained.indexOf(a), 1);
      lost.splice(lost.indexOf(r), 1);
    }
    const parts: Rich[] = [];
    if (swaps.length) parts.push([add(list(swaps))]);
    if (gained.length) parts.push([add(`gained ${list(gained.map((e) => policyName(e.policy_id)))}`)]);
    if (lost.length) parts.push([rm(`lost ${list(lost.map((e) => policyName(e.policy_id)))}`)]);
    return joinRich(parts, " · ");
  }

  /** The policy changes a change caused, summarised: "Carla Diaz: Standard PTO → Tenured PTO", "4 people lost Home Office Stipend". */
  function effect(c: AuditChange): Rich {
    const ev = events(c);
    if (!ev.length) {
      if (c.entity_type === "group") return ["no effect on policies (a group grants nothing by itself)"];
      if (c.entity_type === "account") return ["can sign in again"];
      return [when(c) > ctx.clock ? "nothing changes until then" : "no policy changes"];
    }
    const people = [...new Set(ev.map((e) => e.employee_id))];
    const of = (id: string) => ev.filter((e) => e.employee_id === id);
    if (people.length === 1) {
      const self = c.entity_type === "employee" && c.entity_id === people[0];
      return [...(self ? [] : [`${nameOf(people[0]!)}: `]), ...personEffect(ev)];
    }
    if (c.entity_type === "employee" && people.includes(c.entity_id)) {
      const others = people.filter((p) => p !== c.entity_id);
      return [...personEffect(of(c.entity_id)), " · also ", ...joinRich(others.map((p) => [`${nameOf(p)}: `, ...personEffect(of(p))]), " — ")];
    }
    const kinds = new Set(ev.map((e) => `${e.action}:${e.policy_id}`));
    if (kinds.size === 1) {
      const first = ev[0]!;
      const text = `${first.action === "added" ? "gained" : "lost"} ${policyName(first.policy_id)}`;
      return [`${list(people.map(nameOf))} `, first.action === "added" ? add(text) : rm(text)];
    }
    const each = people.map((p) => personEffect(of(p)));
    if (each.every((x) => same(x, each[0]))) return [`${list(people.map(nameOf))}: `, ...each[0]!];
    const shown = people.slice(0, 3).map((p) => [`${nameOf(p)}: `, ...personEffect(of(p))]);
    return [`${people.length} people affected · `, ...joinRich(shown, " — "), ...(people.length > 3 ? [` — +${people.length - 3} more`] : [])];
  }

  /** Everything a row can be found by: its words, names, ids, policies, dates and raw values. */
  function haystack(c: AuditChange): string {
    const ev = events(c);
    return [
      plainText(sentence(c)),
      plainText(effect(c)),
      actorName(c.actor),
      c.actor,
      c.entity_id,
      entityName(c),
      c.action,
      c.effective_date,
      c.at,
      fmtDate(when(c)),
      JSON.stringify(c.before),
      JSON.stringify(c.after),
      ...ev.flatMap((e) => [e.employee_id, nameOf(e.employee_id), e.policy_id, policyName(e.policy_id), e.rule_id]),
    ]
      .join(" ")
      .toLowerCase();
  }

  /** Filter by type and by every search word (all must match). */
  function search(query: string, filter: AuditFilter): AuditChange[] {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return ctx.changes.filter((c) => matches(c, filter) && words.every((w) => haystack(c).includes(w)));
  }

  /** Why the nightly job changed things on its date (anniversaries, rule windows, scheduled changes). */
  const reasons = (c: AuditChange) => nightlyReasons(c, events(c));

  return { nameOf, policyName, policyType, groupName, ruleName, reasons, entityName, actorName, sentence, effect, haystack, search, events };
}

export type AuditLanguage = ReturnType<typeof auditLanguage>;

/** Icon tile for a change row. */
export function changeIcon(c: AuditChange): { color: string; icon: string } {
  if (c.entity_type === "employee") return { color: "blue", icon: "users" };
  if (c.entity_type === "rule") return { color: "purple", icon: "rules" };
  if (c.entity_type.startsWith("group")) return { color: "pink", icon: "group" };
  if (c.entity_type === "clock") return { color: "amber", icon: "shift" };
  if (c.entity_type === "account") return { color: "slate", icon: "lock" };
  return { color: "slate", icon: "audit" };
}
