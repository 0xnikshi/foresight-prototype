<script setup lang="ts">
/** Moon in light mode, sun in dark mode. `withLabel` renders it as a menu row instead of an icon button. */
import { isDark, toggleTheme } from "@/composables/useTheme";
import AppIcon from "./AppIcon.vue";

defineProps<{ withLabel?: boolean }>();
</script>

<template>
  <button v-if="withLabel" type="button" @click.stop="toggleTheme">
    <AppIcon :name="isDark ? 'sun' : 'moon'" />{{ isDark ? "Light mode" : "Dark mode" }}
  </button>
  <button v-else type="button" class="iconbtn" :title="isDark ? 'Switch to light mode' : 'Switch to dark mode'" @click.stop="toggleTheme">
    <AppIcon :name="isDark ? 'sun' : 'moon'" />
  </button>
</template>
