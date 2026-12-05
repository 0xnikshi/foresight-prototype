<script setup lang="ts">
/** Signed-in layout: sidebar, top bar and the current page. Loads shared state once on entry. */
import { boot, store } from "@/stores/app";
import { onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import SideNav from "./SideNav.vue";
import TopBar from "./TopBar.vue";

const route = useRoute();
const menuOpen = ref(false);
const failed = ref(false);

// On phones the sidebar slides in over the page; the CSS keys off a body class.
watch(menuOpen, (open) => document.body.classList.toggle("menu-open", open));
watch(() => route.fullPath, () => (menuOpen.value = false));

onMounted(() => boot().catch(() => (failed.value = true)));
</script>

<template>
  <div class="app">
    <SideNav />
    <div class="scrim" @click="menuOpen = false" />
    <div class="main">
      <TopBar @toggle-menu="menuOpen = !menuOpen" />
      <div class="content">
        <RouterView v-if="store.ready" :key="String(route.name)" />
        <div v-else-if="failed" class="card pad none">
          Can't reach the API. Is the backend running on port 5000? Start both with <code class="mono">npm run dev</code>.
        </div>
        <div v-else class="none">Loading…</div>
      </div>
    </div>
  </div>
</template>
