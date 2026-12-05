<script setup lang="ts">
/**
 * "View" for one audit entry, written for an HR admin: when it takes effect, who made it, what changed
 * (labelled values, not stored codes), and how it changed each person's policies. The raw record stays
 * available under "Technical details".
 */
import { api } from "@/api/client";
import type { AssignmentEvent, AuditChange } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import BaseDialog from "@/components/BaseDialog.vue";
import RichText from "@/components/RichText.vue";
import { isBackdated, isScheduled, recordedOn, when, type AuditLanguage } from "@/lib/audit";
import { changeDetails } from "@/lib/changeDetails";
import { fmtDate, fmtTime, plural } from "@/lib/format";
import { currentUser } from "@/stores/session";
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";

const props = defineProps<{ change: AuditChange | null; lang: AuditLanguage }>();
const emit = defineEmits<{ close: [] }>();
const router = useRouter();

const events = ref<AssignmentEvent[] | null>(null);
watch(
  () => props.change?.id,
  async (id) => {
    events.value = null;
    if (id !== undefined) events.value = await api.audit.events({ changeId: id });
  },
  { immediate: true },
);

const c = computed(() => props.change);
const L = computed(() => props.lang);

// ---- summary
const madeBy = computed(() => {
  const a = c.value?.actor ?? "";
  if (a === currentUser.value?.email) return { name: "You", detail: a };
  if (a === "nightly-job") return { name: "The nightly job", detail: "automatic, runs every night" };
  const name = L.value.actorName(a);
  return { name, detail: a };
});

const about = computed(() => {
  const x = c.value;
  if (!x) return "";
  switch (x.entity_type) {
    case "employee":
      return `${L.value.nameOf(x.entity_id)} (${x.entity_id})`;
    case "rule":
      return `Rule "${String(x.after?.name ?? x.before?.name ?? L.value.ruleName(x.entity_id))}" (${x.entity_id})`;
    case "group":
      return `Group "${String(x.after?.name ?? x.before?.name ?? L.value.groupName(x.entity_id))}"`;
    case "group_membership": {
      const [g = "", e = ""] = x.entity_id.split("/");
      return `${L.value.nameOf(e)} in "${L.value.groupName(g)}"`;
    }
    case "clock":
      return x.actor === "nightly-job" ? `Everything that fell due on ${fmtDate(when(x))}` : "The demo date (today)";
    case "account":
      return `The sign-in account "${x.entity_id}"`;
    default:
      return "Everyone's assignments";
  }
});

const ruleEditNote = computed(() => {
  const x = c.value;
  return !!x && x.entity_type === "rule" && x.action === "updated" && !!x.effective_date && x.effective_date < recordedOn(x)
    ? `Edits to a rule apply from the moment they're saved. The rule itself has been active since ${fmtDate(x.effective_date)}.`
    : "";
});

// ---- what changed
const details = computed(() =>
  c.value
    ? changeDetails(c.value, {
        employeeName: L.value.nameOf,
        groupName: L.value.groupName,
        policyName: L.value.policyName,
        policyType: L.value.policyType,
        nightlyReasons: L.value.reasons,
      })
    : { mode: "single" as const, rows: [] },
);
const sectionTitle = computed(() => {
  const x = c.value;
  if (!x) return "";
  if (x.entity_type === "clock" && x.actor === "nightly-job") return "Why it changed things";
  if (x.action === "hired") return "New employee";
  if (x.action === "created") return "Details";
  if (x.action === "deleted") return "What was deleted";
  if (x.entity_type === "group_membership" || x.entity_type === "account" || x.action === "terminated") return "Details";
  return "What changed";
});
const changedCount = computed(() => details.value.rows.filter((r) => r.changed).length);

