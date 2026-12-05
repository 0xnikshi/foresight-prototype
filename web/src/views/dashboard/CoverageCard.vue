<script setup lang="ts">
/**
 * Coverage check (setup step 4): is anyone missing a policy every employee must have (pay schedule, holiday
 * calendar …)? Gaps (no rule, no default) need an admin; exclusions were decided by a rule and are only listed.
 */
import { api } from "@/api/client";
import type { Coverage } from "@/api/types";
import { plural } from "@/lib/format";
import { store } from "@/stores/app";
import { ref, watch } from "vue";

const cov = ref<Coverage>();
watch(
  () => store.version,
  async () => (cov.value = await api.coverage(store.clock)),
  { immediate: true },
);
</script>

<template>
  <div v-if="cov" class="card" data-testid="coverage">
    <div class="card-h">
      <h3>Coverage</h3>
      <span v-if="cov.gaps.length" class="chip red">{{ plural(cov.gaps.length, "gap") }}</span>
      <span v-else class="chip green">All covered</span>
    </div>
    <div class="card-b">
      <p v-if="!cov.gaps.length" class="muted cov-ok">
        All {{ cov.employees }} people have a policy in every required slot:
        {{ cov.requiredTypes.map((t) => t.name).join(", ") }}.
      </p>
      <div v-else class="list">
        <div v-for="g in cov.gaps" :key="`${g.employeeId}:${g.policyTypeId}`" class="item">
          <span class="pm rm">!</span>
          <div class="grow">
            <div class="t">
              <b style="font-weight: 500">{{ g.employeeName }}</b> has no <b style="font-weight: 500">{{ g.policyTypeName }}</b>
            </div>
            <div class="s">{{ g.reason }}. Add a rule for them, or a default for the slot.</div>
          </div>
          <span class="act cov-links">
            <RouterLink :to="`/people/${g.employeeId}`" class="link-red">Profile</RouterLink>
            <RouterLink to="/rules" class="link-red">Add rule</RouterLink>
          </span>
        </div>
      </div>
      <details v-if="cov.excluded.length" class="cov-excl">
        <summary>{{ plural(cov.excluded.length, "person", "people") }} left out on purpose</summary>
        <div v-for="e in cov.excluded" :key="`${e.employeeId}:${e.policyTypeId}`">
          <b style="font-weight: 500">{{ e.employeeName }}</b> · {{ e.policyTypeName }}: {{ e.reason }}
        </div>
      </details>
    </div>
  </div>
</template>

<style scoped>
.cov-ok { margin: 0; font-size: 12.5px; }
.cov-links { gap: 10px; align-items: center; }
.cov-excl { margin-top: 10px; font-size: 11.5px; color: var(--muted); }
.cov-excl summary { cursor: pointer; }
.cov-excl div { margin-top: 6px; padding-left: 10px; border-left: 2px solid var(--line-2); }
</style>
