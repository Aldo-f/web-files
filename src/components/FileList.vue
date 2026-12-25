<script setup lang="ts">
import { ArrowDown, ArrowUp, Ellipsis, FolderOpen } from '@lucide/vue'
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { entryActions, type EntryAction, type EntryDialogs } from '@/composables/useEntryActions'
import { useDropPlaces, useEntryDrag, type DropPlace } from '@/composables/useEntryDrag'
import { useFiles } from '@/composables/useFiles'
import { useFolderSizes } from '@/composables/useFolderSizes'
import { useListOrder } from '@/composables/useListOrder'
import { useLongPress } from '@/composables/useLongPress'
import { t } from '@/i18n'
import { successor } from '@/lib/focus'
import { addSizes } from '@/lib/sizes'
import { DiskFolder, type Entry, type FolderEntry } from '@/lib/folders'
import { extensionOf, formatDate, formatSize, typeName } from '@/lib/names'
import { nameRisk, riskOf, type Risk } from '@/lib/risk'
import { hasFilters } from '@/lib/searchFilters'
import { isShortcut } from '@/lib/shortcut'
import { showName } from '@/lib/showName'
import EntryIcon from './EntryIcon.vue'
import EntryMenu from './EntryMenu.vue'
import FileLabel from './FileLabel.vue'
import FileThumbnail from './FileThumbnail.vue'
import RiskIcon from './RiskIcon.vue'
import TypeLabel from './TypeLabel.vue'

const PAGE = 300
const COLUMNS = [
  { key: 'name', label: 'name' },
  { key: 'type', label: 'type' },
  { key: 'modified', label: 'changed' },
  { key: 'size', label: 'size' },
] as const

const props = defineProps<{ search: string; grid: boolean; dialogs: EntryDialogs; blocked?: boolean }>()
const emit = defineEmits<{ searchBelow: [] }>()
const { editedHere, selected, selection, opened, loading, loadingDetails, here, path, current, container, editorChanged, archive, open, goUp, remove, arrived } =
  useFiles()
const { sizesHere } = useFolderSizes()
const locked = computed(() => !!archive.value?.locked)

const limit = ref(PAGE)

const { search: listSearch, filters, column, descending, sortBy, matches } = useListOrder()
watch(() => props.search, (text) => (listSearch.value = text), { immediate: true, flush: 'sync' })
const visible = computed(() => matches.value.slice(0, limit.value))
const allSelected = computed(
  () => matches.value.length > 0 && matches.value.every((entry) => selected.value.has(entry.name)),
)

watch([here, () => props.search, filters], () => (limit.value = PAGE), { deep: 1 })
watch(visible, () => (range = null))
watch([here, () => props.search, column, descending], () => (anchor = null))

/** The item that was ticked or cleared last. Shift and a click handles everything from here. */
let anchor: string | null = null

function toggle(name: string) {
  range = null
  anchor = name
  if (!selected.value.delete(name)) selected.value.add(name)
}

function toggleTo(name: string) {
  const names = visible.value.map((entry) => entry.name)
  const [first, last] = [names.indexOf(anchor ?? name), names.indexOf(name)].sort((a, b) => a - b)
  const select = !selected.value.has(name)
  toggle(name)
  // The item that was ticked last can be gone.
  if (first! < 0) return
  for (const between of names.slice(first, last! + 1)) {
    if (select) selected.value.add(between)
    else selected.value.delete(between)
  }
}

function selectAll(select: boolean) {
  range = null
  anchor = null
  selected.value = new Set(select ? matches.value.map((entry) => entry.name) : [])
}

/** The list can move or change after one click, so the second of a double-click may hit another item. */
function clicked(event: MouseEvent, entry: Entry) {
  if (event.detail < 2 && !isPick(event)) open(entry)
}

/** A key also gives a click, without a count. Enter always opens. */
const isPick = ({ detail, shiftKey, ctrlKey, metaKey }: MouseEvent) => detail > 0 && (shiftKey || ctrlKey || metaKey)

function pick(event: MouseEvent, entry: Entry) {
  if (!isPick(event)) {
    if ((event.target as HTMLElement).matches('input')) toggle(entry.name)
    return
  }
  // The label around a checkbox would give the checkbox a second click.
  if ((event.target as HTMLElement).matches('label')) event.preventDefault()
  if (event.shiftKey) toggleTo(entry.name)
  else toggle(entry.name)
  // A click with Shift gives no focus, and the keys should go on from here.
  focusEntry(entry.name)
}

