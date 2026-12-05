<script setup lang="ts">
import { api } from "@/api/client";
import type { AssignmentEvent, AuditChange, Stats } from "@/api/types";
import { fmtDate, fmtTime, plural } from "@/lib/format";
import { nameOf, policyName, store } from "@/stores/app";
import { currentUser } from "@/stores/session";
import { computed, ref, watch } from "vue";
import CoverageCard from "./dashboard/CoverageCard.vue";
import UpcomingCard from "./dashboard/UpcomingCard.vue";

const stats = ref<Stats>();
const events = ref<AssignmentEvent[]>([]);
const changes = ref<AuditChange[]>([]);

async function load() {
  [stats.value, events.value, changes.value] = await Promise.all([api.stats(), api.audit.events(), api.audit.changes()]);
}
watch(() => store.version, load, { immediate: true });

const sign = (a: AssignmentEvent["action"]) => (a === "added" ? ["add", "+", "gained"] : a === "removed" ? ["rm", "−", "lost"] : ["re", "~", "re-attributed"]);
const cause = (e: AssignmentEvent) =>
  e.cause_type === "clock" ? (e.actor === "nightly-job" ? "nightly job" : "fast-forward") : `${e.cause_type} ${e.cause_id} ${e.cause_action}`;

function describe(c: AuditChange) {
  if (c.entity_type === "clock") return c.actor === "nightly-job" ? `Nightly job ran for ${fmtDate(c.effective_date ?? "")}` : `Fast-forwarded to ${fmtDate(c.effective_date ?? "")} (nightly job)`;
  if (c.entity_type === "employee") return `${nameOf(c.entity_id)} ${c.action}`;
  if (c.entity_type === "rule") return `Rule ${c.entity_id} ${c.action}`;
  if (c.entity_type === "account") return `Account ${c.entity_id} unlocked`;
  return `${c.entity_type.replace("_", " ")} ${c.entity_id} ${c.action}`;
}

const last = computed(() => changes.value[0]);
const mine = computed(() => changes.value.filter((c) => c.actor === currentUser.value?.email).length);
const blurb = computed(() =>
  last.value?.actor === "nightly-job"
    ? "The nightly job applies date-driven changes on their day: anniversaries, scheduled moves and rule windows."
    : last.value && last.value.actor !== currentUser.value?.email
      ? "Part of the sample company's history since 2019, replayed through the same commands an admin uses."
      : "Every change is logged with who made it and the assignment changes it caused.",
);
</script>

<template>
  <h1 class="page-title">Dashboard</h1>
  <div class="dash">
    <div class="dash-left">
      <div v-if="stats" class="trio">
        <div class="stat peach">
          <h4>Employees</h4>
          <div class="big">{{ stats.employees }}</div>
          <div class="sub">{{ plural(stats.managers, "manager") }} · {{ plural(stats.contractors, "contractor") }}</div>
        </div>
        <div class="stat blue">
          <h4>Assignment rules</h4>
          <div class="big">{{ stats.rules }}</div>
          <div class="sub">{{ stats.overrides }} override · {{ stats.exclusions }} exclusion</div>
        </div>
        <div class="stat pink">
          <h4>Policy types</h4>
          <div class="big">{{ stats.policyTypes }}</div>
          <div class="sub">{{ stats.singleTypes }} one-per-employee · {{ stats.policyTypes - stats.singleTypes }} many</div>
        </div>
      </div>
      <CoverageCard />
      <div v-if="stats" class="duo">
        <div class="card wstat">
          <h4>Active assignments</h4>
          <div class="big">{{ stats.assignments }}</div>
          <div class="foot">
            <div>{{ stats.assignments - stats.fromDefaults }} from rules<br />{{ stats.fromDefaults }} from slot defaults</div>
            <span class="chip">{{ (stats.assignments / Math.max(1, stats.employees)).toFixed(1) }} per employee</span>
          </div>
        </div>
        <div class="card wstat">
          <h4>Audit trail</h4>
          <div class="big">{{ stats.changes }}</div>
          <div class="foot">
            <div>changes logged<br />{{ stats.events }} assignment events</div>
            <span class="chip red">Append-only</span>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-h"><h3>Recent assignment changes</h3><span class="chip">{{ events.length }} total</span></div>
        <div class="card-b">
          <div class="list">
            <div v-for="e in events.slice(0, 4)" :key="e.id" class="item">
              <span class="pm" :class="sign(e.action)[0]">{{ sign(e.action)[1] }}</span>
              <div class="grow">
                <div class="t">{{ nameOf(e.employee_id) }} {{ sign(e.action)[2] }} <b style="font-weight: 500">{{ policyName(e.policy_id) }}</b></div>
                <div class="s">{{ cause(e) }} · by {{ e.actor }} · as of {{ e.as_of }}</div>
              </div>
              <span class="act"><span v-if="e.rule_id" class="mono">{{ e.rule_id }}</span><span v-else class="chip outline">default</span></span>
            </div>
            <div v-if="!events.length" class="none">No changes yet.</div>
          </div>
        </div>
        <div class="card-f"><RouterLink to="/audit" class="link-red">See full audit log</RouterLink></div>
      </div>
    </div>
    <div class="dash-right">
      <div class="navy">
        <div class="nh">Recent activity</div>
        <div class="nb">
          <template v-if="last">
            <div class="time">{{ fmtTime(last.at) }}</div>
            <h5>{{ describe(last) }}</h5>
            <p>{{ blurb }}</p>
          </template>
          <div class="nf">
            <span>{{ mine ? `You made ${plural(mine, "change")} this session` : "No admin changes yet" }}</span>
            <RouterLink to="/audit" class="btn red sm">See all activity</RouterLink>
          </div>
        </div>
      </div>
      <UpcomingCard />
    </div>
  </div>
</template>
