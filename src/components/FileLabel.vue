<script setup lang="ts">
import { computed } from 'vue'
import { cutEnding } from '@/lib/names'

const props = defineProps<{ name: string; grid: boolean }>()
const parts = computed(() => cutEnding(props.name))
</script>

<template>
  <!-- Screen readers and copying get only the full name. -->
  <span v-if="!parts.ending" dir="auto">{{ name }}</span>
  <span v-else-if="grid" class="tile" dir="auto">
    {{ name }}<span class="ending" aria-hidden="true">…{{ parts.ending }}</span>
  </span>
  <span v-else class="line" dir="auto">
    <span class="visually-hidden">{{ name }}</span>
    <span class="start" aria-hidden="true">{{ parts.start }}</span>
    <span class="ending" aria-hidden="true">{{ parts.ending }}</span>
  </span>
</template>

<style scoped>
.start,
.ending {
  overflow: hidden;
  white-space: pre;
  user-select: none;
}

/* When even the ending has no room, its last part with the extension stays. */
.ending {
  display: flex;
  justify-content: flex-end;
}

.line {
  position: relative;
  display: flex;
}

.start {
  flex: 0 100000 auto;
  text-overflow: ellipsis;
}

.line .ending {
  flex: 0 1 auto;
  min-width: 0;
}

.tile {
  display: block;
  position: relative;
  background: inherit;
}

/* Covers the second line, but only when the name has a third one. Otherwise it stays above the name. */
.tile .ending {
  position: absolute;
  inset-inline: 0;
  top: clamp(-2.9em, (100% - 3.6em) * 1000, 1.45em);
  height: 1.45em;
  background: inherit;
}

.tile .ending::before,
.tile .ending::after {
  flex: 1;
  content: '';
}
</style>