// ---- effect on policies, grouped by person
interface EffectLine {
  id: number;
  kind: "swap" | "added" | "removed" | "reattributed";
  policy: string;
  type: string;
  from?: string;
  because?: string;
}
const effects = computed(() => {
  const byPerson = new Map<string, AssignmentEvent[]>();
  for (const e of events.value ?? []) byPerson.set(e.employee_id, [...(byPerson.get(e.employee_id) ?? []), e]);
  const because = (e: AssignmentEvent) => (e.rule_id ? `rule "${L.value.ruleName(e.rule_id)}"` : "the default (no rule gives anything else)");
  return [...byPerson.entries()].map(([id, evs]) => {
    const gained = evs.filter((e) => e.action === "added");
    const lost = evs.filter((e) => e.action === "removed");
    const lines: EffectLine[] = [];
    // A loss and a gain in the same slot is one change: "Vacation policy: Standard PTO → Tenured PTO".
    for (const g of [...gained]) {
      const l = lost.find((x) => x.policy_type_id === g.policy_type_id);
      if (!l) continue;
      gained.splice(gained.indexOf(g), 1);
      lost.splice(lost.indexOf(l), 1);
      lines.push({ id: g.id, kind: "swap", policy: L.value.policyName(g.policy_id), from: L.value.policyName(l.policy_id), type: L.value.policyType(g.policy_id) ?? "", because: because(g) });
    }
    for (const e of gained) lines.push({ id: e.id, kind: "added", policy: L.value.policyName(e.policy_id), type: L.value.policyType(e.policy_id) ?? "", because: because(e) });
    for (const e of evs.filter((x) => x.action === "reattributed"))
      lines.push({ id: e.id, kind: "reattributed", policy: L.value.policyName(e.policy_id), type: L.value.policyType(e.policy_id) ?? "", because: because(e) });
    for (const e of lost) lines.push({ id: e.id, kind: "removed", policy: L.value.policyName(e.policy_id), type: L.value.policyType(e.policy_id) ?? "" });
    return { id, name: L.value.nameOf(id), from: evs[0]?.as_of ?? "", lines };
  });
});
const counts = computed(() => {
  const n = { added: 0, removed: 0, reattributed: 0 };
  for (const e of events.value ?? []) n[e.action]++;
  return n;
});
const countText = computed(() => {
  const people = effects.value.length;
  const parts = [counts.value.added && `${counts.value.added} gained`, counts.value.removed && `${counts.value.removed} lost`, counts.value.reattributed && `${counts.value.reattributed} re-attributed`].filter(Boolean);
  return people ? `${plural(people, "person", "people")} · ${parts.join(" · ")}` : "";
});
const nothingNote = computed(() => {
  const x = c.value;
  if (!x) return "";
  if (x.entity_type === "group") return "A group gives nothing by itself, so nobody's policies changed. Rules that target the group do that.";
  if (x.entity_type === "account") return "Unlocking an account only lets the person sign in again. Nobody's policies changed.";
  if (isScheduled(x)) return `Nothing has changed yet. It takes effect on ${fmtDate(when(x))}, and the changes will be logged then.`;
  return "This didn't change anyone's policies.";
});

// ---- navigation
const openTarget = computed(() => {
  const t = c.value?.entity_type;
  if (t === "employee") return { icon: "users", text: `Open ${L.value.nameOf(c.value!.entity_id)}'s profile` };
  if (t === "rule") return { icon: "rules", text: "Open Rules" };
  if (t === "group" || t === "group_membership") return { icon: "group", text: "Open Groups" };
  return null;
});
function open() {
  const x = c.value;
  if (!x) return;
  emit("close");
  if (x.entity_type === "employee") router.push({ name: "people", params: { id: x.entity_id } });
  else if (x.entity_type === "rule") router.push({ name: "rules" });
  else router.push({ name: "groups" });
}
const openPerson = (id: string) => {
  emit("close");
  router.push({ name: "people", params: { id } });
};

const raw = computed(() => (c.value ? JSON.stringify({ before: c.value.before, after: c.value.after }, null, 2) : ""));
</script>

