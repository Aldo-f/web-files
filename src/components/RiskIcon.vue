<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue'
import { computed } from 'vue'
import { t } from '@/i18n'
import type { Risk } from '@/lib/risk'

const props = defineProps<{ risk: Risk }>()
const text = computed(
  () => `${t.value.riskLevels[props.risk.level]}${t.value.colon}${t.value.risks[props.risk.reason](props.risk.actual)}`,
)
</script>

<template>
  <span :class="risk.level" :title="text">
    <TriangleAlert aria-hidden="true" />
    <span class="visually-hidden">{{ text }}</span>
  </span>
</template>

<style scoped>
span {
  position: relative;
  display: inline-flex;
  flex: none;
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
