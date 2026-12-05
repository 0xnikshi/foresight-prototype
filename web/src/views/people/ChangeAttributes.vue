<script setup lang="ts">
/**
 * Effective-dated attribute change with a preview of the downstream assignment changes.
 * Each field offers only the values rules can match (a dropdown), people for Manager, free text only for Title.
 * Picking a country also sets the state: US needs one, anywhere else clears it (otherwise a person in Germany
 * would still match California rules).
 */
import { api, type UpdateInput } from "@/api/client";
import type { Attributes, Preview } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import DiffList from "@/components/DiffList.vue";
import { toast } from "@/composables/useToast";
import { fmtDate } from "@/lib/format";
import { ATTR_LABEL, OPT, isOptionKey, optionLabel, type EditableAttr } from "@/lib/options";
import { dataChanged, nameOf, store } from "@/stores/app";
import { computed, ref, watch } from "vue";

const props = defineProps<{ personId: string; attributes: Attributes; defaultDate: string }>();
const emit = defineEmits<{ saved: [] }>();

const key = ref<EditableAttr>("department");
const value = ref("");
const usState = ref("");
const date = ref(props.defaultDate);
const preview = ref<Preview | null>(null);
const invalid = ref(false);

const current = computed(() => props.attributes[key.value] ?? null);
const options = computed(() => (isOptionKey(key.value) ? OPT[key.value] : []));
const managers = computed(() => store.people.filter((p) => p.id !== props.personId && !p.startsOn));
const stateNeedsUs = computed(() => key.value === "state" && props.attributes.country !== "US");
const currentLabel = computed(() => optionLabel(key.value, current.value, nameOf) + (key.value === "country" && props.attributes.state ? ` (${props.attributes.state})` : ""));

watch(key, () => {
  value.value = "";
  usState.value = "";
  preview.value = null;
  invalid.value = false;
});
watch(() => props.defaultDate, (d) => (date.value = d));

function body(): UpdateInput | null {
  const v = value.value.trim();
  const err = !v ? `Choose a new ${ATTR_LABEL[key.value].toLowerCase()}.` : key.value === "country" && v === "US" && !usState.value ? "Pick the US state too." : null;
  invalid.value = !v;
  if (err) {
    toast("Nothing to change yet", err);
    return null;
  }
  const changes: UpdateInput["changes"] = { [key.value]: key.value === "managerId" && v === "none" ? null : v };
  if (key.value === "country") changes.state = v === "US" ? usState.value : null;
  return { effectiveDate: date.value, changes };
}

async function onPreview() {
  const b = body();
  if (b) preview.value = await api.employees.previewUpdate(props.personId, b);
}

async function onSave() {
  const b = body();
  if (!b) return;
  const r = await api.employees.update(props.personId, b);
  const future = b.effectiveDate > store.clock ? ". Future-dated: it applies automatically on that date (see Upcoming changes)." : "";
  toast("Change saved", `Today: ${r.assignments.summary}${future}`, r.assignments);
  preview.value = null;
  value.value = "";
  await dataChanged();
  emit("saved");
}
</script>

<template>
  <details class="change">
    <summary><AppIcon name="edit" :size="15" /> Change attributes <span class="muted" style="font-weight: 400">· preview the downstream changes before saving</span></summary>
    <div class="row" style="margin-top: 12px">
      <select v-model="key" class="f" style="width: auto" aria-label="Field">
        <option v-for="(label, k) in ATTR_LABEL" :key="k" :value="k">{{ label }}</option>
      </select>
      <span class="muted">to</span>
      <span class="row" style="gap: 8px">
        <input v-if="key === 'title'" v-model="value" class="f" :class="{ bad: invalid }" placeholder="New title" style="width: 200px" />
        <select v-else-if="key === 'managerId'" v-model="value" class="f" :class="{ bad: invalid }" style="width: auto; min-width: 170px">
          <option value="">Select manager</option>
          <option value="none">No manager{{ current ? "" : " (current)" }}</option>
          <option v-for="p in managers" :key="p.id" :value="p.id">{{ p.name }}{{ p.id === current ? " (current)" : "" }}</option>
        </select>
        <span v-else-if="stateNeedsUs" class="muted">Only US employees have a state. Change the country to US instead.</span>
        <template v-else>
          <select v-model="value" class="f" :class="{ bad: invalid }" style="width: auto; min-width: 170px">
            <option value="">Select {{ ATTR_LABEL[key].toLowerCase() }}</option>
            <option v-for="[v, l] in options" :key="v" :value="v">{{ l }}{{ v === current ? " (current)" : "" }}</option>
          </select>
          <select v-if="key === 'country' && value === 'US'" v-model="usState" class="f" style="width: auto; min-width: 170px">
            <option value="">Select state</option>
            <option v-for="[v, l] in OPT.state" :key="v" :value="v">{{ l }}{{ v === attributes.state ? " (current)" : "" }}</option>
          </select>
        </template>
      </span>
      <span class="muted">effective</span>
      <input v-model="date" type="date" class="f" style="width: 150px" />
      <button class="btn" @click="onPreview"><AppIcon name="eye" :size="15" />Preview</button>
      <button class="btn red" @click="onSave"><AppIcon name="check" :size="15" />Save change</button>
    </div>
    <div class="muted" style="margin-top: 8px; font-size: 12px">
      Currently: <b style="font-weight: 500; color: var(--ink)">{{ currentLabel }}</b>
    </div>
    <div v-if="preview" style="margin-top: 10px">
      <div class="muted" style="margin-bottom: 6px">If saved, on <b>{{ fmtDate(preview.date) }}</b>:</div>
      <DiffList :diff="preview.diff" show-who />
    </div>
  </details>
</template>
