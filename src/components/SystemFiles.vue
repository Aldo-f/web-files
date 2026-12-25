<script setup lang="ts">
import { ref } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import FileName from './FileName'

const { systemFiles, openRisk } = useFiles()
const showsNames = ref(false)
</script>

<template>
  <div v-if="systemFiles.length" class="system">
    <p>
      {{ t.systemFiles(systemFiles.length) }}
      <button type="button" class="link" :aria-expanded="showsNames" @click="showsNames = !showsNames">{{ t.show }}</button>
    </p>
    <ul v-if="showsNames">
      <li v-for="path in systemFiles" :key="path">
        <button type="button" class="link" @click="openRisk(path)"><FileName :name="path" /></button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.system {
  margin: 0 1rem 0.5rem;
  padding-inline: 0.75rem;
  color: var(--muted);
  overflow-wrap: anywhere;
}

ul {
  max-height: 10rem;
  overflow: auto;
}

.link {
  min-height: 1.5rem;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: start;
  text-decoration: underline;
  text-underline-offset: 0.2em;
  overflow-wrap: anywhere;
  cursor: pointer;
}
</style>
