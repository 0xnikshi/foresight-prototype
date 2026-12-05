<script setup lang="ts">
/** Initials on a pastel circle; the colour is derived from the employee id so it's stable everywhere. */
import { initials } from "@/lib/format";
import { computed } from "vue";

const props = defineProps<{ id: string; name: string }>();
const COLORS = ["red", "blue", "pink", "green", "amber", "purple", "teal", "slate"];
const color = computed(() => COLORS[(parseInt(props.id.replace(/\D/g, ""), 10) || 0) % COLORS.length]);
</script>

<template>
  <span class="av" :style="{ background: `var(--${color}-soft)`, color: `var(--${color})` }">{{ initials(name) }}</span>
</template>
