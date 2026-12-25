<script setup lang="ts">
import { Maximize, ZoomIn, ZoomOut } from '@lucide/vue'
import { computed } from 'vue'
import { locale, t } from '@/i18n'

const STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]

/** `min` is the smallest step. `fits` tells whether everything is in view, for a view that can do that. */
const props = withDefaults(defineProps<{ zoom: number; min?: number; fits?: boolean | null}>(), { min: 0.5, fits: null })
/** Null for everything in view. */
const emit = defineEmits<{ change: [zoom: number | null] }>()

/** A picture that fits has a size between two steps. */
const NEAR = 0.005
const smaller = computed(() => STEPS.findLast((step) => step >= props.min && step < props.zoom - NEAR))
const larger = computed(() => STEPS.find((step) => step > props.zoom + NEAR))
const percent = computed(() => props.zoom.toLocaleString(locale.value, { style: 'percent' }))
</script>

<template>
  <div class="zoom" role="group" :aria-label="t.zoom">
    <span class="visually-hidden" role="status">{{ t.zoomIs(percent) }}</span>
    <button v-if="fits !== null" type="button" class="icon-button" :title="t.fitAll" :aria-label="t.fitAll" :aria-pressed="fits" @click="emit('change', null)">
      <Maximize aria-hidden="true" />
    </button>
    <!-- Not disabled at the end, because then the keyboard would lose its place. -->
    <button type="button" class="icon-button" :title="t.zoomOut" :aria-label="t.zoomOut" :aria-disabled="!smaller" @click="smaller && emit('change', smaller)">
      <ZoomOut aria-hidden="true" />
    </button>
    <button type="button" class="button percent" :title="t.zoomReset" :aria-label="`${percent}${t.colon}${t.zoomReset}`" @click="emit('change', 1)">{{ percent }}</button>
    <button type="button" class="icon-button" :title="t.zoomIn" :aria-label="t.zoomIn" :aria-disabled="!larger" @click="larger && emit('change', larger)">
      <ZoomIn aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.zoom {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 0 1rem 0.5rem;
}

.percent {
  min-width: 4rem;
  justify-content: center;
  font-variant-numeric: tabular-nums;
}

[aria-disabled='true'] {
  opacity: 0.5;
}

[aria-pressed='true'] {
  background: var(--selected);
  color: var(--text);
}
</style>
