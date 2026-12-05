<script setup lang="ts">
/** Groups: named sets of people that rules can target. Create / rename / delete, and effective-dated membership. */
import { api } from "@/api/client";
import type { Group } from "@/api/types";
import { store } from "@/stores/app";
import { ref, watch } from "vue";
import GroupCard from "./GroupCard.vue";
import NewGroupForm from "./NewGroupForm.vue";

const groups = ref<Group[] | null>(null);
async function load() {
  groups.value = await api.groups.list(store.clock);
}
watch(() => store.version, load, { immediate: true });
</script>

<template>
  <h1 class="page-title">Groups <small>Named sets of people that rules can target, e.g. "on-call rotation gets PagerDuty"</small></h1>
  <div class="groups-layout">
    <div class="gcards">
      <GroupCard v-for="g in groups ?? []" :key="g.id" :group="g" />
      <div v-if="groups && !groups.length" class="card pad none">No groups yet. Create one on the right.</div>
    </div>
    <NewGroupForm />
  </div>
</template>
