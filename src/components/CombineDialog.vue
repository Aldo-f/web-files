<script setup lang="ts">
import { ArrowLeft, ArrowRight, ArrowUpDown, RotateCcw, RotateCw, X } from '@lucide/vue'
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useAnnouncement } from '@/composables/useAnnouncement'
import { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import type { FileEntry } from '@/lib/folders'
import { NameSet, splitName } from '@/lib/names'
import { isPdf, moveItems, quarterTurns, type PageSize, type Turned } from '@/lib/pdf'
import FileName from './FileName'
import FileThumbnail from './FileThumbnail.vue'

const props = defineProps<{ items: FileEntry[]; title: string; locked?: boolean }>()
const emit = defineEmits<{ combine: [items: Turned<FileEntry>[], name: string, pageSize: PageSize]; close: [] }>()

type Order = 'name' | 'date'
const compareNames = (a: FileEntry, b: FileEntry) => a.name.localeCompare(b.name, undefined, { numeric: true })
const COMPARE: Record<Order, typeof compareNames> = {
  name: compareNames,
  date: (a, b) => (a.modified?.getTime() ?? 0) - (b.modified?.getTime() ?? 0) || compareNames(a, b),
}

const { here, newPdfProblem } = useFiles()
const { announcement, announce } = useAnnouncement()
const dialog = useTemplateRef('dialog')
const list = useTemplateRef('list')
const order = shallowRef(props.items.toSorted(COMPARE.name))
/** How the files are sorted, until someone moves one. */
const sorted = ref<Order | null>('name')
/** Added quarter turns clockwise. */
const turns = shallowRef<ReadonlyMap<FileEntry, number>>(new Map())
const selected = shallowRef<FileEntry | null>(null)
/** The card that Tab goes to. */
const current = shallowRef(order.value[0])
const place = computed(() => (selected.value ? order.value.indexOf(selected.value) : -1))
const pdfs = computed(() => order.value.filter(({ name }) => isPdf(name)).length)
const pageSize = ref<PageSize>('a4')
const name = ref('')
const taken = shallowRef(new NameSet())
const problem = ref<string | null>(null)

const turnOf = (item: FileEntry) => turns.value.get(item) ?? 0
const cards = () => [...(list.value?.querySelectorAll('button') ?? [])]

async function focusCard(item: FileEntry | undefined) {
  current.value = item
  await nextTick()
  cards()[order.value.indexOf(item!)]?.focus()
}

function sort(by: Order) {
  order.value = order.value.toSorted(COMPARE[by])
  sorted.value = by
}

function reverse() {
  order.value = order.value.toReversed()
  announce(t.value.orderReversed(order.value[0]!.name))
}

function moveTo(item: FileEntry, position: number) {
  const next = moveItems(order.value, (other) => other === item, position)
  if (next.every((other, index) => other === order.value[index])) return
  order.value = next
  sorted.value = null
  announce(t.value.fileMoved(item.name, next.indexOf(item) + 1, next.length))
}

const moveBy = (item: FileEntry, steps: number) => {
  const from = order.value.indexOf(item)
  moveTo(item, Math.min(Math.max(from + steps + (steps > 0 ? 1 : 0), 0), order.value.length))
}

function rotate(direction: 1 | -1) {
  const item = selected.value!
  turns.value = new Map([...turns.value, [item, quarterTurns(turnOf(item) + direction)]])
  announce(t.value.fileTurned(item.name, direction > 0))
}

function leaveOut() {
  const item = selected.value!
  const from = place.value
  order.value = order.value.filter((other) => other !== item)
  selected.value = null
  announce(t.value.fileLeftOut(item.name, order.value.length))
  focusCard(order.value[Math.min(from, order.value.length - 1)])
}

function select(item: FileEntry) {
  selected.value = selected.value === item ? null : item
  current.value = item
}

function press(event: KeyboardEvent) {
  const buttons = cards()
  const from = buttons.indexOf(event.target as HTMLButtonElement)
  if (from < 0) return
  const top = buttons[0]!.offsetTop
  const columns = buttons.filter(({ offsetTop }) => offsetTop === top).length
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }
  const step = steps[event.key]
  if (!step) return
  event.preventDefault()
  const item = order.value[from]!
  if (event.altKey) {
    moveBy(item, step)
    focusCard(item)
  } else focusCard(order.value[Math.min(Math.max(from + step, 0), buttons.length - 1)])
}

