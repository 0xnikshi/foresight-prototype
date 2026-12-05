<script setup lang="ts">
/** Renders the pending confirm() request (see composables/useConfirm.ts). */
import { pendingConfirm, settleConfirm } from "@/composables/useConfirm";
import BaseDialog from "./BaseDialog.vue";
import DiffList from "./DiffList.vue";
</script>

<template>
  <BaseDialog :open="!!pendingConfirm" @close="settleConfirm(false)">
    <template #title>{{ pendingConfirm?.title }}</template>
    <template v-if="pendingConfirm">
      <p v-if="pendingConfirm.message">{{ pendingConfirm.message }}</p>
      <p v-if="pendingConfirm.note" class="muted">{{ pendingConfirm.note }}</p>
      <DiffList v-if="pendingConfirm.diff" :diff="pendingConfirm.diff" show-who />
    </template>
    <template #footer>
      <button class="btn" @click="settleConfirm(false)">Cancel</button>
      <button class="btn red" @click="settleConfirm(true)">{{ pendingConfirm?.confirmLabel ?? "Confirm" }}</button>
    </template>
  </BaseDialog>
</template>
