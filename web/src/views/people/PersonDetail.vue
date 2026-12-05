<script setup lang="ts">
/** One person's profile and every policy they have on the as-of date, with the rule that decided each one. */
import { api } from "@/api/client";
import type { EmployeeResolution, Explanation } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import PersonAvatar from "@/components/PersonAvatar.vue";
import SlotCard from "@/components/SlotCard.vue";
import { fmtDate } from "@/lib/format";
import { optionLabel } from "@/lib/options";
import { nameOf, personById, store } from "@/stores/app";
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import ChangeAttributes from "./ChangeAttributes.vue";
import EndEmployment from "./EndEmployment.vue";
import PersonHistory from "./PersonHistory.vue";

const props = defineProps<{ id: string }>();
const route = useRoute();
const router = useRouter();

/**
 * The date policies are shown for: ?asOf if chosen, otherwise today. A future hire has no policies today,
 * so they're shown as of their first day.
 */
const date = computed(() => {
  const chosen = typeof route.query.asOf === "string" ? route.query.asOf : store.clock;
  const startsOn = personById(props.id)?.startsOn;
  return startsOn && chosen < startsOn ? startsOn : chosen;
});
const setDate = (d: string) => router.replace({ query: d && d !== store.clock ? { asOf: d } : {} });

const res = ref<EmployeeResolution | null>(null);
const history = ref<Explanation["history"] | null>(null);
const notEmployed = ref(false);

async function load() {
  const [id, d] = [props.id, date.value];
  notEmployed.value = false;
  history.value = null;
  try {
    const r = await api.employees.assignments(id, d);
    if (id !== props.id || d !== date.value) return; // a newer load started
    res.value = r;
  } catch {
    res.value = null;
    notEmployed.value = true;
    return;
  }
  history.value = (await api.employees.explain(id, d)).history;
}
watch([() => props.id, date, () => store.version], load, { immediate: true });

const snap = computed(() => res.value?.snapshot);
const startsLater = computed(() => !!snap.value && snap.value.hireDate > store.clock);
const defaultEffective = computed(() => (snap.value && startsLater.value ? snap.value.hireDate : store.clock));

const facts = computed(() => {
  const s = snap.value;
  if (!s) return [];
  const a = s.attributes;
  return [
    ["department", a.department],
    ["location", [a.state, a.country].filter(Boolean).join(", ")],
    ["employment", optionLabel("employmentType", a.employmentType, nameOf)],
    ["pay", optionLabel("payType", a.payType, nameOf)],
    ["reports to", a.managerId ? nameOf(a.managerId) : "—"],
    ["tenure", `${s.derived.tenureYears.toFixed(2)} yrs`],
    ["manager", s.derived.isManager ? `yes · ${s.derived.directReports} reports` : "no"],
    ["groups", s.groups.join(", ") || "none"],
  ] as const;
});

const count = (fn: (p: EmployeeResolution["slots"][number]) => number) => res.value?.slots.reduce((n, s) => n + fn(s), 0) ?? 0;
const totals = computed(() => ({
  policies: count((s) => s.policies.length),
  byRules: count((s) => s.policies.filter((p) => p.decidedBy.tier !== "default").length),
  overrides: count((s) => s.policies.filter((p) => p.decidedBy.tier === "override").length),
  rejected: count((s) => s.rejected.length),
}));

/** After a save, go back to today's view. */
const afterSave = () => setDate("");
/** Ending employment today or earlier removes them from the directory, so leave their page. */
function afterEnd(endDate: string) {
  if (endDate <= store.clock) router.replace({ name: "people" });
  else setDate("");
}
</script>

<template>
  <div v-if="notEmployed" class="card pad none">
    Not employed on {{ fmtDate(date) }}. <button class="btn sm" @click="setDate('')">Back to today</button>
  </div>
  <div v-else-if="res && snap">
    <div class="card">
      <div v-if="startsLater" class="warn" style="margin: 14px 18px 0; background: var(--blue-soft); color: var(--blue)">
        Starts on <b>{{ fmtDate(snap.hireDate) }}</b>. These are the policies they get on day one, assigned automatically on that date.
      </div>
      <div class="profile">
        <PersonAvatar :id="id" :name="res.employeeName" />
        <div>
          <h2>{{ res.employeeName }}</h2>
          <div class="meta">{{ snap.attributes.title }} · {{ id }} · {{ startsLater ? "starts" : "hired" }} {{ fmtDate(snap.hireDate) }}</div>
        </div>
        <label class="field asof">
          <span>Policies as of</span>
          <input type="date" class="f" :value="date" @change="setDate(($event.target as HTMLInputElement).value)" />
        </label>
      </div>
      <div class="facts">
        <div v-for="[k, v] in facts" :key="k" class="fact"><span>{{ k }}</span>{{ v }}</div>
      </div>
      <ChangeAttributes :key="`c-${id}`" :person-id="id" :attributes="snap.attributes" :default-date="defaultEffective" @saved="afterSave" />
      <EndEmployment :key="`t-${id}`" :person-id="id" :name="res.employeeName" :default-date="defaultEffective" @ended="afterEnd" />
    </div>
    <div class="trio" style="margin-top: 16px">
      <div class="stat peach"><h4>Policies</h4><div class="big">{{ totals.policies }}</div><div class="sub">on {{ fmtDate(date) }}</div></div>
      <div class="stat blue"><h4>Decided by rules</h4><div class="big">{{ totals.byRules }}</div><div class="sub">{{ totals.overrides }} manual override(s)</div></div>
      <div class="stat pink"><h4>Conflicts resolved</h4><div class="big">{{ totals.rejected }}</div><div class="sub">rules that matched but didn't apply</div></div>
    </div>
    <div class="sect"><h3>Assigned policies</h3></div>
    <div class="slots"><SlotCard v-for="s in res.slots" :key="s.policyTypeId" :item="s" /></div>
    <div class="sect"><h3>History</h3></div>
    <PersonHistory :history="history" />
  </div>
  <div v-else class="card pad none"><AppIcon name="users" :size="15" /> Loading…</div>
</template>
