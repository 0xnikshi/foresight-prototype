<script setup lang="ts">
/** One policy slot (e.g. "Vacation") for an employee: what applies, which rule decided it, and what lost. */
import type { SlotResolution } from "@/api/types";
import PolicyTile from "./PolicyTile.vue";

/** `missing`: a required slot left empty with no rule and no default (shown as a coverage gap). */
defineProps<{ item: SlotResolution; missing?: boolean }>();
</script>

<template>
  <div class="card slot">
    <div class="card-h">
      <div class="slot-t"><PolicyTile :type-id="item.policyTypeId" /><h3>{{ item.policyTypeName }}</h3></div>
    </div>
    <div v-for="p in item.policies" :key="p.policyId" class="pol">
      <b>{{ p.policyName }}</b>
      <div class="why">
        <span class="tag" :class="p.decidedBy.tier">{{ p.decidedBy.tier }}</span>{{ p.decidedBy.ruleName }}
        <span v-if="p.decidedBy.ruleId" class="rid">{{ p.decidedBy.ruleId }}</span>
      </div>
      <div class="why">when <q>{{ p.decidedBy.condition }}</q></div>
      <div v-if="p.alsoGrantedBy.length" class="why">also granted by {{ p.alsoGrantedBy.map((r) => r.ruleName).join(", ") }}</div>
    </div>
    <div v-if="!item.policies.length && missing" class="pol none missing">Missing: everyone needs a {{ item.policyTypeName }}</div>
    <div v-else-if="!item.policies.length" class="pol none">None apply</div>
    <details v-if="item.rejected.length" class="rej">
      <summary>{{ item.rejected.length }} matched but didn't apply</summary>
      <div v-for="(r, i) in item.rejected" :key="i"><s>{{ r.policyName }}</s><br />{{ r.reason }}</div>
    </details>
    <div v-if="item.tieBroken" class="warn" style="margin: 0 18px 14px">Tie broken by rule id</div>
  </div>
</template>

<style scoped>
.missing { color: var(--red); }
</style>
