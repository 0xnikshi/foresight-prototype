<script setup lang="ts">
/**
 * Create a rule, or edit one (saved as a new version). "Preview impact" runs the real write in a rolled-back transaction.
 * Who it applies to is built with a form (RuleConditions); raw selector JSON is an advanced toggle, and a rule the form
 * can't show (nested AND/OR) opens straight in JSON.
 */
import { api } from "@/api/client";
import type { CoveragePreview, Group, PolicyType, PresentedDiff, Rule, RuleInput, Selector } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import DiffList from "@/components/DiffList.vue";
import { confirm } from "@/composables/useConfirm";
import { toast } from "@/composables/useToast";
import { peopleMissing, peopleResolved } from "@/lib/coverage";
import { fmtDate } from "@/lib/format";
import { EVERYONE, fromSelector, problems, toSelector, type Builder } from "@/lib/ruleBuilder";
import { describeSelector } from "@/lib/selector";
import { dataChanged, nameOf, store } from "@/stores/app";
import { computed, reactive, ref, watch } from "vue";
import RuleConditions from "./RuleConditions.vue";

const props = defineProps<{ types: PolicyType[]; editing: Rule | null }>();
const emit = defineEmits<{ done: [] }>();

const EXAMPLE: Selector = {
  all: [
    { attr: "department", op: "eq", value: "Engineering" },
    { attr: "tenureYears", op: "gte", value: 2 },
  ],
};
const EXAMPLE_SELECTOR = JSON.stringify(EXAMPLE, null, 2);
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

/** "form": the condition builder is the source of truth. "json": the textarea is. */
const mode = ref<"form" | "json">("form");
const builder = ref<Builder>(fromSelector(EXAMPLE) ?? EVERYONE);
/** Shown when a rule opened in JSON because the form can't show its condition. */
const jsonOnly = ref(false);

const groups = ref<Group[]>([]);
watch(
  () => store.version,
  async () => (groups.value = await api.groups.list(store.clock)),
  { immediate: true },
);
const names = { employeeName: nameOf, groupName: (id: string) => groups.value.find((g) => g.id === id)?.name ?? id };

function parseJson(): Selector | null {
  try {
    return JSON.parse(form.selector) as Selector;
  } catch {
    return null;
  }
}
/** The condition in plain English, as the Rules list and profiles will show it. */
const readsAs = computed(() => {
  const sel = mode.value === "form" ? toSelector(builder.value) : parseJson();
  if (!sel) return null;
  try {
    return describeSelector(sel, names);
  } catch {
    return null;
  }
});

function toJson() {
  form.selector = JSON.stringify(toSelector(builder.value), null, 2);
  mode.value = "json";
}
function toForm() {
  const sel = parseJson();
  if (!sel) return toast("Invalid selector", "The selector is not valid JSON.");
  const b = fromSelector(sel);
  if (!b) return toast("Can't show this in the form", "It uses nested all/any groups or an operator the form doesn't offer. Keep editing it as JSON.");
  builder.value = b;
  jsonOnly.value = false;
  mode.value = "form";
}

/** Result panel under the buttons: a preview or what a save did. */
const outcome = ref<{
  kind: "preview" | "saved";
  date?: string;
  summary: string;
  warnings: string[];
  diff: PresentedDiff;
  coverage?: CoveragePreview["coverage"];
} | null>(null);

/** Company-wide coverage in a preview: who this rule change would leave without a required policy, and whose gap it fixes. */
// Rule previews check every date from today until the change takes effect, so a gap may carry its own dates.
const gapsOf = (p: Pick<CoveragePreview, "coverage" | "date"> | undefined, isNew: boolean) =>
  p ? peopleMissing(p.coverage.gaps.filter((g) => g.isNew === isNew), p.date) : [];
const shown = computed(() => (outcome.value?.coverage ? { coverage: outcome.value.coverage, date: outcome.value.date! } : undefined));
const newGaps = computed(() => gapsOf(shown.value, true));
const oldGaps = computed(() => gapsOf(shown.value, false));
const fixed = computed(() => (shown.value ? peopleResolved(shown.value.coverage.resolved, shown.value.date) : []));

