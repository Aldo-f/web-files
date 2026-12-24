<script setup lang="ts">
import { computed, type Component } from 'vue'
import { t } from '@/i18n'

/** `label` is short, because it has to fit under the icon. `help` says more. */
const props = defineProps<{ icon: Component; label: string; help?: string }>()

/** Someone who controls the page by voice says what is on the button, so the name always has that. */
const name = computed(() => {
  const { label, help } = props
  if (!help || help.toLowerCase().includes(label.toLowerCase())) return help ?? label
  return `${label}${t.value.colon}${help}`
})
</script>

<template>
  <button type="button" class="icon-button tool" :title="name" :aria-label="name">
    <component :is="icon" aria-hidden="true" />
    <span>{{ label }}</span>
  </button>
</template>

<style scoped>
.tool {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  /* Keeps the icons in one line when some texts take two. */
  align-self: flex-start;
  justify-content: flex-start;
  gap: 0.25rem;
  /* As wide as its longest word needs. */
  width: min-content;
  min-width: 4.5rem;
  height: auto;
  min-height: 2.75rem;
  padding: 0.375rem 0.125rem;
  color: var(--text);
  font-size: 0.75rem;
  line-height: 1.2;
}
</style>
