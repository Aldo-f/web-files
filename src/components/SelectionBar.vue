<script setup lang="ts">
import { Check, ChevronUp, X } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { entryActions, type EntryAction, type EntryDialogs } from '@/composables/useEntryActions'
import { useFiles } from '@/composables/useFiles'
import { useFolderSizes } from '@/composables/useFolderSizes'
import { t } from '@/i18n'
import { formatSize } from '@/lib/names'
import { addSizes } from '@/lib/sizes'

const props = defineProps<{
  dialogs: EntryDialogs
  /** Whether there are files on screen to tick. */
  canTick: boolean
  /** Whether the browser refuses changes in this folder. */
  blocked?: boolean
}>()

const { selection, selected } = useFiles()
const { sizesHere, counting, count: countFolders } = useFolderSizes()

const added = computed(() => addSizes(selection.value, sizesHere.value))
/** Never a size that leaves something out without saying so. */
const sizeText = computed(() => {
  const { size, isComplete, uncounted } = added.value
  if (uncounted === selection.value.length) return ''
  const text = isComplete ? formatSize(size) : t.value.atLeast(formatSize(size))
  return uncounted ? t.value.withoutFolders(text) : text
})

const canCount = computed(() => added.value.uncounted > 0 && !counting.value)

const actions = computed(() => entryActions(selection.value, props.dialogs))

// --- One row -------------------------------------------------------------

const bar = useTemplateRef('bar')
const row = useTemplateRef('row')
const more = useTemplateRef('more')
/** The actions in the row. The others are under "More", so the bar never gets higher. */
const shown = ref<EntryAction['id'][] | null>(null)
/** Without room for the first action, the bar shows only the number of files. */
const isTight = ref(false)

const isShown = ({ id }: EntryAction) => !shown.value || shown.value.includes(id)

function measureRow(element: HTMLElement) {
  element.classList.add('measuring')
  const widthOf = (item: Element) => item.getBoundingClientRect().width
  const gap = parseFloat(getComputedStyle(element).columnGap)
  const sizes = [...element.querySelectorAll('[data-action]')].map((button) => widthOf(button) + gap)
  const size = { room: widthOf(element) + gap + 0.5, more: widthOf(more.value!) + gap, sizes }
  element.classList.remove('measuring')
  return size
}

/** The first action goes before Delete, and Delete before the others. */
function findShown(element: HTMLElement) {
  const { room, more: moreSize, sizes } = measureRow(element)
  const all = actions.value.map(({ id }, index) => ({ id, size: sizes[index]! }))
  if (all.reduce((total, { size }) => total + size, 0) <= room) return all.map(({ id }) => id)
  const isDelete = ({ id }: { id: string }) => id === 'delete'
  const [first, ...rest] = all
  const found: EntryAction['id'][] = []
  let left = room - moreSize
  for (const action of [first!, ...rest.filter(isDelete), ...rest.filter((item) => !isDelete(item))]) {
    if (action.size > left && isDelete(action)) continue
    if (action.size > left) break
    left -= action.size
    found.push(action.id)
  }
  return found
}

function measure() {
  if (!row.value) return
  bar.value!.classList.remove('tight')
  shown.value = findShown(row.value)
  isTight.value = !shown.value.length
  if (!isTight.value) return
  bar.value!.classList.add('tight')
  shown.value = findShown(row.value)
}

const resized = new ResizeObserver(measure)
onMounted(() => resized.observe(bar.value!))
onBeforeUnmount(() => resized.disconnect())
watch([actions, sizeText, canCount], measure, { flush: 'post' })

// --- More ----------------------------------------------------------------

const isOpen = ref(false)
const others = computed(() => actions.value.filter((action) => !isShown(action)))
watch(() => others.value.length, (count) => {
  if (!count) isOpen.value = false
})

async function close() {
  isOpen.value = false
  await nextTick()
  more.value?.focus()
}

function run(action: EntryAction) {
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
        <span class="full">{{ t.selectedCount(selection.length) }}<span v-if="canCount || sizeText" class="visually-hidden">, </span>
          <!-- As one line, so counting the folders never takes room from the actions. -->
          <button v-if="canCount" type="button" class="total" :title="t.calculateHelp" @click="countFolders">
            {{ sizeText || t.calculateFolders }}<span v-if="sizeText" class="visually-hidden">, {{ t.calculateFolders }}</span>
          </button>
          <span v-else-if="sizeText" class="total">{{ sizeText }}</span>
        </span>
        <span class="number" aria-hidden="true"><Check />{{ selection.length }}</span>
      </span>
      <div ref="row" class="row">
        <button
          v-for="action in actions"
          :key="action.label"
          type="button"
          class="button"
          :class="{ extra: !isShown(action), primary: action.isMain }"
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

/* Under the count, so the actions keep their room. */
.total {
  display: block;
  color: var(--muted);
  font-size: 0.8125rem;
  line-height: 1.2;
}

button.total {
  position: relative;
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-family: inherit;
  text-align: start;
  text-decoration: underline;
  cursor: pointer;
}

/* Easier to press than one line of small text. */
button.total::after {
  position: absolute;
  inset: -0.25rem -0.5rem -0.375rem;
  content: '';
}

.tight button.total {
  display: none;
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
  .total {
    display: none;
  }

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
