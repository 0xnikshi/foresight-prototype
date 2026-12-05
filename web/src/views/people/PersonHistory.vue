<script setup lang="ts">
/** Every assignment event for one person, newest first, with the change that caused it. */
import type { HistoryEntry } from "@/api/types";
import { policyName } from "@/stores/app";
import { computed } from "vue";

const props = defineProps<{ history: HistoryEntry[] | null }>();
const rows = computed(() => (props.history ?? []).slice().reverse());
const cls = (a: HistoryEntry["action"]) => (a === "added" ? "add-t" : a === "removed" ? "rm-t" : "muted");
</script>

<template>
  <div class="card tw">
    <div v-if="!history" class="pad none">Loading…</div>
    <div v-else-if="!rows.length" class="pad none">No history.</div>
    <table v-else>
      <thead>
        <tr><th>As of</th><th>Change</th><th>Policy</th><th>Rule</th><th>Caused by</th></tr>
      </thead>
      <tbody>
        <tr v-for="h in rows" :key="h.id">
          <td class="mono">{{ h.asOf }}</td>
          <td :class="cls(h.action)" style="font-weight: 500">{{ h.action }}</td>
          <td>{{ policyName(h.policyId) }} <span class="muted mono" style="font-size: 10.5px">{{ h.policyId }}</span></td>
          <td class="mono">{{ h.ruleId || "default" }}</td>
          <td>{{ h.causeType }} <b style="font-weight: 500">{{ h.causeId }}</b> {{ h.causeAction }} <span class="muted">by {{ h.actor }}</span></td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
