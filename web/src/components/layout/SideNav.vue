<script setup lang="ts">
import { store } from "@/stores/app";
import AppIcon from "../AppIcon.vue";

const main = [
  { to: "/", label: "Dashboard", icon: "dash", exact: true },
  { to: "/people", label: "People", icon: "users", count: "people" },
  { to: "/groups", label: "Groups", icon: "group", count: "groups" },
  { to: "/rules", label: "Rules", icon: "rules", count: "rules" },
  { to: "/onboard", label: "Onboard", icon: "plus" },
] as const;
</script>

<template>
  <aside class="side">
    <div class="logo">Foresight<b>.</b></div>
    <div class="menu-label">Main menu</div>
    <RouterLink v-for="item in main" :key="item.to" v-slot="{ href, navigate, isActive, isExactActive }" :to="item.to" custom>
      <a :href="href" class="nav" :class="{ on: 'exact' in item ? isExactActive : isActive }" @click="navigate">
        <AppIcon :name="item.icon" /><span class="txt">{{ item.label }}</span>
        <span v-if="'count' in item && store.ready" class="n">{{ store.counts[item.count] }}</span>
      </a>
    </RouterLink>
    <div class="gap" />
    <div class="menu-label">Other</div>
    <RouterLink to="/audit" class="nav" active-class="on"><AppIcon name="audit" /><span class="txt">Audit log</span></RouterLink>
    <div class="sp" />
    <div class="ver">Policy assignment engine<br />Vue · Hono · SQLite</div>
  </aside>
</template>
