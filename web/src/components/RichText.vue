<script setup lang="ts">
/** Renders a generated sentence (see lib/rich.ts): text, bold names, green gains, red losses. */
import type { Rich } from "@/lib/rich";

defineProps<{ value: Rich }>();
</script>

<template>
  <template v-for="(s, i) in value" :key="i">
    <template v-if="typeof s === 'string'">{{ s }}</template>
    <b v-else-if="'b' in s">{{ s.b }}</b>
    <span v-else-if="'add' in s" class="add-t">{{ s.add }}</span>
    <span v-else class="rm-t">{{ s.rm }}</span>
  </template>
</template>
