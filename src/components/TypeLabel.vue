<script setup lang="ts">
import { computed } from 'vue'
import type { Entry } from '@/lib/folders'
import { typeName } from '@/lib/names'

const props = defineProps<{ entry: Entry }>()

/** Only a short ending, because a long one has no room under an icon. */
const label = computed(() => {
  const type = props.entry.kind === 'file' ? typeName(props.entry.name) : ''
  return type.length > 4 ? '' : type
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