// --- Dragging ------------------------------------------------------------

const dragged = shallowRef<FileEntry | null>(null)
/** Where the dragged file would go. */
const target = ref<number | null>(null)

function startDrag(event: DragEvent, item: FileEntry) {
  dragged.value = item
  event.dataTransfer!.effectAllowed = 'move'
  // Firefox only starts dragging when there is some data.
  event.dataTransfer!.setData('text/plain', '')
}

function dragOver(event: DragEvent, position: number) {
  if (!dragged.value) return
  event.preventDefault()
  const { left, width } = (event.currentTarget as HTMLElement).getBoundingClientRect()
  target.value = event.clientX > left + width / 2 ? position + 1 : position
}

function endDrag(moves: boolean) {
  if (moves && dragged.value && target.value !== null) moveTo(dragged.value, target.value)
  dragged.value = null
  target.value = null
}

function submit() {
  problem.value = newPdfProblem(name.value, taken.value)
  if (problem.value) return
  emit('combine', order.value.map((item) => ({ item, turn: turnOf(item) })), name.value, pageSize.value)
  dialog.value?.close()
}

onMounted(async () => {
  dialog.value?.showModal()
  const names = (await here.value?.names().catch(() => [])) ?? []
  const nameSet = () => here.value?.nameSet(names) ?? new NameSet(names)
  taken.value = nameSet()
  const base = props.items.length === 1 ? splitName(props.items[0]!.name).base : t.value.combinedName
  name.value = nameSet().claim(`${base}.pdf`)
})
</script>

<template>
  <dialog ref="dialog" class="wide" aria-labelledby="combine-title" aria-describedby="combine-help" @close="emit('close')">
    <form @submit.prevent="submit">
      <h2 id="combine-title">{{ title }}</h2>
      <div id="combine-help">
        <p v-if="items.length > 1" class="help">{{ t.combineHelp }}</p>
        <p v-if="pdfs" class="help">{{ pdfs > 1 ? t.combineLossSeveral : t.combineLoss }}</p>
      </div>
      <div v-if="items.length > 1" class="sorting" role="group" :aria-label="t.order">
        <span aria-hidden="true">{{ t.order }}</span>
        <button type="button" class="button" :aria-pressed="sorted === 'name'" @click="sort('name')">{{ t.name }}</button>
        <button type="button" class="button" :aria-pressed="sorted === 'date'" @click="sort('date')">{{ t.changed }}</button>
        <button type="button" class="icon-button" :title="t.reverseOrder" :aria-label="t.reverseOrder" @click="reverse"><ArrowUpDown aria-hidden="true" /></button>
      </div>
      <ol ref="list" @keydown="press">
        <li
          v-for="(item, index) in order"
          :key="item.name"
          :class="{ dragged: dragged === item, before: target === index, after: target === order.length && index === order.length - 1 }"
          :draggable="order.length > 1"
          @dragstart="startDrag($event, item)"
          @dragover="dragOver($event, index)"
          @drop.prevent="endDrag(true)"
          @dragend="endDrag(false)"
        >
          <button
            type="button"
            :tabindex="item === current ? 0 : -1"
            :aria-pressed="item === selected"
            :aria-keyshortcuts="order.length > 1 ? 'Alt+ArrowLeft Alt+ArrowRight' : undefined"
            @click="select(item)"
            @focus="current = item"
          >
            <span class="picture" aria-hidden="true" :style="{ transform: `rotate(${turnOf(item) * 90}deg)` }">
              <FileThumbnail :entry="item" :locked="locked" />
            </span>
            <span class="caption"><span class="number">{{ index + 1 }}</span> <FileName :name="item.name" /></span>
          </button>
        </li>
      </ol>
      <div class="tools">
        <button type="button" class="icon-button" :title="t.moveEarlier" :aria-label="t.moveEarlier" :disabled="place < 1" @click="moveBy(selected!, -1)"><ArrowLeft aria-hidden="true" /></button>
        <button type="button" class="icon-button" :title="t.moveLater" :aria-label="t.moveLater" :disabled="place < 0 || place === order.length - 1" @click="moveBy(selected!, 1)"><ArrowRight aria-hidden="true" /></button>
        <button type="button" class="icon-button" :title="t.rotateLeft" :aria-label="t.rotateLeft" :disabled="!selected || isPdf(selected.name)" @click="rotate(-1)"><RotateCcw aria-hidden="true" /></button>
        <button type="button" class="icon-button" :title="t.rotateRight" :aria-label="t.rotateRight" :disabled="!selected || isPdf(selected.name)" @click="rotate(1)"><RotateCw aria-hidden="true" /></button>
        <button type="button" class="icon-button" :title="t.leaveFileOut" :aria-label="t.leaveFileOut" :disabled="!selected || order.length === 1" @click="leaveOut"><X aria-hidden="true" /></button>
        <p>{{ t.combineTools }}</p>
      </div>
      <p class="visually-hidden" role="status">{{ announcement }}</p>
      <template v-if="pdfs < order.length">
        <label for="page-size">{{ t.pictureSize }}</label>
        <select id="page-size" v-model="pageSize" class="field" aria-describedby="page-size-help">
          <option value="a4">A4</option>
          <option value="image">{{ t.pictureSizeSame }}</option>
        </select>
        <p id="page-size-help" class="help size-help">{{ t.pictureSizeHelp }}</p>
      </template>
      <label for="combine-name">{{ t.name }}</label>
      <input
        id="combine-name"
        v-model="name"
        class="field"
        autocomplete="off"
        spellcheck="false"
        writingsuggestions="false"
        :aria-invalid="!!problem"
        aria-describedby="combine-problem"
        @input="problem = null"
      />
      <p id="combine-problem" class="problem" role="alert">{{ problem }}</p>
      <div class="dialog-actions">
        <button type="button" class="button" @click="dialog?.close()">{{ t.cancel }}</button>
        <button class="button primary">{{ title }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.wide {
  width: min(44rem, 100vw - 2rem);
}

.help {
  margin-top: 0.5rem;
  color: var(--muted);
}

.size-help {
  margin-block: 0.25rem 0.75rem;
}

.sorting,
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem;
}