/** Set by a save so the "Saved." panel survives the form resetting. */
let keepOutcome = false;
watch(
  () => props.editing,
  (r) => {
    if (!keepOutcome) outcome.value = null;
    keepOutcome = false;
    if (!r) {
      Object.assign(form, blank());
      builder.value = fromSelector(EXAMPLE) ?? EVERYONE;
      mode.value = "form";
      jsonOnly.value = false;
      return;
    }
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
    const b = fromSelector(r.selector);
    if (b) builder.value = b;
    mode.value = b ? "form" : "json";
    jsonOnly.value = !b;
  },
);

function body(): RuleInput | null {
  let selector: RuleInput["selector"];
  if (mode.value === "form") {
    const missing = problems(builder.value);
    if (missing.length) {
      toast("Finish the conditions", missing.join(" "));
      return null;
    }
    selector = toSelector(builder.value);
  } else {
    const parsed = parseJson();
    if (!parsed) {
      toast("Invalid selector", "The selector is not valid JSON.");
      return null;
    }
    selector = parsed;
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

const previewOf = (b: RuleInput) => (props.editing ? api.rules.previewUpdate(props.editing.id, b) : api.rules.previewCreate(b));

async function onPreview() {
  const b = body();
  if (!b) return;
  const p = await previewOf(b);
  outcome.value = { kind: "preview", date: p.date, summary: p.diff.summary, warnings: p.warnings, diff: p.diff, coverage: p.coverage };
}

async function onSave() {
  const b = body();
  if (!b) return;
  // Re-check the rule as it is now; only ask when this change itself would leave someone without a required policy.
  const p = await previewOf(b);
  const missing = gapsOf(p, true);
  if (missing.length) {
    outcome.value = { kind: "preview", date: p.date, summary: p.diff.summary, warnings: p.warnings, diff: p.diff, coverage: p.coverage };
    const ok = await confirm({
      title: "Leave people without a required policy?",
      message: `After this change, ${missing.join("; ")}.`,
      note: "Everyone needs one. The dashboard's Coverage card flags it until a rule or default covers them.",
      confirmLabel: "Save anyway",
    });
    if (!ok) return;
  }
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
      <div class="field">
        <div class="applies-h">
          <span>{{ form.effect === "exclude" ? "Removes it from" : "Applies to" }}</span>
          <button v-if="mode === 'form'" class="linkish" @click="toJson">Edit as JSON</button>
          <button v-else class="linkish" @click="toForm">Back to the form</button>
        </div>
        <RuleConditions v-if="mode === 'form'" v-model="builder" :groups="groups" />
        <template v-else>
          <div v-if="jsonOnly" class="muted" style="font-size: 11.5px">This condition uses nesting the form can't show, so it's edited as JSON.</div>
          <textarea v-model="form.selector" class="f mono" rows="8" aria-label="Selector JSON" spellcheck="false" />
        </template>
        <div v-if="readsAs" class="reads" data-testid="reads-as">Reads as: <q>{{ readsAs }}</q></div>
      </div>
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
        <template v-if="outcome.kind === 'preview'">
          <div v-if="newGaps.length" class="warn cov" data-testid="rule-coverage-warning">
            <b>⚠ After this change:</b>
            <div v-for="s in newGaps" :key="s">{{ s }}.</div>
          </div>
          <div v-for="s in fixed" :key="s" class="cov-fixed" data-testid="rule-coverage-fixed">✓ {{ s }}.</div>
          <div v-if="oldGaps.length" class="muted cov-note">Already missing before this change: {{ oldGaps.join("; ") }}.</div>
        </template>
        <DiffList :diff="outcome.diff" show-who />
      </div>
    </div>
  </div>
</template>

<style scoped>
.applies-h { display: flex; justify-content: space-between; align-items: baseline; font-size: 11.5px; color: var(--muted); }
.linkish { border: 0; background: none; padding: 0; color: var(--blue); cursor: pointer; font-size: 11.5px; }
.linkish:hover { text-decoration: underline; }
.reads { font-size: 12px; color: var(--ink-2); background: var(--row); border: 1px dashed var(--line-2); border-radius: var(--r-sm); padding: 7px 10px; }
textarea.mono { font-size: 12px; }
.cov { display: flex; flex-direction: column; gap: 3px; font-size: 12.5px; }
.cov-fixed { color: var(--green); font-size: 12.5px; margin: 6px 0; }
.cov-note { font-size: 12px; margin: 6px 0; }
</style>
