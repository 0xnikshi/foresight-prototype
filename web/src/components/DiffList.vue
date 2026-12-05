<script setup lang="ts">
/** "+ Ava Chen · Standard PTO" rows for an assignment diff (previews, confirmations, saved results). */
import type { PresentedDiff } from "@/api/types";
import { computed } from "vue";

const props = defineProps<{ diff: PresentedDiff; showWho?: boolean }>();
const rows = computed(() => [
  ...props.diff.added.map((a) => ({ kind: "add" as const, a })),
  ...props.diff.removed.map((a) => ({ kind: "rm" as const, a })),
]);
</script>

<template>
  <div class="diff">
    <div v-for="({ kind, a }, i) in rows" :key="i" class="d">
      <span class="pm" :class="kind">{{ kind === "add" ? "+" : "−" }}</span>
      <div>
        <template v-if="showWho"><b style="font-weight: 500">{{ a.employeeName }}</b> · </template>{{ a.policyName }}
        <span class="m">{{ a.policyTypeName }}<template v-if="kind === 'add'"> · {{ a.ruleName }}</template></span>
      </div>
    </div>
    <div v-if="!rows.length" class="none">No assignment changes.</div>
  </div>
</template>
