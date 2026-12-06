<script setup lang="ts">
/** One group: the rules that use it, current and scheduled members, add-member with preview, rename and delete. */
import { api, type MemberInput } from "@/api/client";
import type { CoveragePreview, Group } from "@/api/types";
import AppIcon from "@/components/AppIcon.vue";
import BaseDialog from "@/components/BaseDialog.vue";
import CoverageNotes from "@/components/CoverageNotes.vue";
import DiffList from "@/components/DiffList.vue";
import PersonAvatar from "@/components/PersonAvatar.vue";
import { confirm, confirmGaps } from "@/composables/useConfirm";
import { toast } from "@/composables/useToast";
import { fmtDate, plural } from "@/lib/format";
import { dataChanged, nameOf, policyName, store } from "@/stores/app";
import { computed, ref, watch } from "vue";
import RemoveMemberDialog from "./RemoveMemberDialog.vue";

const props = defineProps<{ group: Group }>();
const g = computed(() => props.group);

const who = ref("");
const when = ref(store.clock);
const preview = ref<CoveragePreview | null>(null);
watch([who, when], () => (preview.value = null));

const candidates = computed(() => {
  const inGroup = new Set([...g.value.members, ...g.value.upcoming].map((m) => m.id));
  return store.people.filter((p) => !inGroup.has(p.id));
});

function body(): MemberInput | null {
  if (!who.value) {
    toast("Pick a person", "Choose who joins the group.");
    return null;
  }
  return { employeeId: who.value, effectiveDate: when.value };
}

async function onPreview() {
  const b = body();
  if (b) preview.value = await api.groups.previewAddMember(g.value.id, b);
}

async function onAdd() {
  const b = body();
  if (!b) return;
  // Re-check as it is now; only ask when joining would itself leave someone without a required policy.
  const p = await api.groups.previewAddMember(g.value.id, b);
  if (p.coverage.gaps.some((x) => x.isNew)) {
    preview.value = p;
    if (!(await confirmGaps(p, "Add anyway"))) return;
  }
  const r = await api.groups.addMember(g.value.id, b);
  toast(
    `${nameOf(b.employeeId)} added to ${g.value.name}`,
    b.effectiveDate > store.clock ? `Joins on ${fmtDate(b.effectiveDate)} (see Upcoming changes).` : r.assignments.summary,
    r.assignments,
  );
  who.value = "";
  await dataChanged();
}

// ---- rename
const renaming = ref(false);
const newName = ref("");
function startRename() {
  newName.value = g.value.name;
  renaming.value = true;
}
async function rename() {
  const name = newName.value.trim();
  renaming.value = false;
  if (!name || name === g.value.name) return;
  await api.groups.rename(g.value.id, name);
  toast("Group renamed", `${g.value.name} → ${name}`);
  await dataChanged();
}

// ---- delete: refused while rules use it or it still has members (the API enforces the same).
async function remove() {
  const rules = g.value.rules;
  const blocked = rules.length
    ? `${rules.length === 1 ? "Rule" : "Rules"} ${rules.map((r) => r.id).join(", ")} ${rules.length === 1 ? "uses" : "use"} this group. Change or delete ${rules.length === 1 ? "it" : "them"} first.`
    : g.value.members.length + g.value.upcoming.length
      ? "Remove its current and scheduled members first."
      : "";
  if (blocked) return toast(`Can't delete "${g.value.name}" yet`, blocked);
  if (!(await confirm({ title: `Delete "${g.value.name}"?`, message: "The group is removed from the list. Its past memberships stay in the audit trail.", confirmLabel: "Delete" })))
    return;
  await api.groups.delete(g.value.id);
  toast("Group deleted", g.value.name);
  await dataChanged();
}

const removing = ref<string | null>(null);
</script>

<template>
  <div class="card gcard">
    <div class="card-h">
      <div>
        <h3>{{ g.name }}</h3>
        <div class="gid">{{ g.id }} · {{ plural(g.members.length, "member") }}</div>
      </div>
      <div class="row" style="gap: 2px">
        <button class="btn ghost icon" title="Rename" @click="startRename"><AppIcon name="edit" :size="15" /></button>
        <button class="btn ghost icon danger" title="Delete group" @click="remove"><AppIcon name="x" :size="15" /></button>
      </div>
    </div>
    <div class="grants">
      <span v-for="r in g.rules" :key="r.id" class="chip blue" :title="r.name">{{ r.id }} · {{ policyName(r.policyId) }}</span>
      <span v-if="!g.rules.length" class="chip outline">Not used by any rule yet</span>
    </div>
    <div v-for="m in g.members" :key="m.id" class="gmember">
      <PersonAvatar :id="m.id" :name="nameOf(m.id)" />
      <div class="grow">
        <b>{{ nameOf(m.id) }}</b><small>since {{ fmtDate(m.since) }}<template v-if="m.until"> · leaves {{ fmtDate(m.until) }}</template></small>
      </div>
      <button class="btn sm ghost danger" @click="removing = m.id">Remove</button>
    </div>
    <div v-if="!g.members.length" class="gmember"><span class="none">No members on {{ fmtDate(store.clock) }}.</span></div>
    <div v-for="m in g.upcoming" :key="`u-${m.id}`" class="gmember">
      <PersonAvatar :id="m.id" :name="nameOf(m.id)" />
      <div class="grow"><b>{{ nameOf(m.id) }}</b><small style="color: var(--blue)">joins {{ fmtDate(m.since) }}</small></div>
    </div>
    <div class="gadd">
      <div class="row" style="gap: 8px">
        <select v-model="who" class="f" style="flex: 1; min-width: 150px" aria-label="Person to add">
          <option value="">Add a person…</option>
          <option v-for="p in candidates" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <input v-model="when" type="date" class="f" style="width: 150px" title="Joins on" />
      </div>
      <div class="row" style="gap: 8px">
        <button class="btn sm" @click="onPreview"><AppIcon name="eye" :size="14" />Preview</button>
        <button class="btn sm red" @click="onAdd"><AppIcon name="check" :size="14" />Add member</button>
      </div>
      <div v-if="preview">
        <div class="muted" style="margin-bottom: 6px">If added, on <b>{{ fmtDate(preview.date) }}</b>:</div>
        <CoverageNotes :preview="preview" />
        <DiffList :diff="preview.diff" show-who />
        <div v-if="!g.rules.length" class="muted" style="margin-top: 6px">No rule targets this group, so membership changes nothing yet.</div>
      </div>
    </div>

    <BaseDialog :open="renaming" @close="renaming = false">
      <template #title>Rename "{{ g.name }}"</template>
      <label class="field"><span>New name</span><input v-model="newName" class="f" @keydown.enter="rename" /></label>
      <div class="muted" style="margin-top: 8px">The id <b class="mono">{{ g.id }}</b> stays the same, so rules that use it keep working.</div>
      <template #footer>
        <button class="btn" @click="renaming = false">Cancel</button>
        <button class="btn red" @click="rename">Rename</button>
      </template>
    </BaseDialog>
    <RemoveMemberDialog v-if="removing" :group="g" :employee-id="removing" @close="removing = null" />
  </div>
</template>
