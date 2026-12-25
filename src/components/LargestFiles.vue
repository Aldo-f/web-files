<script setup lang="ts">
import { Trash2 } from '@lucide/vue'
import { computed, useTemplateRef } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { useFolderSizes } from '@/composables/useFolderSizes'
import { t } from '@/i18n'
import { giveFocus } from '@/lib/focus'
import type { LargeFile } from '@/lib/folderSizes'
import { formatSize } from '@/lib/names'
import { showName } from '@/lib/showName'
import EntryIcon from './EntryIcon.vue'
import FileName from './FileName'
import TypeLabel from './TypeLabel.vue'

defineProps<{ blocked?: boolean }>()
const { path, openResult } = useFiles()
const { measured, removeLarge } = useFolderSizes()

const largest = computed(() => measured.value?.largest ?? [])
const placeOf = ({ levels }: LargeFile) =>
  levels.slice(path.value.length - 1).map(({ folder }) => folder.name).join(' › ')

const list = useTemplateRef('list')
async function remove(file: LargeFile, index: number) {
  await removeLarge(file)
  giveFocus(() => {
    const buttons = list.value?.querySelectorAll<HTMLElement>('.delete')
    return buttons?.[Math.min(index, buttons.length - 1)]
  })
}
</script>

<template>
  <section :aria-label="t.largestFiles">
    <p v-if="!largest.length" class="none">{{ t.noLargestFiles }}</p>
    <ol ref="list">
      <li v-for="(file, index) in largest" :key="index">
        <button type="button" class="open" @click="openResult(file)">
          <EntryIcon :entry="file.entry" />
          <TypeLabel class="type" :entry="file.entry" />
          <span class="found">
            <FileName :name="file.entry.name" />
            <small><FileName :name="placeOf(file)" /></small>
          </span>
          <span class="size">{{ formatSize(file.size) }}</span>
        </button>
        <button
          type="button"
          class="icon-button delete"
          :title="t.delete"
          :aria-label="t.deleteNamed(showName(file.entry.name))"
          :disabled="blocked"
          @click="remove(file, index)"
        >
          <Trash2 aria-hidden="true" />
        </button>
      </li>
    </ol>
  </section>
</template>

<style scoped>
section {
  flex: 1 0 12rem;
  overflow: auto;
}

@media (max-width: 48rem) {
  section {
    overflow: visible;
  }
}

.none {
  padding: 0.25rem 1rem;
  color: var(--muted);
}

ol {
  margin: 0;
  padding: 0;
  list-style: none;
}

li {
  display: flex;
  align-items: center;
  padding-inline-end: 0.5rem;
  border-block-end: 1px solid var(--line);
}

.open {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 0.625rem;
  min-width: 0;
  min-height: 2.75rem;
  padding: 0.375rem 1rem;
  border: 0;
  background: none;
  text-align: start;
}

.open:hover {
  background: var(--hover);
}

.open:focus-visible {
  outline-offset: -2px;
}

.type {
  margin-inline: -0.375rem;
}

.found {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.size {
  white-space: nowrap;
}

small {
  display: block;
  font-size: 0.8125rem;
}

small,
.size {
  color: var(--muted);
}
</style>
