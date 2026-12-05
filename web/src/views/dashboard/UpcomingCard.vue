<script setup lang="ts">
/**
 * What will change on its own (scheduled moves, rule windows, anniversaries) in the next N days.
 * "Fast-forward" is a demo control: it moves "today" to the next date and runs the nightly job for it.
 */
import { api } from "@/api/client";
import type { UpcomingEntry } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import DiffList from "@/components/DiffList.vue";
import { fmtDate } from "@/lib/format";
import { fastForward, store } from "@/stores/app";
import { ref, watch } from "vue";

const days = ref(90);
const upcoming = ref<UpcomingEntry[]>([]);
const open = ref(new Set<string>());
const busy = ref(false);

async function load() {
  upcoming.value = await api.upcoming(days.value);
}
watch([days, () => store.version], load, { immediate: true });

function toggle(date: string) {
  const s = new Set(open.value);
  if (!s.delete(date)) s.add(date);
  open.value = s;
}

async function jump() {
  const next = upcoming.value[0];
  if (!next || busy.value) return;
  busy.value = true;
  try {
    await fastForward(next.date);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="card">
    <div class="card-h">
      <h3>Upcoming changes</h3>
      <select v-model.number="days" class="pill-select">
        <option :value="30">Next 30 days</option>
        <option :value="90">Next 90 days</option>
        <option :value="365">Next 12 months</option>
      </select>
    </div>
    <div class="card-b">
      <div class="list">
        <template v-for="u in upcoming" :key="u.date">
          <div class="grp">{{ fmtDate(u.date) }}</div>
          <div class="item click" @click="toggle(u.date)">
            <div class="grow">
              <div class="t"><div v-for="(c, i) in u.causes" :key="i">{{ c }}</div></div>
              <div class="s">{{ u.diff.added.length }} added · {{ u.diff.removed.length }} removed</div>
              <div v-if="open.has(u.date)" style="margin-top: 8px"><DiffList :diff="u.diff" show-who /></div>
            </div>
            <span class="act"><AppIcon name="dots" :size="16" /></span>
          </div>
        </template>
        <div v-if="!upcoming.length" class="none">Nothing changes on its own in this window.</div>
      </div>
    </div>
    <div class="card-f" style="display: flex; flex-direction: column; align-items: center; gap: 6px">
      <button class="btn red sm" :disabled="!upcoming.length || busy" @click="jump">
        <AppIcon name="play" :size="13" />
        <span>{{ upcoming[0] ? `Fast-forward to ${fmtDate(upcoming[0].date)}` : "Nothing scheduled" }}</span>
      </button>
      <small class="muted" style="font-size: 10.5px; line-height: 1.4">Demo only: moves "today" forward and runs the nightly job that applies date-driven changes.</small>
    </div>
  </div>
</template>
