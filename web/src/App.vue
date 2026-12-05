<script setup lang="ts">
import ConfirmHost from "./components/ConfirmHost.vue";
import IconSprite from "./components/IconSprite.vue";
import ToastHost from "./components/ToastHost.vue";
</script>

<template>
  <IconSprite />
  <RouterView />
  <ToastHost />
  <ConfirmHost />
</template>
