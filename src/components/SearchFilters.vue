<script setup lang="ts">
import { useListOrder } from '@/composables/useListOrder'
import { t } from '@/i18n'
import { formatSize } from '@/lib/names'
import { hasFilters, KINDS, noFilters, PERIODS, SIZES } from '@/lib/searchFilters'

const { filters } = useListOrder()
</script>

<template>
  <div class="filters" role="group" :aria-label="t.filters">
    <label>
      {{ t.filterKind }}
      <select v-model="filters.kind" class="field">
        <option value="">{{ t.anyKind }}</option>
        <option v-for="kind in KINDS" :key="kind" :value="kind">{{ t.kinds[kind] }}</option>
      </select>
    </label>
    <label>
      {{ t.filterChanged }}
      <select v-model="filters.changed" class="field">
        <option value="">{{ t.anyTime }}</option>
        <option v-for="period in PERIODS" :key="period" :value="period">{{ t.periods[period] }}</option>
      </select>
    </label>
    <label>
      {{ t.filterLarger }}
      <select v-model="filters.larger" class="field">
        <option :value="0">{{ t.anySize }}</option>
        <option v-for="size in SIZES" :key="size" :value="size">{{ formatSize(size) }}</option>
      </select>
    </label>
    <button v-if="hasFilters(filters)" type="button" class="button" @click="filters = noFilters()">{{ t.clearFilters }}</button>
  </div>
</template>

<style scoped>
.filters {
  display: flex;
  flex-basis: 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
}

label {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

.field {
  width: auto;
}
</style>