/** Shift would select the text between two clicks. */
function keepTextUnselected(event: MouseEvent) {
  if (event.shiftKey) event.preventDefault()
}

const summary = computed(() => {
  const folders = matches.value.filter(({ kind }) => kind === 'directory')
  const files = matches.value.filter((entry) => entry.kind === 'file')
  const { size, isComplete } = addSizes(files, sizesHere.value)
  const shown = files.length && !loadingDetails.value ? (isComplete ? formatSize(size) : t.value.atLeast(formatSize(size))) : ''
  return [files.length && t.value.filesWithSize(files.length, shown), folders.length && t.value.folderCount(folders.length)].filter(Boolean).join(', ')
})

const details = (entry: Entry) => {
  if (entry.kind === 'directory') {
    const known = sizesHere.value.get(entry.name)
    if (!known) return t.value.folder
    return known.isComplete ? formatSize(known.size) : t.value.sizeSoFar(formatSize(known.size))
  }
  if (entry.size !== null) return formatSize(entry.size)
  if (entry.load) return '…'
  return extensionOf(entry.name).toUpperCase() || t.value.file
}

// The arrow keys go from name to name, so each name points to what else its row says.
const riskId = (index: number) => `entry-risk-${index}`
const detailsId = (index: number) => `entry-details-${index}`
const descriptionOf = ({ name }: Entry, index: number) =>
  [
    selected.value.has(name) && 'entry-selected',
    risks.value.has(name) && riskId(index),
    !props.grid && detailsId(index),
  ].filter(Boolean).join(' ') || undefined

// --- Suspicious files ----------------------------------------------------

const risks = shallowRef(new Map<string, Risk>())

watch(
  [visible, () => archive.value?.locked] as const,
  async ([shown], _, onCleanup) => {
    let stopped = false
    onCleanup(() => (stopped = true))
    const found = new Map<string, Risk>()
    const add = (name: string, risk: Risk | null) => {
      if (!risk || stopped) return
      found.set(name, risk)
      risks.value = new Map(found)
    }
    risks.value = found
    for (const entry of shown) if (entry.kind === 'file') add(entry.name, nameRisk(entry.name))
    if (archive.value?.locked) return
    for (const entry of shown) {
      if (stopped) return
      if (entry.kind === 'file' && !found.has(entry.name)) add(entry.name, await riskOf(entry))
    }
  },
  { immediate: true },
)

// --- Keyboard ------------------------------------------------------------

const list = useTemplateRef('list')
const nameButtons = () => [...(list.value?.querySelectorAll<HTMLButtonElement>('[data-entry]') ?? [])]

function rowOf(element: HTMLElement, buttons: HTMLButtonElement[]) {
  const row = element.closest('[data-row]')
  return buttons.findIndex((button) => row?.contains(button))
}

/** Arrow keys move over what is on screen, so the number of columns follows the layout. */
function step(key: string, from: number, buttons: HTMLButtonElement[]): number {
  if (key === 'Home') return 0
  if (key === 'End') return buttons.length - 1
  if (key === 'ArrowLeft') return from - 1
  if (key === 'ArrowRight') return from + 1
  const top = buttons[0]?.offsetParent && props.grid ? buttons[0].getBoundingClientRect().top : null
  const columns =
    top === null
      ? 1
      : Math.max(1, buttons.filter((button) => button.getBoundingClientRect().top === top).length)
  return key === 'ArrowDown' ? from + columns : from - columns
}

/** What Shift selects: from `anchor` to `end`, next to what was selected before. */
let range: { anchor: string; end: string; before: Set<string> } | null = null

function selectTo(from: Entry, to: Entry) {
  if (range?.end !== from.name) range = { anchor: from.name, end: from.name, before: new Set(selected.value) }
  range.end = to.name
  const names = visible.value.map(({ name }) => name)
  const [first, last] = [names.indexOf(range.anchor), names.indexOf(to.name)].sort((a, b) => a - b)
  selected.value = new Set([...range.before, ...names.slice(first, last! + 1)])
}

/**
 * The file that was clicked last. Safari on a Mac then gives focus to the list and not to the
 * button. Null after a click beside the files, so Delete does nothing.
 */
let lastClicked: string | null = null

