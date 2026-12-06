<script setup lang="ts">
/**
 * Coverage in a change preview (rules, group membership, termination): who the change would leave without a
 * required policy, whose gap it fixes, and gaps that were already there. Spans come from the API's check of
 * every date from today until the change takes effect, e.g. "… from Dec 5, 2026 until Jun 1, 2027".
 */
import type { CoveragePreview } from "@/api/types";
import { peopleMissing, peopleResolved } from "@/lib/coverage";
import { computed } from "vue";

const props = defineProps<{ preview: Pick<CoveragePreview, "coverage" | "date"> }>();

const gaps = (isNew: boolean) => peopleMissing(props.preview.coverage.gaps.filter((g) => g.isNew === isNew), props.preview.date);
const newGaps = computed(() => gaps(true));
const oldGaps = computed(() => gaps(false));
const fixed = computed(() => peopleResolved(props.preview.coverage.resolved, props.preview.date));
</script>

<template>
  <div v-if="newGaps.length" class="warn cov" data-testid="coverage-warning">
    <b>⚠ After this change:</b>
    <div v-for="s in newGaps" :key="s">{{ s }}.</div>
  </div>
  <div v-for="s in fixed" :key="s" class="cov-fixed" data-testid="coverage-fixed">✓ {{ s }}.</div>
  <div v-if="oldGaps.length" class="muted cov-note" data-testid="coverage-old">Already missing before this change: {{ oldGaps.join("; ") }}.</div>
</template>

<style scoped>
.cov { display: flex; flex-direction: column; gap: 3px; font-size: 12.5px; }
.cov-fixed { color: var(--green); font-size: 12.5px; margin: 6px 0; }
.cov-note { font-size: 12px; margin: 6px 0; }
</style>
