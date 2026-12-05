<script setup lang="ts">
import { api } from "@/api/client";
import AppIcon from "@/components/AppIcon.vue";
import { toast } from "@/composables/useToast";
import { slug } from "@/lib/format";
import { dataChanged } from "@/stores/app";
import { ref, watch } from "vue";

const name = ref("");
const id = ref("");
/** The id follows the name until the admin edits it themselves. */
const idTouched = ref(false);
watch(name, (n) => {
  if (!idTouched.value) id.value = slug(n);
});

async function create() {
  const [n, i] = [name.value.trim(), id.value.trim()];
  if (!n || !i) return toast("Can't create the group yet", "Enter a name and an id.");
  await api.groups.create({ id: i, name: n });
  toast(`Group "${n}" created`, `It grants nothing until a rule targets it. Add members, then use {"group": "${i}"} in a rule selector.`);
  name.value = "";
  id.value = "";
  idTouched.value = false;
  await dataChanged();
}
</script>

<template>
  <div class="card sticky">
    <div class="card-h"><h3>New group</h3></div>
    <div class="card-b" style="display: flex; flex-direction: column; gap: 11px">
      <label class="field"><span>Name</span><input v-model="name" class="f" placeholder="e.g. Sales leads" /></label>
      <label class="field">
        <span>Id <i class="muted" style="font-style: normal">(used in rule selectors)</i></span>
        <input v-model="id" class="f" placeholder="e.g. sales-leads" @input="idTouched = true" />
      </label>
      <button class="btn red" @click="create"><AppIcon name="check" :size="15" />Create group</button>
      <div class="muted" style="font-size: 11.5px; line-height: 1.5">
        A new group grants nothing until a rule targets it: on the Rules page use a selector like <code class="mono">{"group": "sales-leads"}</code>.
      </div>
    </div>
  </div>
</template>
