/**
 * App-wide state: the system date ("today"), the people directory, policy names and the sidebar counts.
 *
 * Views load their own page data. After any write they call `dataChanged()`, which refreshes the shared
 * state and bumps `version`; views watch `version` and reload, so every screen reflects the change.
 */
import { api } from "@/api/client";
import type { CommandResult, ISODate, Person } from "@/api/types";
import { toast } from "@/composables/useToast";
import { fmtDate } from "@/lib/format";
import { reactive } from "vue";

export const store = reactive({
  ready: false,
  /** The system date policies resolve against. Pinned in the demo; fast-forward moves it. */
  clock: "" as ISODate,
  /** Everyone employed today, plus accepted hires whose start date is still ahead (`startsOn`). */
  people: [] as Person[],
  policyNames: {} as Record<string, string>,
  counts: { people: 0, groups: 0, rules: 0 },
  /** Anything scheduled in the next 90 days (drives the bell dot). */
  hasUpcoming: false,
  /** Global "Search people" box in the top bar. */
  search: "",
  /** Bumped after every write; views watch it to reload. */
  version: 0,
});

export const nameOf = (id: string) => store.people.find((p) => p.id === id)?.name ?? id;
export const personById = (id: string) => store.people.find((p) => p.id === id);
export const policyName = (id: string) => store.policyNames[id] ?? id;

export async function refreshPeople() {
  store.people = await api.employees.list(store.clock);
  store.counts.people = store.people.filter((p) => !p.startsOn).length;
}

async function refreshCounts() {
  const [groups, stats, upcoming] = await Promise.all([api.groups.list(store.clock), api.stats(), api.upcoming(90)]);
  store.counts.groups = groups.length;
  store.counts.rules = stats.rules;
  store.hasUpcoming = upcoming.length > 0;
}

/** First load after sign-in. */
export async function boot() {
  if (store.ready) return;
  store.clock = (await api.system()).clock;
  const [types] = await Promise.all([api.policyTypes(), refreshPeople(), refreshCounts()]);
  store.policyNames = Object.fromEntries(types.flatMap((t) => t.policies.map((p) => [p.id, p.name])));
  store.ready = true;
}

/** Call after any write: refresh shared state and tell open views to reload. */
export async function dataChanged() {
  await Promise.all([refreshPeople(), refreshCounts()]);
  store.version++;
}

/** Demo only: move "today" to `date` and run the nightly job, which applies date-driven changes. */
export async function fastForward(date: ISODate): Promise<CommandResult> {
  const r = await api.setClock(date);
  store.clock = date;
  toast(`Fast-forwarded to ${fmtDate(date)}`, `The nightly job ran for ${fmtDate(date)}: ${r.assignments.summary}`, r.assignments);
  await dataChanged();
  return r;
}
