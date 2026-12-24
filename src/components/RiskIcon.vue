<script setup lang="ts">
import { OctagonX, TriangleAlert } from '@lucide/vue'
import { computed } from 'vue'
import { t } from '@/i18n'
import type { Risk } from '@/lib/risk'

/** The level is also shown as a word when `word` is set. */
const props = defineProps<{ risk: Risk; word?: boolean }>()
const text = computed(
  () => `${t.value.riskLevels[props.risk.level]}${t.value.colon}${t.value.risks[props.risk.reason](props.risk.actual)}`,
)
</script>

<template>
  <span :class="risk.level" :title="text">
    <component :is="risk.level === 'danger' ? OctagonX : TriangleAlert" aria-hidden="true" />
    <span v-if="word" class="word" aria-hidden="true">{{ t.riskLevels[risk.level] }}</span>
    <span class="visually-hidden">{{ text }}</span>
  </span>
</template>

<style scoped>
span {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
}

.word {
  margin-inline-start: 0.25rem;
  font-size: 0.8125rem;
  font-weight: 600;
  white-space: nowrap;
}

svg {
  width: 1.125rem;
  height: 1.125rem;
}

.danger {
  color: var(--danger);
}

.caution {
  color: var(--caution);
}
</style>