<template>
  <BaseDialog :open="!!change" wide @close="emit('close')">
    <template #title><RichText v-if="c" :value="lang.sentence(c)" /></template>
    <template v-if="c">
      <dl class="kv">
        <dt>Takes effect</dt>
        <dd>
          <b style="font-weight: 500">{{ fmtDate(when(c)) }}</b>
          <span v-if="isScheduled(c)" class="chip blue" style="margin-left: 6px">Scheduled</span>
          <span v-else-if="isBackdated(c)" class="chip slate" style="margin-left: 6px">Backdated</span>
          <div v-if="ruleEditNote" class="muted" style="font-size: 11.5px">{{ ruleEditNote }}</div>
        </dd>
        <dt>Recorded</dt>
        <dd>{{ fmtTime(c.at) }}</dd>
        <dt>Made by</dt>
        <dd>{{ madeBy.name }} <span class="muted">· {{ madeBy.detail }}</span></dd>
        <dt>About</dt>
        <dd>{{ about }}</dd>
      </dl>

      <template v-if="details.rows.length">
        <div class="dsec">
          {{ sectionTitle }}
          <span v-if="details.mode === 'compare' && changedCount" class="muted" style="font-weight: 400; font-size: 12px">{{ plural(changedCount, "field") }} changed</span>
        </div>
        <table class="mini readable">
          <thead v-if="details.mode === 'compare'">
            <tr><th /><th>Before</th><th>After</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in details.rows" :key="r.label" :class="{ same: details.mode === 'compare' && !r.changed }">
              <th scope="row">{{ r.label }}<div v-if="r.hint" class="hint">{{ r.hint }}</div></th>
              <td v-if="details.mode === 'compare'">{{ r.before }}</td>
              <td :class="{ chg: r.changed }">{{ r.after }}</td>
            </tr>
          </tbody>
        </table>
      </template>

      <div class="dsec">
        Effect on policies
        <span v-if="countText" class="muted" style="font-weight: 400; font-size: 12px">{{ countText }}</span>
      </div>
      <div v-if="!events" class="none">Loading…</div>
      <div v-else-if="!events.length" class="none">{{ nothingNote }}</div>
      <div v-else class="effects">
        <div v-for="p in effects" :key="p.id" class="effect-person">
          <div class="effect-head">
            <button class="link-red" @click="openPerson(p.id)">{{ p.name }}</button>
            <span class="muted">from {{ fmtDate(p.from) }}</span>
          </div>
          <div v-for="l in p.lines" :key="l.id" class="d">
            <span class="pm" :class="{ swap: 're', added: 'add', removed: 'rm', reattributed: 're' }[l.kind]">{{ { swap: "⇄", added: "+", removed: "−", reattributed: "~" }[l.kind] }}</span>
            <div>
              <template v-if="l.kind === 'swap'">{{ l.type || "Policy" }}: {{ l.from }} → <b>{{ l.policy }}</b></template>
              <template v-else-if="l.kind === 'added'">Gained <b>{{ l.policy }}</b><span v-if="l.type" class="muted"> · {{ l.type }}</span></template>
              <template v-else-if="l.kind === 'removed'">Lost <b>{{ l.policy }}</b><span v-if="l.type" class="muted"> · {{ l.type }}</span></template>
              <template v-else><b>{{ l.policy }}</b> is now given by a different rule<span v-if="l.type" class="muted"> · {{ l.type }}</span></template>
              <span v-if="l.because" class="m">because of {{ l.because }}</span>
            </div>
          </div>
        </div>
      </div>

      <div v-if="openTarget" style="margin-top: 14px">
        <button class="btn sm" @click="open"><AppIcon :name="openTarget.icon" :size="14" />{{ openTarget.text }}</button>
      </div>

      <details class="tech">
        <summary>Technical details</summary>
        <dl class="kv">
          <dt>Change</dt>
          <dd class="mono">#{{ c.id }} · {{ c.entity_type }} {{ c.entity_id }} · {{ c.action }}</dd>
          <dt>Effective date</dt>
          <dd class="mono">{{ c.effective_date ?? "—" }}</dd>
          <dt>Recorded at</dt>
          <dd class="mono">{{ c.at }}</dd>
          <dt>Actor</dt>
          <dd class="mono">{{ c.actor }}</dd>
        </dl>
        <pre v-if="c.before !== null || c.after !== null" class="json">{{ raw }}</pre>
      </details>
    </template>
    <template #footer>
      <span class="muted" style="margin-right: auto; font-size: 12px">Audit entries are append-only: they are never edited or deleted.</span>
      <button class="btn" @click="emit('close')">Close</button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.readable th[scope="row"] {
  width: 170px;
  font-weight: 500;
  color: var(--ink-2);
  background: transparent;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
}
.readable .hint {
  font-weight: 400;
  font-size: 11px;
  color: var(--muted);
  margin-top: 2px;
}
.readable tr.same td,
.readable tr.same th[scope="row"] {
  color: var(--muted);
}
.effects {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.effect-person {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.effect-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 13px;
}
.effect-head .link-red {
  font-size: 13px;
}
.effects .d {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  background: var(--row);
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  padding: 8px 10px;
  font-size: 12.5px;
}
.effects .d b {
  font-weight: 500;
}
.effects .m {
  color: var(--muted);
  font-size: 11px;
  display: block;
}
.tech {
  margin-top: 18px;
  border-top: 1px dashed var(--line-2);
  padding-top: 10px;
  font-size: 12px;
}
.tech summary {
  cursor: pointer;
  color: var(--muted);
}
.tech .kv {
  margin-top: 8px;
}
</style>
