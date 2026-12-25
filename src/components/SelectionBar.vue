<script setup lang="ts">
import {
  Archive, Check, ChevronUp, Copy, Download, Files, FolderInput, FolderOpen, Merge, PackagePlus, Pencil, Trash2, Undo2, X,
} from '@lucide/vue'
import {
  computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch, type FunctionalComponent,
} from 'vue'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import { hasArchiveInside, isArchive } from '@/lib/archives'
import type { Entry, FileEntry } from '@/lib/folders'
import { fitsInPdf, isPdf } from '@/lib/pdf'
import { pieceInName } from '@/lib/zipParts'

defineProps<{
  /** Whether there are files on screen to tick. */
  canTick: boolean
  /** Whether the browser refuses changes in this folder. */
  blocked?: boolean
}>()
const emit = defineEmits<{
  extract: [zip: FileEntry]
  combine: [items: FileEntry[], title: string]
  copy: [items: Entry[]]
  move: [items: Entry[]]
  restore: [items: Entry[]]
}>()

const { selection, selected, inTrash, open, downloadItems, createZip, joinPieces, rename, remove } = useFiles()

const selectedZip = computed(() => {
  const [entry, ...others] = selection.value
  return entry?.kind === 'file' && !others.length && isArchive(entry) ? entry : null
})
/** Pieces of one file, such as film.mp4.001. */
const areAllPieces = computed(() => {
  const bases = new Set(selection.value.map(({ kind, name }) => (kind === 'file' ? pieceInName(name)?.base : undefined)))
  return bases.size === 1 && !bases.has(undefined)
})
/** What can become one PDF: several PDFs and images, or a single image. */
const pdfSources = computed(() => {
  const items = selection.value.filter((entry) => entry.kind === 'file' && fitsInPdf(entry.name)) as FileEntry[]
  const isUseful = items.length > 1 || (items.length === 1 && !isPdf(items[0]!.name))
  return isUseful && items.length === selection.value.length ? items : null
})

/** `changes` is for what changes this folder. */
type Action = { icon: FunctionalComponent; label: string; short?: string; key?: string; isMain?: boolean; changes?: boolean; run: () => unknown }
const actions = computed<Action[]>(() => {
  const items = selection.value
  const [first] = items
  if (!first) return []
  const zip = selectedZip.value
  const sources = pdfSources.value
  const pdfLabel = sources?.some(({ name }) => isPdf(name)) ? t.value.combinePdfs : t.value.createPdf
  return [
    ...(inTrash.value ? [{ icon: Undo2, label: t.value.restore, isMain: true, changes: true, run: () => emit('restore', items) }] : []),
    ...(areAllPieces.value ? [{ icon: Merge, label: t.value.joinPieces, changes: true, run: () => joinPieces(first) }] : []),
    ...(zip && !areAllPieces.value ? [{ icon: Archive, label: t.value.extract, run: () => emit('extract', zip) }] : []),
    { icon: Download, label: items.length > 1 ? t.value.downloadAsZip : t.value.download, short: t.value.download, run: () => downloadItems(items) },
    { icon: PackagePlus, label: t.value.createZip, changes: true, run: () => createZip(items) },
    ...(items.length === 1 && hasArchiveInside(first) ? [{ icon: FolderOpen, label: t.value.openAsArchive, run: () => open(first, true) }] : []),
    ...(sources ? [{ icon: Files, label: pdfLabel, changes: true, run: () => emit('combine', sources, pdfLabel) }] : []),
    { icon: Copy, label: t.value.copyTo, run: () => emit('copy', items) },
    { icon: FolderInput, label: t.value.moveTo, changes: true, run: () => emit('move', items) },
    ...(items.length === 1 ? [{ icon: Pencil, label: t.value.rename, key: 'F2', changes: true, run: () => rename(first) }] : []),
    { icon: Trash2, label: inTrash.value ? t.value.deleteForGood : t.value.delete, key: t.value.deleteKey, changes: true, run: () => remove(items) },
  ]
})

// --- One row -------------------------------------------------------------

const bar = useTemplateRef('bar')
const row = useTemplateRef('row')
const more = useTemplateRef('more')
/** How many actions are in the row. The others are under "More", so the bar never gets higher. */
const fitting = ref(Infinity)
/** Without room for the first action, the bar shows only the number of files. */
const isTight = ref(false)

function countFitting() {
  if (!row.value) return 0
  row.value.classList.add('measuring')
  const end = row.value.getBoundingClientRect().right
  const gap = parseFloat(getComputedStyle(row.value).columnGap)
  const ends = [...row.value.querySelectorAll('[data-action]')].map((button) => button.getBoundingClientRect().right)
  const roomForMore = more.value!.getBoundingClientRect().width + gap
  row.value.classList.remove('measuring')
  const fits = (limit: number) => ends.filter((right) => right <= limit + 0.5).length
  return fits(end) === ends.length ? ends.length : fits(end - roomForMore)
}

