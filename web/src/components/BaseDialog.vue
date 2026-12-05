<script setup lang="ts">
/**
 * Native <dialog> as a component: `open` drives showModal()/close(). Escape and backdrop clicks emit `close`.
 * Slots: title, default (body), footer.
 */
import { nextTick, onMounted, ref, watch } from "vue";

const props = defineProps<{ open: boolean; wide?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const el = ref<HTMLDialogElement>();
const body = ref<HTMLElement>();

function sync(open: boolean) {
  const d = el.value;
  if (!d) return;
  if (open && !d.open) {
    d.showModal();
    nextTick(() => body.value && (body.value.scrollTop = 0));
  } else if (!open && d.open) d.close();
}
watch(() => props.open, sync);
onMounted(() => sync(props.open));

const onBackdrop = (e: MouseEvent) => e.target === el.value && emit("close");
</script>

<template>
  <dialog ref="el" :class="{ wide }" @close="emit('close')" @click="onBackdrop">
    <template v-if="open">
      <div class="dh"><slot name="title" /></div>
      <div ref="body" class="db"><slot /></div>
      <div class="df"><slot name="footer" /></div>
    </template>
  </dialog>
</template>
