<script setup lang="ts">
import {
  ArrowDown, ArrowUp, File as FileIcon, FileArchive, FileImage, FileMusic, FileText, FileVideo, Folder,
} from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { useFiles } from '@/composables/useFiles'
import type { Entry } from '@/lib/folders'
import { extensionOf, formatDate, formatSize } from '@/lib/names'
import { previewType } from '@/lib/preview'
import { isZip } from '@/lib/zip'

type Column = 'name' | 'modified' | 'size'

const PAGE = 300
const COLUMNS: { key: Column; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'modified', label: 'Changed' },
  { key: 'size', label: 'Size' },
]
const ICONS = { image: FileImage, video: FileVideo, audio: FileMusic, pdf: FileText, text: FileText }

const props = defineProps<{ search: string }>()
const { entries, selected, opened, loading, here, open } = useFiles()

// Newest first, because checking recent downloads is the main job.
const column = ref<Column>('modified')
const descending = ref(true)
const limit = ref(PAGE)

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

const sortValue = (entry: Entry) =>
  column.value === 'name' || entry.kind === 'directory' ? 0 : Number(entry[column.value] ?? 0)

function compare(a: Entry, b: Entry): number {
  if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
  const order = sortValue(a) - sortValue(b)
  if (order) return descending.value ? -order : order
  return column.value === 'name' && descending.value ? byName(b.name, a.name) : byName(a.name, b.name)
}

const matches = computed(() => {
  const text = props.search.trim().toLowerCase()
  return entries.value.filter((entry) => entry.name.toLowerCase().includes(text)).sort(compare)
})
const visible = computed(() => matches.value.slice(0, limit.value))
const allSelected = computed(
  () => matches.value.length > 0 && matches.value.every((entry) => selected.value.has(entry.name)),
)

watch([here, () => props.search], () => (limit.value = PAGE))

function sortBy(key: Column) {
  if (column.value === key) descending.value = !descending.value
  else {
    column.value = key
    descending.value = key !== 'name'
  }
}

function toggle(name: string) {
  if (!selected.value.delete(name)) selected.value.add(name)
}

function toggleAll() {
  selected.value = new Set(allSelected.value ? [] : matches.value.map((entry) => entry.name))
}

function iconOf(entry: Entry) {
  if (entry.kind === 'directory') return Folder
  if (isZip(entry)) return FileArchive
  const type = previewType(entry.name)
  return type ? ICONS[type.kind] : FileIcon
}

const typeOf = (entry: Entry) =>
  entry.kind === 'directory' ? 'Folder' : extensionOf(entry.name).toUpperCase() || 'File'
</script>

<template>
  <div class="list" :aria-busy="loading">
    <table v-if="matches.length">
      <thead>
        <tr>
          <th class="check">
            <input type="checkbox" aria-label="Select all" :checked="allSelected" @change="toggleAll" />
          </th>
          <th
            v-for="{ key, label } in COLUMNS"
            :key="key"
            :class="key"
            :aria-sort="column === key ? (descending ? 'descending' : 'ascending') : undefined"
          >
            <button type="button" @click="sortBy(key)">
              {{ label }}
              <component :is="descending ? ArrowDown : ArrowUp" v-if="column === key" aria-hidden="true" />
            </button>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="entry in visible"
          :key="entry.name"
          :class="{ selected: selected.has(entry.name), opened: opened?.name === entry.name }"
        >
          <td class="check">
            <input
              type="checkbox"
              :aria-label="`Select ${entry.name}`"
              :checked="selected.has(entry.name)"
              @change="toggle(entry.name)"
            />
          </td>
          <td class="name">
            <button type="button" @click="open(entry)">
              <component :is="iconOf(entry)" :class="{ strong: entry.kind === 'directory' || isZip(entry) }" aria-hidden="true" />
              <span>{{ entry.name }}</span>
            </button>
          </td>
          <td class="modified">
            {{ entry.kind === 'file' && entry.modified ? formatDate(entry.modified) : '' }}
          </td>
          <td class="size">
            {{ entry.kind === 'file' && entry.size !== null ? formatSize(entry.size) : typeOf(entry) }}
          </td>
        </tr>
      </tbody>
    </table>

    <p v-else-if="loading" class="state">Loading files…</p>
    <p v-else-if="search" class="state">No names here contain “{{ search }}”.</p>
    <p v-else class="state">This folder is empty. Drop files here to add them.</p>

    <button v-if="matches.length > limit" type="button" class="button more" @click="limit += PAGE">
      Show more ({{ matches.length - limit }} left)
    </button>
  </div>
</template>

<style scoped>
.list {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

th {
  position: sticky;
  z-index: 1;
  top: 0;
  background: var(--surface);
  box-shadow: inset 0 -1px var(--line);
  font-weight: 400;
  text-align: start;
}

th button {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 2.25rem;
  padding: 0 0.25rem;
  border: 0;
  background: none;
  color: var(--muted);
}

th button:hover {
  color: var(--text);
}

th svg {
  width: 0.875rem;
}

td {
  height: 2.5rem;
  padding: 0;
  border-block-end: 1px solid var(--line);
}

tbody tr:hover {
  background: var(--hover);
}

tbody tr.opened,
tbody tr.selected {
  background: var(--selected);
}

.check {
  width: 2.75rem;
  text-align: center;
}

.check input {
  width: 1.125rem;
  height: 1.125rem;
  vertical-align: middle;
}

.name button {
  max-width: 100%;
}

td.name button {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  width: 100%;
  min-height: 2.5rem;
  padding: 0.25rem;
  border: 0;
  background: none;
  text-align: start;
}

td.name button:focus-visible {
  outline-offset: -2px;
}

td.name span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

td.name svg {
  flex: none;
  width: 1.25rem;
  color: var(--muted);
}

td.name svg.strong {
  color: var(--accent);
}

.modified {
  width: 12rem;
}

.size {
  width: 6rem;
  padding-inline-end: 1rem;
  text-align: end;
}

td.modified,
td.size {
  overflow: hidden;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

td.modified {
  padding-inline-start: 0.25rem;
}

.state {
  padding: 3rem 1rem;
  color: var(--muted);
  text-align: center;
}

.more {
  display: flex;
  margin: 1rem auto;
}

@container (max-width: 34rem) {
  .modified {
    display: none;
  }
}
</style>
