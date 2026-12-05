<script setup lang="ts">
/**
 * "Who does this rule apply to?" as a form: match all/any of a list of conditions, each a field, an operator
 * and a value picked from known values (departments, countries, groups, people …). No JSON needed.
 * The selector model and its conversion live in lib/ruleBuilder.ts.
 */
import type { Group } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import { blankCondition, changeField, FIELDS, opsFor, type Builder, type Condition, type Field } from "@/lib/ruleBuilder";
import { store } from "@/stores/app";

const model = defineModel<Builder>({ required: true });
const props = defineProps<{ groups: Group[] }>();

const FIELD_MENU: { label: string; fields: Field[] }[] = [
  { label: "Employee details", fields: ["department", "country", "state", "employmentType", "payType", "title"] },
  { label: "Org chart and tenure", fields: ["tenureYears", "isManager", "directReports", "managerId"] },
  { label: "Groups and people", fields: ["group", "employees"] },
];

/** [value, label] choices for a condition's value picker. */
function choices(c: Condition): readonly (readonly [string, string])[] {
  const def = FIELDS[c.field];
  if (def.options) return def.options;
  if (c.field === "managerId" || c.field === "employees") return store.people.map((p) => [p.id, p.name] as const);
  if (c.field === "group") return props.groups.map((g) => [g.id, g.name] as const);
  return [];
}
const labelOf = (c: Condition, v: string) => choices(c).find(([code]) => code === v)?.[1] ?? v;

const update = (i: number, next: Condition) => {
  const conditions = [...model.value.conditions];
  conditions[i] = next;
  model.value = { ...model.value, conditions };
};
const setField = (i: number, field: Field) => update(i, changeField(model.value.conditions[i]!, field));
const add = () => model.value = { ...model.value, conditions: [...model.value.conditions, blankCondition()] };
const remove = (i: number) => model.value = { ...model.value, conditions: model.value.conditions.filter((_, j) => j !== i) };

/** Multi-value pickers: add the value chosen in the "Add …" menu, or remove a chip. */
function addValue(i: number, e: Event) {
  const el = e.target as HTMLSelectElement;
  const c = model.value.conditions[i]!;
  if (el.value && !c.values.includes(el.value)) update(i, { ...c, values: [...c.values, el.value] });
  el.value = "";
}
const dropValue = (i: number, v: string) => {
  const c = model.value.conditions[i]!;
  update(i, { ...c, values: c.values.filter((x) => x !== v) });
};
</script>

<template>
  <div class="conds">
    <div class="conds-h">
      <template v-if="model.conditions.length === 0">
        <span>Applies to <b>everyone</b>.</span>
      </template>
      <template v-else-if="model.conditions.length > 1">
        <span>People who match</span>
        <select v-model="model.match" class="f mini" aria-label="Match all or any">
          <option value="all">all</option>
          <option value="any">any</option>
        </select>
        <span>of these:</span>
      </template>
      <span v-else>People who match this:</span>
    </div>

    <div v-for="(c, i) in model.conditions" :key="i" class="cond" :data-testid="`condition-${i}`">
      <div class="cond-top">
        <select class="f" :value="c.field" aria-label="Field" @change="setField(i, ($event.target as HTMLSelectElement).value as Field)">
          <optgroup v-for="g in FIELD_MENU" :key="g.label" :label="g.label">
            <option v-for="f in g.fields" :key="f" :value="f">{{ FIELDS[f].label }}</option>
          </optgroup>
        </select>
        <select class="f op" :value="c.op" aria-label="Operator" @change="update(i, { ...c, op: ($event.target as HTMLSelectElement).value as Condition['op'] })">
          <option v-for="[op, label] in opsFor(c.field)" :key="op" :value="op">{{ label }}</option>
        </select>
        <button class="btn ghost icon" title="Remove condition" @click="remove(i)"><AppIcon name="x" :size="14" /></button>
      </div>

      <!-- value -->
      <div v-if="FIELDS[c.field].kind === 'number'" class="cond-val">
        <input class="f num" type="number" min="0" step="1" :value="c.number ?? ''" aria-label="Number"
          @input="update(i, { ...c, number: ($event.target as HTMLInputElement).value === '' ? null : Number(($event.target as HTMLInputElement).value) })" />
        <span class="muted">{{ c.field === "tenureYears" ? "years at the company" : "people reporting to them" }}</span>
      </div>
      <div v-else-if="FIELDS[c.field].kind === 'text'" class="cond-val">
        <input class="f" :value="c.values[0] ?? ''" placeholder="Exact value" aria-label="Value" @input="update(i, { ...c, values: [($event.target as HTMLInputElement).value] })" />
      </div>
      <div v-else-if="FIELDS[c.field].kind === 'group'" class="cond-val">
        <select class="f" :value="c.values[0] ?? ''" aria-label="Group" @change="update(i, { ...c, values: [($event.target as HTMLSelectElement).value] })">
          <option value="" disabled>Pick a group…</option>
          <option v-for="[id, name] in choices(c)" :key="id" :value="id">{{ name }}</option>
          <option v-if="c.values[0] && !choices(c).some(([id]) => id === c.values[0])" :value="c.values[0]">{{ c.values[0] }}</option>
        </select>
      </div>
      <div v-else-if="FIELDS[c.field].kind !== 'flag'" class="cond-val chips">
        <span v-for="v in c.values" :key="v" class="chip blue">
          {{ labelOf(c, v) }}
          <button class="chip-x" :title="`Remove ${labelOf(c, v)}`" @click="dropValue(i, v)">×</button>
        </span>
        <select class="f add" aria-label="Add value" @change="addValue(i, $event)">
          <option value="">{{ c.values.length ? "+ or…" : FIELDS[c.field].kind === "people" ? "Pick people…" : "Pick a value…" }}</option>
          <option v-for="[code, label] in choices(c).filter(([code]) => !c.values.includes(code))" :key="code" :value="code">{{ label }}</option>
        </select>
      </div>
      <div v-if="i < model.conditions.length - 1" class="joiner">{{ model.match === "all" ? "and" : "or" }}</div>
    </div>

    <button class="btn ghost sm" style="align-self: flex-start" @click="add">+ Add condition</button>
  </div>
</template>

<style scoped>
.conds { display: flex; flex-direction: column; gap: 8px; }
.conds-h { display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--ink-2); }
.f.mini { width: auto; padding: 3px 6px; font-size: 12px; }
.cond { border: 1px solid var(--line-2); border-radius: var(--r-sm); padding: 8px; display: flex; flex-direction: column; gap: 6px; position: relative; background: var(--row); }
.cond-top { display: grid; grid-template-columns: minmax(0, 1fr) 118px auto; gap: 6px; align-items: center; }
.cond-val { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.f.num { width: 80px; }
.chips .chip { font-size: 11.5px; padding: 3px 4px 3px 8px; }
.chip-x { border: 0; background: none; color: inherit; cursor: pointer; font-size: 14px; line-height: 1; padding: 0 2px; }
.f.add { width: auto; flex: 1; min-width: 120px; padding: 4px 8px; font-size: 12px; }
.joiner { position: absolute; left: 50%; bottom: -15px; transform: translateX(-50%); font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); background: var(--card); padding: 0 6px; z-index: 1; }
.cond + .cond { margin-top: 6px; }
</style>