function measure() {
  if (!row.value) return
  bar.value!.classList.remove('tight')
  fitting.value = countFitting()
  isTight.value = !fitting.value
  if (!isTight.value) return
  bar.value!.classList.add('tight')
  fitting.value = countFitting()
}

const resized = new ResizeObserver(measure)
onMounted(() => resized.observe(bar.value!))
onBeforeUnmount(() => resized.disconnect())
watch(actions, measure, { flush: 'post' })

// --- More ----------------------------------------------------------------

const isOpen = ref(false)
const others = computed(() => actions.value.slice(fitting.value))
watch(() => others.value.length, (count) => {
  if (!count) isOpen.value = false
})

async function close() {
  isOpen.value = false
  await nextTick()
  more.value?.focus()
}

function run(action: Action) {
  // The button goes away, and a dialog gives focus back to what had it.
  more.value?.focus()
  isOpen.value = false
  action.run()
}

const isInMenu = (target: EventTarget | null) => !!(target as Element | null)?.closest?.('.more')

function pressed(event: PointerEvent) {
  if (!isInMenu(event.target)) isOpen.value = false
}

function left(event: FocusEvent) {
  if (event.relatedTarget && !isInMenu(event.relatedTarget)) isOpen.value = false
}

onMounted(() => document.addEventListener('pointerdown', pressed))
onBeforeUnmount(() => document.removeEventListener('pointerdown', pressed))
</script>

<template>
  <div ref="bar" class="bar" :class="{ tight: isTight }" role="group" :aria-label="t.selectionActions">
    <template v-if="selection.length">
      <span class="count">
        <span class="full">{{ t.selectedCount(selection.length) }}</span>
        <span class="number" aria-hidden="true"><Check />{{ selection.length }}</span>
      </span>
      <div ref="row" class="row">
        <button
          v-for="(action, index) in actions"
          :key="action.label"
          type="button"
          class="button"
          :class="{ extra: index >= fitting, primary: action.isMain }"
          data-action
          :title="action.key"
          :aria-label="action.label"
          :disabled="blocked && action.changes"
          @click="action.run"
        >
          <component :is="action.icon" aria-hidden="true" />
          <span :class="{ long: action.short }">{{ action.label }}</span>
          <span v-if="action.short" class="short">{{ action.short }}</span>
        </button>
        <div class="more" :class="{ extra: !others.length }" @keydown.esc="close" @focusout="left">
          <button ref="more" type="button" class="button" :aria-expanded="isOpen" aria-controls="more-actions" @click="isOpen = !isOpen">
            {{ t.more }}<ChevronUp aria-hidden="true" />
          </button>
          <ul v-show="isOpen" id="more-actions">
            <li v-for="action in others" :key="action.label">
              <button type="button" class="button" :disabled="blocked && action.changes" @click="run(action)">
                <component :is="action.icon" aria-hidden="true" />{{ action.label }}
              </button>
            </li>
          </ul>
        </div>
      </div>
      <button type="button" class="icon-button" :title="t.clearSelection" :aria-label="t.clearSelection" @click="selected = new Set()">
        <X aria-hidden="true" />
      </button>
    </template>
    <p v-else-if="canTick">{{ t.selectionHelp }}</p>
  </div>
</template>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 3.25rem;
  padding: 0.25rem 1rem;
  border-block-start: 1px solid var(--line);
  background: var(--surface);
}

.count {
  display: flex;
  flex: none;
  align-items: center;
  font-variant-numeric: tabular-nums;
}

.bar:not(.tight) .number {
  display: none;
}

.tight .full {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.number {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}

.number svg {
  width: 1.125rem;
}

.row {
  display: flex;
  flex: 1;
  gap: 0.5rem;
  min-width: 0;
}

.row > * {
  flex: none;
}

.row:not(.measuring) > .extra {
  display: none;
}

.more {
  position: relative;
}

ul {
  position: absolute;
  bottom: calc(100% + 0.625rem);
  inset-inline-end: 0;
  max-height: calc(100dvh - 5rem);
  padding: 0.25rem;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.18);
}

li .button {
  justify-content: flex-start;
  width: 100%;
  border-color: transparent;
}

.short {
  display: none;
}

/* Room for the first action next to "More", in every language. */
@media (max-width: 48rem) {
  .row .long {
    display: none;
  }

  .short {
    display: inline;
  }
}

@media (max-width: 27rem) {
  .bar,
  .row {
    gap: 0.25rem;
  }

  .bar {
    padding-inline: 0.75rem 0.5rem;
  }

  .row > .button,
  .more > .button {
    gap: 0.25rem;
    padding-inline: 0.5rem;
  }

  .row > .button svg {
    display: none;
  }
}

p {
  color: var(--muted);
  font-size: 0.875rem;
  line-height: 1.25;
}
</style>
