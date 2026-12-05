<script setup lang="ts">
/**
 * Audit log in plain English: one line per change with names, the date it takes effect, who made it and what it
 * did to people's policies. Everything is loaded once, then searched and filtered in the browser.
 */
import { api } from "@/api/client";
import type { AuditChange } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import PolicyTile from "@/components/PolicyTile.vue";
import RichText from "@/components/RichText.vue";
import { AUDIT_FILTERS, auditLanguage, changeIcon, isBackdated, isScheduled, recordedOn, when, type AuditContext, type AuditFilter } from "@/lib/audit";
import { fmtDate, plural } from "@/lib/format";
import { store } from "@/stores/app";
import { currentUser } from "@/stores/session";
import { computed, shallowRef, ref, watch } from "vue";
import ChangeDetailDialog from "./ChangeDetailDialog.vue";

const ctx = shallowRef<AuditContext | null>(null);
const query = ref("");
const filter = ref<AuditFilter>("");
const viewing = ref<AuditChange | null>(null);

async function load() {
  const [changes, events, rules, groups, types] = await Promise.all([
    api.audit.changes(),
    api.audit.events(),
    api.rules.list(),
    api.groups.list(store.clock),
    api.policyTypes(),
  ]);
  const byChange: AuditContext["byChange"] = {};
  for (const e of events) (byChange[e.change_id] ??= []).push(e);
  ctx.value = {
    changes,
    byChange,
    rules: Object.fromEntries(rules.map((r) => [r.id, r])),
    groups: Object.fromEntries(groups.map((g) => [g.id, g.name])),
    policies: Object.fromEntries(types.flatMap((t) => t.policies.map((p) => [p.id, { name: p.name, type: t.name }]))),
    people: store.people,
    clock: store.clock,
    me: currentUser.value?.email ?? "",
  };
}
watch(() => store.version, load, { immediate: true });

const lang = computed(() => (ctx.value ? auditLanguage(ctx.value) : null));
const rows = computed(() => lang.value?.search(query.value, filter.value) ?? []);
const total = computed(() => ctx.value?.changes.length ?? 0);

/** Rows with a year header before the first change recorded in each year. */
const grouped = computed(() => {
  let year = "";
  return rows.value.map((c) => {
    const y = recordedOn(c).slice(0, 4);
    const header = y !== year ? (year = y) : null;
    return { c, header };
  });
});
</script>

<template>
  <h1 class="page-title">Audit log <small>Every change, who made it, and the assignment changes it caused</small></h1>
  <div class="row" style="margin-bottom: 12px; gap: 10px">
    <label class="search" style="flex: 1; max-width: 480px; width: auto">
      <input v-model="query" placeholder="Search by person, policy, rule, group, actor, date, value…" />
      <AppIcon name="search" />
    </label>
    <select v-model="filter" class="f" style="width: auto" aria-label="Filter by type">
      <option v-for="f in AUDIT_FILTERS" :key="f.value" :value="f.value">{{ f.label }}</option>
    </select>
    <span class="muted" style="font-size: 12px">{{ rows.length }} of {{ plural(total, "change") }}</span>
  </div>
  <div class="card" style="overflow: hidden">
    <div v-if="!lang" class="pad none">Loading…</div>
    <template v-else>
      <template v-for="{ c, header } in grouped" :key="c.id">
        <div v-if="header" class="ayear">{{ header }}</div>
        <div class="arow" @click="viewing = c">
          <PolicyTile v-bind="changeIcon(c)" />
          <div class="adate">
            {{ fmtDate(when(c)) }}
            <small v-if="isScheduled(c)" style="color: var(--blue)">scheduled</small>
            <small v-else-if="isBackdated(c)">backdated</small>
          </div>
          <div>
            <div class="asent"><RichText :value="lang.sentence(c)" /></div>
            <div class="asub">
              {{ c.actor === "nightly-job" ? "automatic" : `by ${lang.actorName(c.actor)}` }}<template v-if="isScheduled(c)"> · entered {{ fmtDate(recordedOn(c)) }}</template>
              · <RichText :value="lang.effect(c)" />
            </div>
          </div>
          <button class="btn sm" @click.stop="viewing = c"><AppIcon name="eye" :size="14" />View</button>
        </div>
      </template>
      <div v-if="!rows.length" class="pad none">No changes match{{ query ? ` "${query}"` : "" }}.</div>
    </template>
  </div>
  <ChangeDetailDialog v-if="lang" :change="viewing" :lang="lang" @close="viewing = null" />
</template>
