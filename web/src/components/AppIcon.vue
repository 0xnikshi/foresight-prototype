<script setup lang="ts">
/** One icon from the sprite in IconSprite.vue. */
defineProps<{ name: string; size?: number }>();
</script>

<template>
  <svg class="i" :style="size ? { width: `${size}px`, height: `${size}px` } : undefined" aria-hidden="true">
    <use :href="`#i-${name}`" />
  </svg>
</template>
