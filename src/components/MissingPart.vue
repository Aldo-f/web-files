<script setup lang="ts">
import { t } from '@/i18n'

// It stands in for components with other properties and events.
defineOptions({ inheritAttrs: false })
</script>

<template>
  <p role="status">{{ t.errors.missingPart }}</p>
</template>

<style scoped>
p {
  padding: 0 1rem 1rem;
  color: var(--muted);
}
</style>
