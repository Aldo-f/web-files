<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue'
import { computed, ref } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import FileName from './FileName'

const FIRST = 3

const { archiveRisks, openRisk } = useFiles()
const showsAll = ref(false)
const findings = computed(() => archiveRisks.value.findings)
const shown = computed(() => (showsAll.value ? findings.value : findings.value.slice(0, FIRST)))
</script>

<template>
  <div v-if="findings.length || archiveRisks.checkedOnly" class="risks">
    <TriangleAlert aria-hidden="true" />
    <div>
      <template v-if="findings.length">
        <p>{{ t.risksInArchive(findings.length) }}</p>
        <ul>
          <li v-for="{ path } in shown" :key="path">
            <button type="button" class="link" @click="openRisk(path)"><FileName :name="path" /></button>
          </li>
          <li v-if="shown.length < findings.length">
            <button type="button" class="link all" @click="showsAll = true">{{ t.showAllRisks }}</button>
          </li>
        </ul>
      </template>
      <p v-if="archiveRisks.checkedOnly">{{ t.checkedOnly(archiveRisks.checkedOnly) }}</p>
    </div>
  </div>
</template>

<style scoped>
.risks {
  display: flex;
  gap: 0.625rem;
  margin: 0 1rem 0.5rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--caution);
  border-radius: var(--radius);
  overflow-wrap: anywhere;
}

.risks svg {
  flex: none;
  width: 1.125rem;
  color: var(--caution);
}

ul {
  display: flex;
  flex-wrap: wrap;
  gap: 0 1rem;
  max-height: 10rem;
  overflow: auto;
}

.link {
  min-height: 1.5rem;
  border: 0;
  padding: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: start;
  text-decoration: underline;
  text-underline-offset: 0.2em;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.all {
  font-weight: 400;
}
</style>
