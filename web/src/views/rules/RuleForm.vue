<script setup lang="ts">
/** Create a rule, or edit one (saved as a new version). "Preview impact" runs the real write in a rolled-back transaction. */
import { api } from "@/api/client";
import type { PolicyType, PresentedDiff, Rule, RuleInput } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import DiffList from "@/components/DiffList.vue";
import { toast } from "@/composables/useToast";
import { fmtDate } from "@/lib/format";
import { dataChanged, store } from "@/stores/app";
import { reactive, ref, watch } from "vue";

const props = defineProps<{ types: PolicyType[]; editing: Rule | null }>();
const emit = defineEmits<{ done: [] }>();

const EXAMPLE_SELECTOR = JSON.stringify(
  {
    all: [
      { attr: "department", op: "eq", value: "Engineering" },
      { attr: "tenureYears", op: "gte", value: 2 },
    ],
  },
  null,
  2,
);
const blank = () => ({
  name: "Senior engineers get AWS",
  policyId: "app.aws",
  tier: "rule" as RuleInput["tier"],
  effect: "include" as RuleInput["effect"],
  priority: 10,
  effectiveFrom: store.clock,
  effectiveTo: "",
  selector: EXAMPLE_SELECTOR,
});
const form = reactive(blank());

/** Result panel under the buttons: a preview or what a save did. */
const outcome = ref<{ kind: "preview" | "saved"; date?: string; summary: string; warnings: string[]; diff: PresentedDiff } | null>(null);

/** Set by a save so the "Saved." panel survives the form resetting. */
let keepOutcome = false;
watch(
  () => props.editing,
  (r) => {
    if (!keepOutcome) outcome.value = null;
    keepOutcome = false;
    if (!r) return Object.assign(form, blank());
    Object.assign(form, {
      name: r.name,
      policyId: r.policyId,
      tier: r.tier,
      effect: r.effect,
      priority: r.priority,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo ?? "",
      selector: JSON.stringify(r.selector, null, 2),
    });
  },
);

function body(): RuleInput | null {
  let selector: RuleInput["selector"];
  try {
    selector = JSON.parse(form.selector);
  } catch {
    toast("Invalid selector", "The selector is not valid JSON.");
    return null;
  }
  return {
    name: form.name,
    policyId: form.policyId,
    tier: form.tier,
    effect: form.effect,
    priority: Number(form.priority),
    effectiveFrom: form.effectiveFrom,
    effectiveTo: form.effectiveTo || null,
    selector,
  };
}

async function onPreview() {
  const b = body();
  if (!b) return;
  const p = props.editing ? await api.rules.previewUpdate(props.editing.id, b) : await api.rules.previewCreate(b);
  outcome.value = { kind: "preview", date: p.date, summary: p.diff.summary, warnings: p.warnings, diff: p.diff };
}

async function onSave() {
  const b = body();
  if (!b) return;
  const r = props.editing ? await api.rules.update(props.editing.id, b) : await api.rules.create(b);
  toast(props.editing ? `${props.editing.id} saved` : "Rule created", `Today: ${r.assignments.summary}`, r.assignments);
  outcome.value = { kind: "saved", summary: r.assignments.summary, warnings: r.warnings, diff: r.assignments };
  keepOutcome = !!props.editing;
  emit("done");
  await dataChanged();
}
</script>

<template>
  <div class="card sticky">
    <div class="card-h">
      <h3>{{ editing ? `Edit ${editing.id} → v${editing.version + 1}` : "New rule" }}</h3>
      <button v-if="editing" class="btn ghost sm" @click="emit('done')">Cancel edit</button>
    </div>
    <div class="card-b" style="display: flex; flex-direction: column; gap: 11px">
      <label class="field"><span>Name</span><input v-model="form.name" class="f" /></label>
      <label class="field">
        <span>Policy</span>
        <select v-model="form.policyId" class="f">
          <optgroup v-for="t in types" :key="t.id" :label="t.name">
            <option v-for="p in t.policies" :key="p.id" :value="p.id">{{ p.name }}</option>
          </optgroup>
        </select>
      </label>
      <div class="grid3">
        <label class="field">
          <span>Tier</span>
          <select v-model="form.tier" class="f"><option value="rule">Rule</option><option value="override">Override</option></select>
        </label>
        <label class="field">
          <span>Effect</span>
          <select v-model="form.effect" class="f"><option value="include">Assign</option><option value="exclude">Exclude</option></select>
        </label>
        <label class="field"><span>Priority</span><input v-model.number="form.priority" class="f" type="number" /></label>
      </div>
      <div class="grid2">
        <label class="field"><span>Effective from</span><input v-model="form.effectiveFrom" class="f" type="date" /></label>
        <label class="field"><span>Until (optional)</span><input v-model="form.effectiveTo" class="f" type="date" /></label>
      </div>
      <label class="field"><span>Applies to (selector JSON)</span><textarea v-model="form.selector" class="f" rows="7" /></label>
      <div class="row">
        <button class="btn" @click="onPreview"><AppIcon name="eye" :size="15" />Preview impact</button>
        <button class="btn red" @click="onSave"><AppIcon name="check" :size="15" />Save rule</button>
      </div>
      <div v-if="outcome">
        <div v-if="outcome.kind === 'preview'" class="muted" style="margin: 4px 0 8px">
          Impact on <b>{{ fmtDate(outcome.date!) }}</b> · {{ outcome.summary }}
        </div>
        <div v-else style="margin: 4px 0 8px"><b style="font-weight: 500">Saved.</b> <span class="muted">Today: {{ outcome.summary }}</span></div>
        <div v-for="(w, i) in outcome.warnings" :key="i" class="warn">⚠ {{ w }}</div>
        <DiffList :diff="outcome.diff" show-who />
      </div>
    </div>
  </div>
</template>
