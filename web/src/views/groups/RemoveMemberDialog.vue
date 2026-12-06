<script setup lang="ts">
/** Remove someone from a group on a date, with the impact re-previewed whenever the date changes. */
import { api } from "@/api/client";
import type { CoveragePreview, Group } from "@/api/types";
import BaseDialog from "@/components/BaseDialog.vue";
import CoverageNotes from "@/components/CoverageNotes.vue";
import DiffList from "@/components/DiffList.vue";
import { toast } from "@/composables/useToast";
import { fmtDate } from "@/lib/format";
import { dataChanged, nameOf, store } from "@/stores/app";
import { computed, ref, watch } from "vue";

const props = defineProps<{ group: Group; employeeId: string }>();
const emit = defineEmits<{ close: [] }>();

const date = ref(store.clock);
const preview = ref<CoveragePreview | null>(null);
/** The preview re-runs on every date change, so the warning above the button is always current: no second dialog. */
const leavesGaps = computed(() => !!preview.value?.coverage.gaps.some((g) => g.isNew));
watch(
  date,
  async (d) => {
    preview.value = null;
    if (d) preview.value = await api.groups.previewRemoveMember(props.group.id, props.employeeId, d);
  },
  { immediate: true },
);

async function remove() {
  const d = date.value;
  const r = await api.groups.removeMember(props.group.id, props.employeeId, d);
  toast(`${nameOf(props.employeeId)} removed from ${props.group.name}`, d > store.clock ? `Leaves on ${fmtDate(d)}.` : r.assignments.summary, r.assignments);
  emit("close");
  await dataChanged();
}
</script>

<template>
  <BaseDialog open @close="emit('close')">
    <template #title>Remove {{ nameOf(employeeId) }} from {{ group.name }}?</template>
    <label class="field">
      <span>Last day in the group is the day before</span>
      <input v-model="date" type="date" class="f" style="width: 170px" />
    </label>
    <template v-if="preview">
      <div class="muted" style="margin: 10px 0 6px">From <b>{{ fmtDate(preview.date) }}</b>:</div>
      <CoverageNotes :preview="preview" />
      <DiffList :diff="preview.diff" show-who />
    </template>
    <template #footer>
      <button class="btn" @click="emit('close')">Cancel</button>
      <button class="btn red" :disabled="!preview" @click="remove">{{ leavesGaps ? "Remove anyway" : "Remove" }}</button>
    </template>
  </BaseDialog>
</template>
