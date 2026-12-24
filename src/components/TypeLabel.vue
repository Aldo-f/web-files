<script setup lang="ts">
import { computed } from 'vue'
import type { Entry } from '@/lib/folders'
import { extensionOf } from '@/lib/names'

const props = defineProps<{ entry: Entry }>()

/** Only a short ending, because a long one has no room under an icon. A number such as a year is no type. */
const label = computed(() => {
  const ending = props.entry.kind === 'file' ? extensionOf(props.entry.name) : ''
  return /^(?=.*[a-z])[a-z\d]{1,4}$/i.test(ending) ? ending.toUpperCase() : ''
})
</script>

<template>
  <!-- The name already tells this to a screen reader. -->
  <span class="type" translate="no" aria-hidden="true">{{ label }}</span>
</template>

<style scoped>
.type {
  flex: none;
  width: 2.375rem;
  font-size: 0.6875rem;
  font-weight: 600;
  color: var(--muted);
  text-align: center;
}
</style>
