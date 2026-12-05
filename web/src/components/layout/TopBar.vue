<script setup lang="ts">
/** Search, the demo "today", upcoming-changes bell, theme switch and the account menu. */
import { fmtDate, initials } from "@/lib/format";
import { store } from "@/stores/app";
import { currentUser, expiresAt, signOut } from "@/stores/session";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import AppIcon from "../AppIcon.vue";
import ThemeToggle from "../ThemeToggle.vue";

defineEmits<{ "toggle-menu": [] }>();
const router = useRouter();
const route = useRoute();
const search = ref<HTMLInputElement>();
const menu = ref(false);
const me = ref<HTMLElement>();
const user = computed(() => currentUser.value ?? { name: "", email: "", role: "" });
const until = computed(() =>
  expiresAt.value ? new Date(expiresAt.value).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "",
);

// Typing in the search box takes you to People, which filters as you type.
function onSearch() {
  if (route.name !== "people") router.push({ name: "people" });
}

function onKey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key === "k") {
    e.preventDefault();
    search.value?.focus();
  }
}
const onDocClick = (e: MouseEvent) => {
  if (!me.value?.contains(e.target as Node)) menu.value = false;
};
onMounted(() => {
  document.addEventListener("keydown", onKey);
  document.addEventListener("click", onDocClick);
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKey);
  document.removeEventListener("click", onDocClick);
});

// Signing out ends the session; the router watches for that and goes to the sign-in page.
function logout() {
  menu.value = false;
  signOut();
}
</script>

<template>
  <header class="top">
    <button class="iconbtn burger" title="Menu" @click="$emit('toggle-menu')"><AppIcon name="menu" /></button>
    <label class="search">
      <input ref="search" v-model="store.search" placeholder="Search people" @input="onSearch" />
      <AppIcon name="search" />
    </label>
    <div class="sp" />
    <div class="clock">
      <span class="tile sm" style="background: var(--red-soft); color: var(--red)"><AppIcon name="cal" /></span>
      <div class="lbl" style="text-align: left">Today<b>{{ store.clock ? fmtDate(store.clock) : "" }}</b></div>
      <span class="chip outline" title="The demo pins &quot;today&quot; so it's reproducible. Fast-forward it from Upcoming changes on the dashboard.">demo clock</span>
    </div>
    <RouterLink to="/" class="iconbtn" title="Upcoming changes">
      <AppIcon name="bell" /><span v-if="store.hasUpcoming" class="badge" />
    </RouterLink>
    <ThemeToggle />
    <div ref="me" class="me" :title="user.email" @click="menu = !menu">
      <span class="av" style="background: var(--red-soft); color: var(--red)">{{ initials(user.name).toUpperCase() }}</span>
      <span class="name">{{ user.name }}</span>
      <AppIcon name="chev" :size="14" style="color: var(--faint)" />
      <div v-if="menu" class="menu-pop" @click.stop>
        <div class="who">
          <b>{{ user.name }}</b><small>{{ user.email }}</small><small style="display: block">{{ user.role }}</small>
          <small v-if="until" class="until" title="Sessions last 60 minutes from sign-in">Signed in until {{ until }}</small>
        </div>
        <ThemeToggle with-label />
        <button class="out" @click="logout"><AppIcon name="logout" />Sign out</button>
      </div>
    </div>
  </header>
</template>