function rememberClick(event: MouseEvent) {
  const control = (event.target as HTMLElement).closest<HTMLElement>('[data-entry], [data-row] input')
  lastClicked = (control && visible.value[rowOf(control, nameButtons())]?.name) ?? null
}

const MOVES = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End'])
const GRID_MOVES = new Set(['ArrowLeft', 'ArrowRight'])

/** A checkbox already does this itself. */
const isSpaceOnItem = ({ key, target }: KeyboardEvent) =>
  key === ' ' && (target === list.value || (target as HTMLElement).matches('[data-entry]'))

/** Firefox presses a button when Space comes up. */
function keyup(event: KeyboardEvent) {
  if (isSpaceOnItem(event)) event.preventDefault()
}

function keydown(event: KeyboardEvent) {
  const { key } = event
  const buttons = nameButtons()
  const isOnList = event.target === list.value
  const index = isOnList ? visible.value.findIndex(({ name }) => name === lastClicked) : rowOf(event.target as HTMLElement, buttons)
  const focused = visible.value[index]
  // What is focused can be seen, and an old selection may be out of view.
  const targets = focused && !selected.value.has(focused.name) ? [focused] : selection.value

  if (MOVES.has(key) || (props.grid && GRID_MOVES.has(key))) {
    const next = index < 0 ? 0 : step(key, index, buttons)
    const entry = visible.value[next]
    if (!entry) return
    if (event.shiftKey) selectTo(focused ?? entry, entry)
    else range = null
    buttons[next]?.focus()
  } else if (isSpaceOnItem(event) && focused) {
    toggle(focused.name)
  } else if (key === 'Delete' && targets.length) {
    remove(targets, event.shiftKey)
  } else if (key === 'F2' && targets.length) {
    props.dialogs.rename(targets)
  } else if (isShortcut(event, 'a')) {
    selectAll(true)
  } else if (key === 'Escape' && selection.value.length) {
    selectAll(false)
  } else if (key === 'Backspace' && path.value.length > 1) {
    goUp(path.value.length - 2)
  } else {
    return
  }
  event.preventDefault()
}

// --- Dragging to a folder -----------------------------------------------

const { canDrag, notePointer, start: startDrag, end: endDrag } = useEntryDrag()
const { over, dropOn } = useDropPlaces()

const dropKey = (entry: Entry) => `entry ${entry.name}`

function placeOf(entry: FolderEntry): DropPlace {
  return {
    key: dropKey(entry),
    location: current.value,
    level: container.value!,
    folder: null,
    entry,
    find: () => entry.open(),
    // Leaving a file with changes asks something, which can't be answered while dragging.
    enter: () => !editorChanged.value && open(entry),
  }
}

const dropEvents = (entry: Entry) => (entry.kind === 'directory' ? dropOn(() => placeOf(entry)) : {})

// --- Menu ----------------------------------------------------------------

const menu = shallowRef<{ name: string; x: number; y: number } | null>(null)
/** The whole selection, when the menu belongs to one of it. */
const menuItems = computed(() => {
  const entry = visible.value.find(({ name }) => name === menu.value?.name)
  if (!entry) return []
  return selected.value.has(entry.name) ? selection.value : [entry]
})
const menuActions = computed<EntryAction[]>(() => {
  const items = menuItems.value
  const [first] = items
  const openIt: EntryAction[] =
    first && items.length === 1
      ? [{ id: 'open', icon: FolderOpen, label: t.value.openItem, key: t.value.enterKey, run: () => open(first) }]
      : []
  return [...openIt, ...entryActions(items, props.dialogs)]
})
watch([path, () => menuItems.value.length], ([, count]) => {
  if (!count) menu.value = null
})

/** Returns whether there is a file or folder at that place. */
function showMenu(target: HTMLElement, x: number, y: number): boolean {
  const entry = visible.value[rowOf(target, nameButtons())]
  if (!entry) return false
  menu.value = null
  // A menu that is still open is for another file and has to go first.
  nextTick(() => (menu.value = { name: entry.name, x, y }))
  return true
}

function showMenuBelow(element: HTMLElement) {
  const { left, bottom } = element.getBoundingClientRect()
  return showMenu(element, left, bottom)
}

function clickedDots(event: MouseEvent) {
  // With Shift or Ctrl the row selects, as with a click anywhere else on it.
  if (isPick(event)) return
  event.stopPropagation()
  showMenuBelow(event.currentTarget as HTMLElement)
}

