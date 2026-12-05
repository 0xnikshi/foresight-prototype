<script setup lang="ts">
/** Renders the current toast (see composables/useToast.ts). It sits on navy, so diffs are light-on-dark. */
import { currentToast, dismissToast } from "@/composables/useToast";
</script>

<template>
  <Transition name="toast">
    <div v-if="currentToast" :key="currentToast.id" class="toast navy" role="status" @click="dismissToast">
      <div class="nh">{{ currentToast.title }}</div>
      <div class="nb">
        <p v-if="currentToast.message">{{ currentToast.message }}</p>
        <template v-if="currentToast.diff">
          <div v-for="(a, i) in currentToast.diff.added" :key="`a${i}`">+ <b>{{ a.employeeName }}</b> · {{ a.policyName }}</div>
          <div v-for="(a, i) in currentToast.diff.removed" :key="`r${i}`" class="rm">− <b>{{ a.employeeName }}</b> · {{ a.policyName }}</div>
          <div v-if="!currentToast.diff.added.length && !currentToast.diff.removed.length">No assignment changes.</div>
        </template>
      </div>
    </div>
  </Transition>
</template>
