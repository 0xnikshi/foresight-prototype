<script setup lang="ts">
/** Soft coloured tile with the icon for a policy type (pay schedule, vacation, apps …), or any colour + icon. */
import { computed } from "vue";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{ typeId?: string; color?: string; icon?: string; small?: boolean }>();

const STYLE: Record<string, [string, string]> = {
  pay_schedule: ["amber", "pay"],
  work_schedule: ["blue", "schedule"],
  "timeoff.vacation": ["green", "vacation"],
  "timeoff.sick": ["red", "sick"],
  "timeoff.parental": ["purple", "parental"],
  holiday_calendar: ["pink", "holiday"],
  shift_policy: ["teal", "shift"],
  clock_in: ["teal", "location"],
  retirement: ["purple", "retirement"],
  benefits: ["pink", "benefits"],
  app_access: ["blue", "apps"],
  training: ["slate", "training"],
};
const look = computed(() => {
  const [c, i] = (props.typeId && STYLE[props.typeId]) || ["slate", "rules"];
  return { color: props.color ?? c, icon: props.icon ?? i };
});
</script>

<template>
  <span class="tile" :class="{ sm: small }" :style="{ background: `var(--${look.color}-soft)`, color: `var(--${look.color})` }">
    <AppIcon :name="look.icon" />
  </span>
</template>