const press = useLongPress(showMenu)

/** Also comes from Shift + F10 and the Menu key, and in some browsers from a long press. */
function contextMenu(event: MouseEvent) {
  const target = event.target as HTMLElement
  const isMouse = event.button === 2 || event.ctrlKey
  // Leaves the menu of the browser within reach.
  if (event.button === 2 && event.shiftKey) return
  const isShown = press.isPressing() || (isMouse ? showMenu(target, event.clientX, event.clientY) : showMenuBelow(target))
  if (isShown) event.preventDefault()
}

function closeMenu(isBack: boolean) {
  const name = menu.value?.name
  menu.value = null
  if (isBack && name !== undefined) focusEntry(name)
}

/** Closes the menu first, so a dialog gives the focus back to the file. */
function runFromMenu(action: EntryAction) {
  closeMenu(true)
  action.run()
}

// --- Focus after an action -----------------------------------------------

/** The file or folder that had focus last. */
const place = ref<string | null>(null)
let namesBefore: string[] = []

const namesOf = (shown: Entry[]) => shown.map(({ name }) => name)
watch(visible, (_, before) => (namesBefore = namesOf(before)))
watch(opened, (file, before) => {
  if (!file && before) place.value = before.name
}, { flush: 'sync' })
/** The folder or zip that was just left to go up. */
let cameFrom: string | null = null
watch(path, (levels, before) => {
  const parent = levels.length - 1
  // Only on the way up the rest of the path stays the same.
  const isGoingUp = parent >= 0 && before.length > levels.length && before[parent] === levels[parent]
  cameFrom = isGoingUp ? before[parent + 1]!.folder.name : null
  place.value = null
  lastClicked = null
})
// The button that was used can disappear, and then the focus goes to the new item.
watch(arrived, ([first]) => (place.value = first ?? place.value), { flush: 'sync' })
// Doesn't take the focus, because someone can already be doing something else.
watch(arrived, async (names) => {
  const index = matches.value.findIndex(({ name }) => names.includes(name))
  if (index < 0) return
  limit.value = Math.max(limit.value, Math.ceil((index + 1) / PAGE) * PAGE)
  await nextTick()
  nameButtons()[index]?.closest('[data-row]')?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
watch([path, loading], async () => {
  if (loading.value || cameFrom === null) return
  const index = matches.value.findIndex(({ name }) => name === cameFrom)
  // A long list shows only its first part.
  limit.value = Math.max(limit.value, Math.ceil((index + 1) / PAGE) * PAGE)
  await nextTick()
  if (cameFrom === null) return
  place.value = cameFrom
  cameFrom = null
  focusRow()
}, { flush: 'post' })

/** Only this item can be reached with Tab. The arrow keys go to the others. */
const tabStop = computed(() => {
  const names = namesOf(visible.value)
  return place.value !== null && names.includes(place.value) ? place.value : names[0]
})

function remember(event: FocusEvent) {
  const focused = visible.value[rowOf(event.target as HTMLElement, nameButtons())]
  if (focused) place.value = focused.name
}

/** Goes to the item that had focus last, or to what took its place. */
function focusRow() {
  const names = namesOf(visible.value)
  const last = place.value
  const name = last === null || names.includes(last) ? last : successor(namesBefore, names, last)
  const row = nameButtons()[Math.max(0, names.indexOf(name ?? ''))]
  // An empty folder has no items, but the keys for going back should work.
  const target = row ?? list.value
  target?.focus({ preventScroll: last === null })
}

/** Returns whether that worked, because the list can be hidden or show other items. */
function focusEntry(name: string): boolean {
  const row = nameButtons()[namesOf(visible.value).indexOf(name)]
  row?.focus()
  return !!row && row === document.activeElement
}

/** Files as they are on screen, for numbers that follow each other. */
const inOrder = (items: Entry[]) => matches.value.filter((entry) => items.includes(entry))

defineExpose({ inOrder, focusRow, focusEntry, matches })
</script>

<template>
  <div ref="list" class="list" tabindex="-1" :aria-busy="loading" @pointerdown="notePointer" @click="rememberClick" @mousedown="keepTextUnselected" @focusin="remember" @keydown="keydown" @keyup="keyup" @contextmenu="contextMenu" @touchstart.passive="press.start" @touchmove.passive="press.move" @touchcancel="press.stop" @touchend="press.end">
    <span id="entry-selected" hidden>{{ t.selected }}</span>
    <template v-if="matches.length && grid">
      <div class="sort">
        <label>
          <input type="checkbox" :checked="allSelected" @change="selectAll(!allSelected)" />
          {{ t.selectAll }}
        </label>
        <span role="group" :aria-label="t.sortBy">
          <button
            v-for="{ key, label } in COLUMNS"
            :key="key"
            type="button"
            :aria-pressed="column === key"
            @click="sortBy(key)"
          >
            {{ t[label] }}
            <component :is="descending ? ArrowDown : ArrowUp" v-if="column === key" aria-hidden="true" />
          </button>
        </span>
      </div>
      <ul class="grid" aria-labelledby="folder-title">
        <li
          v-for="(entry, index) in visible"
          :key="entry.name"
          data-row
          :class="{ selected: selected.has(entry.name), 'opened marked': opened?.name === entry.name, 'drop-target': over === dropKey(entry) }"
          :draggable="canDrag"
          v-on="dropEvents(entry)"
          @dragstart="startDrag($event, entry)"
          @dragend="endDrag"
          @click="pick($event, entry)"
        >
          <button type="button" data-entry :tabindex="entry.name === tabStop ? 0 : -1" translate="no" :title="showName(entry.name)" :aria-describedby="descriptionOf(entry, index)" @click="clicked($event, entry)">
            <!-- A changed or unlocked file gets a new thumbnail. -->
            <FileThumbnail
              :key="entry.kind === 'file' ? `${entry.modified}${entry.size}${locked}` : ''"
              :entry="entry"
              :locked="locked"
            />
            <RiskIcon v-if="risks.get(entry.name)" class="sign" translate="yes" aria-hidden="true" :risk="risks.get(entry.name)!" />
            <span class="label"><FileLabel :name="entry.name" :grid="grid" /></span>
            <span v-if="editedHere.has(entry.name)" class="edited" translate="yes" :title="t.notDownloadedHelp">{{ t.notDownloaded }}</span>
            <small>{{ details(entry) }}</small>
          </button>
          <label class="tick">
            <input
              type="checkbox"
              tabindex="-1"
              translate="no"
              :aria-label="t.select(entry.name)"
              :checked="selected.has(entry.name)"
            />
          </label>
          <button
            type="button"
            class="icon-button dots"
            tabindex="-1"
            translate="no"
            aria-haspopup="menu"
            :aria-expanded="menu?.name === entry.name"
            :title="t.actionsFor(entry.name)"
            :aria-label="t.actionsFor(entry.name)"
            @click="clickedDots"
          >
            <Ellipsis aria-hidden="true" />
          </button>
          <span v-if="risks.get(entry.name)" :id="riskId(index)" class="visually-hidden"><RiskIcon :risk="risks.get(entry.name)!" /></span>
        </li>
      </ul>
    </template>

    <table v-else-if="matches.length" aria-labelledby="folder-title">
      <thead>
        <tr>
          <th class="check">
            <input
              type="checkbox"
              :aria-label="t.selectAll"
              :checked="allSelected"
              @change="selectAll(!allSelected)"
            />
          </th>
          <th
            v-for="{ key, label } in COLUMNS"
            :key="key"
            :class="key === 'type' ? 'kind' : key"
            :aria-sort="column === key ? (descending ? 'descending' : 'ascending') : undefined"
          >
            <button type="button" @click="sortBy(key)">
              {{ t[label] }}
              <component :is="descending ? ArrowDown : ArrowUp" v-if="column === key" aria-hidden="true" />
            </button>
          </th>
          <th class="actions"><span class="visually-hidden">{{ t.more }}</span></th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(entry, index) in visible"
          :key="entry.name"
          data-row
          :class="{ selected: selected.has(entry.name), opened: opened?.name === entry.name, 'drop-target': over === dropKey(entry) }"
          :draggable="canDrag"
          v-on="dropEvents(entry)"
          @dragstart="startDrag($event, entry)"
          @dragend="endDrag"
          @click="pick($event, entry)"
        >
          <td class="check" :class="{ 'marked row': opened?.name === entry.name }">
            <input
              type="checkbox"
              tabindex="-1"
              translate="no"
              :aria-label="t.select(entry.name)"
              :checked="selected.has(entry.name)"
            />
          </td>
          <td class="name">
            <div>
              <button
                type="button"
                data-entry
                :tabindex="entry.name === tabStop ? 0 : -1"
                translate="no"
                :title="showName(entry.name)"
                :aria-describedby="descriptionOf(entry, index)"
                @click="clicked($event, entry)"
              >
                <EntryIcon :entry="entry" />
                <TypeLabel class="type" :entry="entry" />
                <span class="label" :class="{ tight: editedHere.has(entry.name) }"><FileLabel :name="entry.name" :grid="grid" /></span>
                <RiskIcon v-if="risks.get(entry.name)" class="sign" translate="yes" aria-hidden="true" word :risk="risks.get(entry.name)!" />
                <span v-if="editedHere.has(entry.name)" class="edited" translate="yes" :title="t.notDownloadedHelp">{{ t.notDownloaded }}</span>
              </button>
              <span v-if="risks.get(entry.name)" :id="riskId(index)" class="visually-hidden"><RiskIcon :risk="risks.get(entry.name)!" /></span>
            </div>
          </td>
          <td class="kind" translate="no">{{ entry.kind === 'file' ? typeName(entry.name) : t.folder }}</td>
          <td class="modified">
            {{ entry.kind === 'file' && entry.modified ? formatDate(entry.modified) : '' }}
          </td>
          <td :id="detailsId(index)" class="size"><span :class="{ repeated: entry.kind === 'directory' && !sizesHere.has(entry.name) }">{{ details(entry) }}</span></td>
          <td class="actions">
            <button
              type="button"
              class="icon-button dots"
              tabindex="-1"
              translate="no"
              aria-haspopup="menu"
              :aria-expanded="menu?.name === entry.name"
              :title="t.actionsFor(entry.name)"
              :aria-label="t.actionsFor(entry.name)"
              @click="clickedDots"
            >
              <Ellipsis aria-hidden="true" />
            </button>
          </td>
        </tr>
      </tbody>
    </table>

    <p v-else-if="loading" class="state">{{ t.loadingFiles }}</p>
    <div v-else-if="search.trim()" class="state">
      <p>{{ hasFilters(filters) ? t.noFilteredMatches(search) : t.noMatches(search) }}</p>
      <button type="button" class="button" @click="emit('searchBelow')">{{ t.searchBelowToo }}</button>
    </div>
    <div v-else class="state">
      <p>
        {{ t.emptyFolder }}
        <span class="drop">{{ t.dropHere }}</span>
        <span class="touch">{{ t.useAddFiles }}</span>
      </p>
      <p v-if="here instanceof DiskFolder">{{ t.hiddenHere }}</p>
    </div>

    <button v-if="matches.length > limit" type="button" class="button more" @click="limit += PAGE">
      {{ t.showMore(matches.length - limit) }}
    </button>

    <p v-if="matches.length" class="summary">{{ summary }}</p>

    <EntryMenu
      v-if="menu && menuItems.length"
      v-bind="menu"
      :count="menuItems.length"
      :actions="menuActions"
      :blocked="blocked"
      @close="closeMenu"
      @run="runFromMenu"
    />
  </div>
</template>

<style scoped>
.list {
  flex: 1 0 12rem;
  outline: none;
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

td.name div {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

td.name button {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 0.625rem;
  min-width: 0;
  min-height: 2.5rem;
  padding: 0.25rem;
  border: 0;
  background: none;
  text-align: start;
}

td.name button:focus-visible {
  outline-offset: -2px;
}

td.name .label {
  flex-shrink: 1000;
  min-width: 0;
}

/* One narrow column between the icon and the name. */
td.name .type {
  margin-inline: -0.375rem;
}

/* Next to the name, closer than the other parts. */
td.name .sign {
  margin-inline-start: -0.25rem;
}

td.name .edited {
  flex-shrink: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.edited {
  align-self: center;
  flex: none;
  padding: 0 0.375rem;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  font-size: 0.8125rem;
}

.kind {
  width: 6rem;
}

td.kind {
  padding-inline-start: 0.25rem;
  overflow: hidden;
  color: var(--muted);
  font-size: 0.875rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.modified {
  width: 12rem;
}

.size {
  width: 5.5rem;
  padding-inline-end: 0.5rem;
  text-align: end;
}

/* These go on to a second line for someone who sets wider text. */
td.modified,
td.size {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  /* Two lines fit in a row, so it stays as high when the date is hidden. */
  line-height: 1.2;
  overflow-wrap: anywhere;
}

td.modified {
  padding-inline-start: 0.25rem;
}

.actions {
  width: 2.75rem;
  text-align: center;
}

.dots {
  opacity: 0;
}

[data-row]:hover .dots,
[data-row]:focus-within .dots,
.dots[aria-expanded='true'] {
  opacity: 1;
}

/* Nothing shows that a finger could be held there. */
@media (any-pointer: coarse) {
  .dots {
    opacity: 1;
  }
}

/* A long press opens the menu, and would otherwise also select text. */
@media (pointer: coarse) {
  [data-row] {
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
}

.sort {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0 1rem;
  padding-inline: 1rem;
  color: var(--muted);
}

.sort label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.sort button {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 2.25rem;
  padding: 0 0.5rem;
  border: 0;
  background: none;
}

.sort button:hover,
.sort button[aria-pressed='true'] {
  color: var(--text);
}

.sort svg {
  width: 0.875rem;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
  gap: 0.5rem;
  padding: 0.25rem 1rem 1rem;
}

.grid li {
  position: relative;
  border-radius: var(--radius);
  background: var(--surface);
}

.grid li:hover {
  background: var(--hover);
}

.grid li.selected,
.grid li.opened {
  background: var(--selected);
}

.grid [data-entry] {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  padding: 0.5rem;
  border: 0;
  border-radius: var(--radius);
  background: inherit;
}

.grid .label {
  width: 100%;
  /* Two lines. */
  max-height: 2.9em;
  margin-top: 0.5rem;
  overflow: hidden;
  background: inherit;
  overflow-wrap: anywhere;
}

.grid small {
  width: 100%;
  font-size: 0.8125rem;
  color: var(--muted);
}

.grid .dots {
  position: absolute;
  right: 0.25rem;
  bottom: 0.25rem;
}

/* Larger than the box, because a tap just beside it would open the file. */
.tick {
  position: absolute;
  top: 0;
  left: 0;
  padding: 0.5rem 0.75rem 0.75rem 0.5rem;
}

.tick input {
  display: block;
  width: 1.625rem;
  height: 1.625rem;
  margin: 0;
}

.grid .sign {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  padding: 0.125rem;
  border-radius: 4px;
  background: var(--surface);
}

@media (max-width: 48rem) {
  .list {
    overflow: visible;
  }
}

.state {
  padding: 3rem 1rem;
  color: var(--muted);
  text-align: center;
}

.state .button {
  color: var(--text);
  margin-block-start: 1rem;
  white-space: normal;
}

.touch {
  display: none;
}

/* Nothing can be dropped with only a finger. */
@media (any-pointer: coarse) and (not (any-pointer: fine)) {
  .drop {
    display: none;
  }

  .touch {
    display: inline;
  }
}

.summary {
  padding: 0.75rem 1rem;
  color: var(--muted);
  font-size: 0.875rem;
  text-align: center;
}

.more {
  display: flex;
  margin: 1rem auto;
}

/* The type has its own column. The size of a folder is then empty until it is counted. */
@container (min-width: 46.001rem) {
  td.name .type {
    display: none;
  }

  .repeated {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
}

/* The type then shows next to the icon. */
@container (max-width: 46rem) {
  .kind {
    display: none;
  }
}

/* Otherwise a long name gets less than 10rem. The icons differ too. */
@container (max-width: 54rem) {
  td.name .tight + .sign :deep(.word) {
    display: none;
  }
}

@container (max-width: 51rem) {
  td.name .sign :deep(.word) {
    display: none;
  }
}

/* Next to the button for the actions there is no room for both the date and a long name. */
@container (max-width: 40rem) {
  .modified {
    display: none;
  }
}

@container (max-width: 34rem) {
  /* Room for the ending of a long name. The mark explains itself in a tooltip. */
  td.name .tight {
    min-width: 6.5rem;
  }
}

/* Small phones, where the name needs the room more. */
@container (max-width: 26rem) {
  .check,
  .actions {
    width: 2.25rem;
  }

  .size {
    width: 4.5rem;
    padding-inline-end: 0.25rem;
  }
}

/* On the smallest phones a long name needs the room more, and its ending always shows. */
@container (max-width: 24rem) {
  td.name .type {
    display: none;
  }
}
</style>
