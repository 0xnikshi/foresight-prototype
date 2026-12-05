<script setup lang="ts">
/** Directory on the left, the selected person's policies on the right. URL: /people/:id?asOf=YYYY-MM-DD */
import PersonAvatar from "@/components/PersonAvatar.vue";
import { fmtDate } from "@/lib/format";
import { store } from "@/stores/app";
import { computed, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";
import PersonDetail from "./PersonDetail.vue";

const route = useRoute();
const router = useRouter();
const id = computed(() => (typeof route.params.id === "string" ? route.params.id : ""));

const filtered = computed(() => {
  const q = store.search.trim().toLowerCase();
  return store.people.filter(
    (p) => !q || [p.name, p.id, p.attributes.title, p.attributes.department, p.attributes.state, p.attributes.country].join(" ").toLowerCase().includes(q),
  );
});
const current = computed(() => filtered.value.filter((p) => !p.startsOn));
const startingSoon = computed(() => filtered.value.filter((p) => p.startsOn));

// /people with nobody selected opens the first person.
watchEffect(() => {
  const first = store.people[0];
  if (!id.value && first) router.replace({ name: "people", params: { id: first.id } });
});

/** Keep an explicitly chosen as-of date while browsing between people. */
const linkTo = (pid: string) => ({ name: "people", params: { id: pid }, query: route.query.asOf ? { asOf: route.query.asOf } : {} });
</script>

<template>
  <h1 class="page-title">People <small>Every policy an employee has, and exactly why</small></h1>
  <div class="people-layout">
    <div class="card plist">
      <RouterLink v-for="p in current" :key="p.id" :to="linkTo(p.id)" class="person" :class="{ on: p.id === id }">
        <PersonAvatar :id="p.id" :name="p.name" />
        <div>
          <b>{{ p.name }}</b><small>{{ p.attributes.title }} · {{ p.attributes.state || p.attributes.country }}</small>
        </div>
      </RouterLink>
      <template v-if="startingSoon.length">
        <div class="grp" style="padding: 10px 10px 4px">Starting soon</div>
        <RouterLink v-for="p in startingSoon" :key="p.id" :to="linkTo(p.id)" class="person" :class="{ on: p.id === id }">
          <PersonAvatar :id="p.id" :name="p.name" />
          <div>
            <b>{{ p.name }}</b><small style="color: var(--blue)">Starts {{ fmtDate(p.startsOn!) }}</small>
          </div>
        </RouterLink>
      </template>
      <div v-if="!filtered.length" class="none" style="padding: 10px">No matches</div>
    </div>
    <PersonDetail v-if="id" :id="id" />
  </div>
</template>
