<script setup lang="ts">
/** Rules grouped by policy type, in precedence order (overrides, then priority, then oldest), plus the create / edit form. */
import { api } from "@/api/client";
import type { PolicyType, Rule } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import PolicyTile from "@/components/PolicyTile.vue";
import { confirm } from "@/composables/useConfirm";
import { toast } from "@/composables/useToast";
import { peopleMissing } from "@/lib/coverage";
import { dataChanged, store } from "@/stores/app";
import { ref, watch } from "vue";
import RuleForm from "./RuleForm.vue";

const rules = ref<Rule[]>([]);
const types = ref<PolicyType[]>([]);
const editing = ref<Rule | null>(null);

async function load() {
  [rules.value, types.value] = await Promise.all([api.rules.list(), api.policyTypes()]);
}
watch(() => store.version, load, { immediate: true });

const RANK = { override: 2, rule: 1 } as const;
const rulesFor = (t: PolicyType) =>
  rules.value.filter((r) => r.policyTypeId === t.id).sort((a, b) => RANK[b.tier] - RANK[a.tier] || b.priority - a.priority || a.id.localeCompare(b.id));
const defaultOf = (t: PolicyType) => t.policies.find((p) => p.id === t.defaultPolicyId);
const windowed = (r: Rule) => !!r.effectiveTo || r.effectiveFrom > store.clock;

async function remove(r: Rule) {
  const p = await api.rules.previewDelete(r.id);
  // Name anyone the delete would leave without a required policy (e.g. deleting the US holiday calendar rule).
  const missing = peopleMissing(p.coverage.gaps.filter((g) => g.isNew), p.date);
  const ok = await confirm({
    title: `Delete ${r.id}?`,
    message: missing.length ? `⚠ After this, ${missing.join("; ")}. The dashboard's Coverage card flags it until a rule or default covers them.` : undefined,
    note: `Impact today: ${p.diff.summary}`,
    diff: p.diff,
    confirmLabel: missing.length ? "Delete anyway" : "Delete rule",
  });
  if (!ok) return;
  const res = await api.rules.delete(r.id);
  toast(`Deleted ${r.id}`, res.assignments.summary, res.assignments);
  if (editing.value?.id === r.id) editing.value = null;
  await dataChanged();
}
</script>

<template>
  <h1 class="page-title">Assignment rules <small>Order is precedence: overrides, then priority, then oldest. Exclusions beat inclusions.</small></h1>
  <div class="rules-layout">
    <div>
      <template v-for="t in types" :key="t.id">
        <div class="typehead">
          <PolicyTile :type-id="t.id" small />
          <h4>{{ t.name }}</h4>
          <span v-if="t.required" class="chip green" title="Everyone must have one; the dashboard's coverage check flags anyone without">required</span>
          <span class="chip" :class="t.cardinality === 'single' ? 'blue' : 'pink'">{{ t.cardinality === "single" ? "one per employee" : "many per employee" }}</span>
        </div>
        <div class="card tw">
          <table>
            <tbody>
              <tr v-for="r in rulesFor(t)" :key="r.id">
                <td style="width: 62px" class="mono muted">{{ r.id }}</td>
                <td style="width: 84px">
                  <span v-if="r.tier === 'override'" class="tag override">override</span><span v-else class="prio">p{{ r.priority }}</span>
                </td>
                <td>
                  <b style="font-weight: 500"><span v-if="r.effect === 'exclude'" class="tag exclude">exclude</span>{{ r.policyName }}</b>
                  <div class="why">
                    {{ r.name }} · when <q>{{ r.condition }}</q>
                    <template v-if="windowed(r)">
                      · <b style="color: var(--amber)">from {{ r.effectiveFrom }}<template v-if="r.effectiveTo"> to {{ r.effectiveTo }}</template></b>
                    </template>
                  </div>
                </td>
                <td style="width: 84px; text-align: right; white-space: nowrap">
                  <button class="btn ghost icon" title="Edit" @click="editing = r"><AppIcon name="edit" :size="15" /></button>
                  <button class="btn ghost icon danger" title="Delete" @click="remove(r)"><AppIcon name="x" :size="15" /></button>
                </td>
              </tr>
              <tr v-if="defaultOf(t)">
                <td />
                <td><span class="tag default">default</span></td>
                <td class="muted">{{ defaultOf(t)!.name }} · when nothing else matches</td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>
    <RuleForm :types="types" :editing="editing" @done="editing = null" />
  </div>
</template>
