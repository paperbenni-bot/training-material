<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

// Dropdown menu for the tutorial support row (Recordings / histories):
// VP-style popover panel instead of in-flow <details> expansion.
const props = defineProps<{ icon?: string; label: string }>()
const open = ref(false)
const root = ref<HTMLElement | null>(null)

function onDocClick(e: MouseEvent) {
  if (open.value && root.value && !root.value.contains(e.target as Node)) {
    open.value = false
  }
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') open.value = false
}
onMounted(() => {
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <span ref="root" class="gtn-support-menu">
    <button
      type="button"
      class="gtn-btn gtn-btn-alt"
      :aria-expanded="open"
      aria-haspopup="true"
      @click.stop="open = !open"
    >
      <i v-if="props.icon" :class="props.icon" aria-hidden="true"></i>
      {{ props.label }}
      <i class="fa-solid fa-chevron-down gtn-support-chevron" :class="{ 'is-open': open }" aria-hidden="true"></i>
    </button>
    <span v-if="open" class="gtn-support-panel" role="menu" @click="open = false">
      <slot />
    </span>
  </span>
</template>
