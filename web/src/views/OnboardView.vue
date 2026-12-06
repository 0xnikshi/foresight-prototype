<script setup lang="ts">
/** Onboard a new hire: see every policy they'd get (and any knock-on effects for others) before creating them. */
import { api, type HireInput } from "@/api/client";
import type { HirePreview, PresentedDiff } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import DiffList from "@/components/DiffList.vue";
import SlotCard from "@/components/SlotCard.vue";
import { confirm } from "@/composables/useConfirm";
import { toast } from "@/composables/useToast";
import { excludedNote, missingSentence } from "@/lib/coverage";
import { fmtDate, nextEmployeeId } from "@/lib/format";
import { OPT } from "@/lib/options";
import { dataChanged, store } from "@/stores/app";
import { computed, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";

const router = useRouter();

// Only the id is filled in for you (next free E-0NN); everything else starts empty.
const empty = () => ({ id: nextEmployeeId(store.people.map((p) => p.id)), name: "", hireDate: "", title: "", department: "", managerId: "", country: "", state: "", employmentType: "", payType: "" });
const form = reactive(empty());
type Field = keyof typeof form;
const bad = ref(new Set<Field>());
const preview = ref<HirePreview | null>(null);

const managers = computed(() => store.people.filter((p) => !p.startsOn));
const isUS = computed(() => form.country === "US");
watch(isUS, (us) => !us && (form.state = ""));
// Clear a field's error as soon as it has a value.
watch(form, () => {
  for (const f of bad.value) if (String(form[f]).trim()) bad.value.delete(f);
});

const REQUIRED: [Field, string][] = [
  ["id", "employee id"],
  ["name", "name"],
  ["hireDate", "start date"],
  ["title", "title"],
  ["department", "department"],
  ["country", "country"],
  ["state", "state"],
  ["employmentType", "employment type"],
  ["payType", "pay type"],
];

function body(): HireInput | null {
  const missing = REQUIRED.filter(([f]) => !(f === "state" && !isUS.value) && !String(form[f]).trim());
  bad.value = new Set(missing.map(([f]) => f));
  if (missing.length) {
    toast("Can't onboard yet", `Please fill in: ${missing.map(([, l]) => l).join(", ")}.`);
    return null;
  }
  return {
    id: form.id.trim(),
    name: form.name.trim(),
    hireDate: form.hireDate,
    attributes: {
      department: form.department,
      title: form.title.trim(),
      country: form.country,
      state: isUS.value ? form.state : null,
      employmentType: form.employmentType,
      payType: form.payType,
      managerId: form.managerId || null,
    },
  };
}

/** Changes the hire causes for other people (e.g. their manager gains manager policies). */
const others = computed<PresentedDiff | null>(() => {
  const p = preview.value;
  if (!p) return null;
  const id = form.id.trim();
  const diff = p.impact.diff;
  return { ...diff, added: diff.added.filter((a) => a.employeeId !== id), removed: diff.removed.filter((a) => a.employeeId !== id) };
});
const totals = computed(() => {
  const slots = preview.value?.resolution.slots ?? [];
  return { policies: slots.reduce((n, s) => n + s.policies.length, 0), rejected: slots.reduce((n, s) => n + s.rejected.length, 0) };
});

/**
 * Required slots the hire would have empty (no rule, no default), e.g. no holiday calendar in a new country,
 * checked from their first day (today, if backdated) onward: a gap may open later, e.g. when a rule ends.
 */
const gaps = computed(() => preview.value?.coverage.gaps ?? []);
const firstDay = computed(() => {
  const d = preview.value?.impact.date ?? "";
  return d > store.clock ? d : store.clock;
});
/** Slot cards show the first day, so only gaps open then get the "missing" outline. */
const gapIds = computed(() => new Set(gaps.value.filter((g) => g.from === firstDay.value).map((g) => g.policyTypeId)));
const missing = computed(() => missingSentence(form.name, gaps.value, firstDay.value));

async function onPreview() {
  const b = body();
  if (b) preview.value = await api.employees.previewHire(b);
}

async function onCreate() {
  const b = body();
  if (!b) return;
  // Check coverage against the form as it is now (it may have changed since the last preview, or never been previewed).
  preview.value = await api.employees.previewHire(b);
  if (gaps.value.length) {
    const ok = await confirm({
      title: `${missing.value}`,
      message: gaps.value.map((g) => `${g.policyTypeName}: ${g.reason}.`).join(" "),
      note: "Everyone needs one. You can add a rule on the Rules page before or after hiring; the dashboard's Coverage card flags it until then.",
      confirmLabel: "Create anyway",
    });
    if (!ok) return;
  }
  const r = await api.employees.hire(b);
  const future = b.hireDate > store.clock;
  toast(
    `${b.name} onboarded`,
    future ? `Starts on ${fmtDate(b.hireDate)}. Their policies are assigned automatically on that date. It's listed under Upcoming changes on the dashboard.` : r.assignments.summary,
  );
  await dataChanged();
  Object.assign(form, empty());
  preview.value = null;
  // Straight to the new person (a future hire is shown as of their start date).
  router.push({ name: "people", params: { id: b.id } });
}
</script>

<template>
  <h1 class="page-title">Onboard <small>See every policy a new hire gets, and why, before they exist</small></h1>
  <div class="rules-layout onboard" style="grid-template-columns: 360px minmax(0, 1fr)">
    <div class="card sticky">
      <div class="card-h"><h3>New employee</h3></div>
      <div class="card-b" style="display: flex; flex-direction: column; gap: 11px">
        <div class="grid2">
          <label class="field"><span>Employee id</span><input v-model="form.id" class="f" :class="{ bad: bad.has('id') }" title="Assigned automatically; you can change it" /></label>
          <label class="field"><span>Name</span><input v-model="form.name" class="f" :class="{ bad: bad.has('name') }" placeholder="Full name" /></label>
        </div>
        <div class="grid2">
          <label class="field"><span>Start date</span><input v-model="form.hireDate" class="f" :class="{ bad: bad.has('hireDate') }" type="date" /></label>
          <label class="field"><span>Title</span><input v-model="form.title" class="f" :class="{ bad: bad.has('title') }" placeholder="e.g. Engineer" /></label>
        </div>
        <div class="grid2">
          <label class="field">
            <span>Department</span>
            <select v-model="form.department" class="f" :class="{ bad: bad.has('department') }">
              <option value="">Select…</option>
              <option v-for="[v, l] in OPT.department" :key="v" :value="v">{{ l }}</option>
            </select>
          </label>
          <label class="field">
            <span>Manager <i class="muted" style="font-style: normal">(optional)</i></span>
            <select v-model="form.managerId" class="f">
              <option value="">No manager</option>
              <option v-for="p in managers" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </label>
        </div>
        <div class="grid2">
          <label class="field">
            <span>Country</span>
            <select v-model="form.country" class="f" :class="{ bad: bad.has('country') }">
              <option value="">Select country</option>
              <option v-for="[v, l] in OPT.country" :key="v" :value="v">{{ l }}</option>
            </select>
          </label>
          <label class="field">
            <span>State (US)</span>
            <select v-model="form.state" class="f" :class="{ bad: bad.has('state') }" :disabled="!isUS">
              <option value="">Select state</option>
              <option v-for="[v, l] in OPT.state" :key="v" :value="v">{{ l }}</option>
            </select>
          </label>
        </div>
        <div class="grid2">
          <label class="field">
            <span>Employment</span>
            <select v-model="form.employmentType" class="f" :class="{ bad: bad.has('employmentType') }">
              <option value="">Select type</option>
              <option v-for="[v, l] in OPT.employmentType" :key="v" :value="v">{{ l }}</option>
            </select>
          </label>
          <label class="field">
            <span>Pay type</span>
            <select v-model="form.payType" class="f" :class="{ bad: bad.has('payType') }">
              <option value="">Select pay type</option>
              <option v-for="[v, l] in OPT.payType" :key="v" :value="v">{{ l }}</option>
            </select>
          </label>
        </div>
        <div class="row" style="margin-top: 4px">
          <button class="btn" @click="onPreview"><AppIcon name="eye" :size="15" />Preview policies</button>
          <button class="btn red" @click="onCreate"><AppIcon name="check" :size="15" />Create employee</button>
        </div>
      </div>
    </div>
    <div>
      <div v-if="!preview" class="card pad none">Preview a new hire to see their policies here.</div>
      <template v-else>
        <div class="trio" style="margin-bottom: 16px">
          <div class="stat peach"><h4>{{ form.name }}</h4><div class="big">{{ totals.policies }}</div><div class="sub">policies from {{ fmtDate(form.hireDate) }}</div></div>
          <div class="stat blue"><h4>Conflicts resolved</h4><div class="big">{{ totals.rejected }}</div><div class="sub">rules matched but didn't apply</div></div>
          <div class="stat pink">
            <h4>Knock-on effects</h4>
            <div class="big">{{ (others?.added.length ?? 0) + (others?.removed.length ?? 0) }}</div>
            <div class="sub">changes for other people</div>
          </div>
        </div>
        <div v-if="missing" class="warn cov-warn" data-testid="coverage-warning">
          <b>⚠ {{ missing }}.</b>
          <div v-for="g in gaps" :key="g.policyTypeId">{{ g.policyTypeName }}: {{ g.reason }}.</div>
          <div>Everyone needs one. Add a rule on the <RouterLink to="/rules">Rules page</RouterLink> before or after the hire; until then the dashboard's Coverage card flags it.</div>
        </div>
        <div v-if="preview.coverage.excluded.length" class="muted cov-excl">Left out on purpose: {{ excludedNote(preview.coverage.excluded) }}</div>
        <div v-if="others && (others.added.length || others.removed.length)" class="card" style="margin-bottom: 16px">
          <div class="card-h"><h3>Knock-on effects for others</h3></div>
          <div class="card-b"><DiffList :diff="others" show-who /></div>
        </div>
        <div class="slots"><SlotCard v-for="s in preview.resolution.slots" :key="s.policyTypeId" :item="s" :missing="gapIds.has(s.policyTypeId)" /></div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.cov-warn { margin: 0 0 16px; font-size: 12.5px; display: flex; flex-direction: column; gap: 4px; }
.cov-warn a { color: inherit; text-decoration: underline; }
.cov-excl { font-size: 12px; margin: -6px 0 16px; }
</style>
