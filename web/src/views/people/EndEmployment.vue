<script setup lang="ts">
/** Termination: preview what they (and their manager) lose, confirm, then end employment on a date. */
import { api } from "@/api/client";
import type { CoveragePreview } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import CoverageNotes from "@/components/CoverageNotes.vue";
import DiffList from "@/components/DiffList.vue";
import { confirm, GAP_NOTE, newGapSentences } from "@/composables/useConfirm";
import { toast } from "@/composables/useToast";
import { fmtDate } from "@/lib/format";
import { dataChanged, store } from "@/stores/app";
import { ref, watch } from "vue";

const props = defineProps<{ personId: string; name: string; defaultDate: string }>();
const emit = defineEmits<{ ended: [date: string] }>();

const date = ref(props.defaultDate);
const preview = ref<CoveragePreview | null>(null);
watch(() => props.defaultDate, (d) => (date.value = d));
watch(date, () => (preview.value = null));

async function onPreview() {
  preview.value = await api.employees.previewTerminate(props.personId, date.value);
}

async function onEnd() {
  const d = date.value;
  // Re-check on this date: their manager can lose a required policy that came with managing them.
  const p = await api.employees.previewTerminate(props.personId, d);
  preview.value = p;
  const missing = newGapSentences(p);
  const ok = await confirm({
    title: `End ${props.name}'s employment?`,
    message:
      `${props.name} will not be employed from ${fmtDate(d)}. All their policies and group memberships end on that date. This is recorded in the audit log.` +
      (missing.length ? ` ⚠ After this, ${missing.join("; ")}. ${GAP_NOTE}` : ""),
    confirmLabel: missing.length ? "End anyway" : "End employment",
  });
  if (!ok) return;
  const r = await api.employees.terminate(props.personId, d);
  if (d > store.clock) toast(`${props.name}'s employment ends`, `Leaves on ${fmtDate(d)}. Listed under Upcoming changes.`);
  else toast(`${props.name}'s employment ends`, r.assignments.summary, r.assignments);
  await dataChanged();
  emit("ended", d);
}
</script>

<template>
  <details class="change danger">
    <summary><AppIcon name="x" :size="15" /> End employment <span class="muted" style="font-weight: 400">· preview what they (and their manager) lose</span></summary>
    <div class="row" style="margin-top: 12px">
      <span class="muted">Employment ends on</span>
      <input v-model="date" type="date" class="f" style="width: 150px" title="They are not employed from this date; their last day is the day before" />
      <button class="btn" @click="onPreview"><AppIcon name="eye" :size="15" />Preview</button>
      <button class="btn danger" style="border-color: var(--red); color: var(--red)" @click="onEnd"><AppIcon name="x" :size="15" />End employment</button>
    </div>
    <div class="muted" style="margin-top: 8px; font-size: 12px">Their last working day is the day before. Group memberships end on the same date.</div>
    <div v-if="preview" style="margin-top: 10px">
      <div class="muted" style="margin-bottom: 6px">If saved, from <b>{{ fmtDate(preview.date) }}</b>:</div>
      <CoverageNotes :preview="preview" />
      <DiffList :diff="preview.diff" show-who />
    </div>
  </details>
</template>