.sorting {
  margin-top: 0.75rem;
}

.sorting span {
  margin-inline-end: 0.25rem;
}

[aria-pressed='true'] {
  background: var(--selected);
}

ol {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr));
  gap: 0.5rem;
  /* Leaves room for the buttons at the bottom of the dialog. */
  max-height: clamp(14rem, 100dvh - 31rem, 24rem);
  margin-block: 0.5rem;
  padding: 0.5rem;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: auto;
}

li {
  position: relative;
  min-width: 0;
}

li button {
  display: grid;
  gap: 0.25rem;
  width: 100%;
  padding: 0.25rem;
  border: 0;
  border-radius: var(--radius);
  background: none;
}

li button:hover {
  background: var(--hover);
}

li [aria-pressed='true'] {
  background: var(--selected);
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

/* A square, so a turned picture stays inside. */
.picture {
  display: block;
  width: 7rem;
  max-width: 100%;
  margin-inline: auto;
}

.picture :deep(.thumbnail) {
  height: 7rem;
}

.picture :deep(canvas) {
  max-height: 7rem;
}

.caption {
  display: flex;
  gap: 0.375rem;
  min-width: 0;
  font-size: 0.875rem;
}

.number {
  flex: none;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.dragged {
  opacity: 0.5;
}

.before::before,
.after::after {
  position: absolute;
  z-index: 1;
  inset-block: 0;
  width: 3px;
  border-radius: 2px;
  background: var(--accent);
  content: '';
}

.before::before {
  left: calc(-0.25rem - 1.5px);
}

.after::after {
  right: calc(-0.25rem - 1.5px);
}

.tools {
  margin-bottom: 0.75rem;
}

.tools p {
  flex: 1 1 12rem;
  color: var(--muted);
  font-size: 0.875rem;
}

label {
  display: block;
  margin-bottom: 0.25rem;
}

.problem {
  min-height: 1.45em;
  margin-top: 0.25rem;
  color: var(--danger);
}
</style>
