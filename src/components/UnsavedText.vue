<script setup lang="ts">
import { t } from '@/i18n'

defineProps<{ shown: boolean }>()
</script>

<template>
  <span class="unsaved">
    <!-- Always keeps its room, so the buttons don't move at the first change. -->
    <span class="room" aria-hidden="true">{{ t.notSaved }}</span>
    <span role="status">{{ shown ? t.notSaved : '' }}</span>
  </span>
</template>

<style scoped>
.unsaved {
  display: grid;
  color: var(--muted);
}

.unsaved > * {
  grid-area: 1 / 1;
}

.room {
  visibility: hidden;
}
</style>
