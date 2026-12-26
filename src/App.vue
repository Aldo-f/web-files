<script setup lang="ts">
import {
  Archive, ChevronRight, ChartBarDecreasing, CopyCheck, Download, FilePen, FilePlus, Files, FolderPlus, HardDrive, LayoutGrid, List, RefreshCw, Save, Trash2,
  TriangleAlert, Undo2, X,
} from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, shallowRef, useTemplateRef, watch } from 'vue'
import ArchiveRisks from '@/components/ArchiveRisks.vue'
import BulkRenameDialog from '@/components/BulkRenameDialog.vue'
import ConvertDialog from '@/components/ConvertDialog.vue'
import CombineDialog from '@/components/CombineDialog.vue'
import CompareDialog from '@/components/CompareDialog.vue'
import DuplicatesDialog from '@/components/DuplicatesDialog.vue'
import DestinationDialog from '@/components/DestinationDialog.vue'
import FileList from '@/components/FileList.vue'
import FileName from '@/components/FileName'
import FilePane from '@/components/FilePane.vue'
import FilePicker from '@/components/FilePicker.vue'
import FolderSizes from '@/components/FolderSizes.vue'
import JobMessage from '@/components/JobMessage.vue'
import LargestFiles from '@/components/LargestFiles.vue'
import ListProblem from '@/components/ListProblem.vue'
import LocationList from '@/components/LocationList.vue'
import QuestionDialog from '@/components/QuestionDialog.vue'
import SearchFilters from '@/components/SearchFilters.vue'
import SearchResults from '@/components/SearchResults.vue'
import SelectionBar from '@/components/SelectionBar.vue'
import StartScreen from '@/components/StartScreen.vue'
import SystemFiles from '@/components/SystemFiles.vue'
import { useBackButton } from '@/composables/useBackButton'
import { useBackup } from '@/composables/useBackup'
import type { EntryDialogs } from '@/composables/useEntryActions'
import { useDialogs } from '@/composables/useDialogs'
import { useDropPlaces, type DropPlace } from '@/composables/useEntryDrag'
import { useFiles, type Level } from '@/composables/useFiles'
import { useLargeView } from '@/composables/useLargeView'
import { useFolderSizes } from '@/composables/useFolderSizes'
import { useFocus } from '@/composables/useFocus'
import { useListAnnouncements } from '@/composables/useListAnnouncements'
import { useListOrder } from '@/composables/useListOrder'
import { t } from '@/i18n'
import { takeDropped, takePasted } from '@/lib/drop'
import { isFocusLost } from '@/lib/focus'
import { fileEntry, type Entry, type FileEntry, type Folder } from '@/lib/folders'
import { isShortcut } from '@/lib/shortcut'
import { coverWhileAway } from '@/lib/away'
import { explainError } from '@/lib/operations'
import { onMissingPart } from '@/lib/parts'
import { noFilters } from '@/lib/searchFilters'
import { TRASH } from '@/lib/trash'

const files = useFiles()
const folderSizes = useFolderSizes()
const { isLarge } = useLargeView()
const { ask } = useDialogs()
useBackButton()
const { current, path, here, archive, archiveChanged, selection, selected, listProblem, opened, loading, loadingDetails, job, notice, unsaved, inTrash, atTrashTop, incomplete, unnamed, downloadsToCheck, downloadNotes } = files

const search = ref('')
const below = ref(false)
const inside = ref(false)
const { filters } = useListOrder()
const belowBox = useTemplateRef('belowBox')

/** The button that asks for this disappears, so the ticked box gets the focus. */
async function searchBelow() {
  below.value = true
  await nextTick()
  belowBox.value?.focus()
}

/** Counts clicks on Refresh, because the search below it has to start again. */
const refreshes = ref(0)

function refresh() {
  refreshes.value++
  files.retry()
}

async function removeLocation() {
  await files.removeLocation(current.value!)
  if (isFocusLost()) folder.value?.focus()
}

/** A screen reader reads them all, and the count says the rest. */
const SHOWN_FAILURES = 50

const GRID_KEY = 'web-files-grid'
const grid = ref(readGrid())

function readGrid() {
  try {
    return localStorage.getItem(GRID_KEY) === 'true'
  } catch {
    return false
  }
}

function showGrid(value: boolean) {
  grid.value = value
  try {
    localStorage.setItem(GRID_KEY, String(value))
  } catch {
    // Private windows may block storage.
  }
}

type Destination =
  | { action: 'copy' | 'move' | 'restore'; items: Entry[] }
  | { action: 'extract'; zip: FileEntry | null }
const destination = shallowRef<Destination | null>(null)

const LABELS = { copy: 'copyHere', move: 'moveHere', restore: 'restoreHere', extract: 'extractHere' } as const
const LABELS_TO = { copy: 'copyInto', move: 'moveInto', restore: 'restoreInto', extract: 'extractInto' } as const
const TITLES = { copy: 'copyTo', move: 'moveTo', restore: 'restoreTo', extract: 'extractTo' } as const

const combining = shallowRef<{ items: FileEntry[]; title: string } | null>(null)
const renaming = shallowRef<Entry[] | null>(null)
const converting = shallowRef<FileEntry[] | null>(null)
const comparing = shallowRef<Entry[] | null>(null)
const isFindingCopies = ref(false)
/** The zip sits directly in "Opened files", so saving also downloads the result. */
const zipIsUpload = computed(
  () => !current.value?.onDisk && path.value.filter((level) => level.archive).length === 1,
)
const saveLabel = computed(() => {
  if (!archive.value?.isZip) return t.value.saveAsZip
  return zipIsUpload.value ? t.value.saveAndDownloadZip : t.value.saveZip
})

watch(here, () => {
  search.value = ''
  filters.value = noFilters()
})

/** The browser refuses changes in this folder, or in the folder that this zip is saved in. */
const isBlocked = ref(false)
const isFolderBlocked = computed(() => isBlocked.value && !archive.value)

// The person can take access away at any time, and a refresh or a refused change shows that.
watch([path, files.entries, notice], async () => {
  const levels = path.value
  const zip = levels.findLastIndex((level) => level.archive)
  const blocked = await files.isBlocked((zip < 0 ? here.value : levels[zip - 1]?.folder) ?? null)
  if (levels === path.value) isBlocked.value = blocked
}, { immediate: true })

/** The list makes place for results from subfolders or from inside files, which can't be ticked. */
const showsResults = computed(() => (below.value || inside.value) && !!search.value.trim())
const wantsLargest = ref(false)
const showsLargest = computed(() => wantsLargest.value && folderSizes.applies.value && !showsResults.value)
// Opening one of them goes to its folder.
watch(files.path, () => (wantsLargest.value = false))
watch(showsResults, (is) => {
  if (is) selected.value = new Set()
})

watch(notice, (shown, _, onCleanup) => {
  // Problems and messages with a button stay until they are dismissed, because not everyone can reach a button in time.
  if (shown?.kind !== 'done' || shown.action) return
  const timer = setTimeout(() => (notice.value = null), 5000)
  onCleanup(() => clearTimeout(timer))
})

function choose(target: Folder, level: Level) {
  const choice = destination.value
  if (choice?.action === 'extract') files.extract(choice.zip, target, level)
  else if (choice?.action === 'restore') files.restore(choice.items, target)
  else if (choice) files.transfer(choice.action, choice.items, target, level)
}

/** Asks for a place for items that were deleted before the app remembered it. */
async function restore(items: Entry[]) {
  const unknown = await files.restore(items)
  if (unknown.length) destination.value = { action: 'restore', items: unknown }
}

function rename(items: Entry[]) {
  if (items.length === 1) files.rename(items[0]!)
  else if (isFolderBlocked.value) notice.value = { kind: 'problem', text: t.value.changesBlocked }
  else renaming.value = list.value?.inOrder(items) ?? items
}

const dialogs: EntryDialogs = {
  extract: (zip) => (destination.value = { action: 'extract', zip }),
  convert: (items) => (converting.value = items),
  compare: (items) => (comparing.value = items),
  combine: (items, title) => (combining.value = { items, title }),
  copy: (items) => (destination.value = { action: 'copy', items }),
  move: (items) => (destination.value = { action: 'move', items }),
  restore,
  rename,
}

// --- Place on the page ---------------------------------------------------

const shownJob = computed(() => (job.value?.isShown ? job.value : null))

// On small screens the page scrolls, and an opened file takes the place of the list.
const work = useTemplateRef('work')
let listPosition = 0
let bottom = 0

/** Keeps Save under the pointer when a message comes in above it, or goes away. */
const message = () => [shownJob.value, notice.value, downloadsToCheck.value]
watch(message, () => (bottom = work.value!.getBoundingClientRect().bottom))
watch(message, () => {
  const isUsingHeader = !!document.activeElement?.closest('header')
  if (opened.value && !isUsingHeader) window.scrollBy(0, work.value!.getBoundingClientRect().bottom - bottom)
}, { flush: 'post' })

watch(opened, (file, before) => {
  if (file && !before) listPosition = window.scrollY
}, { flush: 'sync' })

watch([opened, here], ([file, folder], [fileBefore, folderBefore]) => {
  const top = work.value!.getBoundingClientRect().top
  const isOtherFolder = folder !== folderBefore
  if ((file && !fileBefore) || (isOtherFolder && top < 0)) window.scrollBy(0, top)
  else if (!file && !isOtherFolder) window.scrollTo(0, listPosition)
}, { flush: 'post' })

// --- Keyboard focus ------------------------------------------------------

const folder = useTemplateRef('folder')
const list = useTemplateRef('list')
const pane = useTemplateRef('pane')
const announcement = useListAnnouncements(search, () => list.value?.matches ?? null)

useFocus(
  computed(() => !!job.value || loading.value),
  () => [opened.value, selection.value.length, notice.value, downloadsToCheck.value],
  (surroundings) => {
    const wasInFile = !!opened.value && surroundings.includes(pane.value?.$el)
    if (!wasInFile) list.value?.focusRow()
    // The list can be hidden or absent.
    if (isFocusLost()) pane.value?.focusTitle()
    if (isFocusLost()) folder.value?.focus()
  },
)

/** From the opened file back to its row. Where the list is hidden, F6 stays a key of the browser. */
function goToRow(event: KeyboardEvent) {
  const { shiftKey, ctrlKey, altKey, metaKey } = event
  if (shiftKey || ctrlKey || altKey || metaKey) return
  if (list.value?.focusEntry(opened.value!.name)) event.preventDefault()
}

// --- Room above the list ------------------------------------------------

const above = useTemplateRef('above')

/**
 * With an opened file next to the list, the texts and buttons above it need more lines. Always
 * keeps that much room, so the list doesn't move when a file opens.
 */
function reserveRoom() {
  if (!above.value) return
  above.value.classList.add('as-with-pane')
  const { height } = above.value.getBoundingClientRect()
  above.value.classList.remove('as-with-pane')
  above.value.style.setProperty('--room', `${height}px`)
}

onMounted(reserveRoom)
onUpdated(reserveRoom)

// --- Dragging files to a part of the path --------------------------------

const { over, dropOn } = useDropPlaces()

function placeAt(index: number): DropPlace {
  const levels = path.value.slice(0, index + 1)
  const { folder } = levels[index]!
  return {
    key: `path ${index}`,
    location: current.value,
    level: levels.findLast((level) => level.archive) ?? levels[0]!,
    folder,
    find: async () => folder,
  }
}

// --- Undo ----------------------------------------------------------------

/** Next to the name of the button, so that stays the same whatever file it is about. */
const undoLabel = computed(() => {
  const label = files.lastStep.value?.label()
  return label ? `${label} (${t.value.undoKeys})` : t.value.undo
})

const TEXT_FIELDS = 'textarea, select, [contenteditable], [data-text-field], input:not([type=checkbox], [type=radio], [type=button])'

function undoWithKeys(event: KeyboardEvent) {
  if (event.defaultPrevented || event.shiftKey || !isShortcut(event, 'z')) return
  const target = event.target as HTMLElement
  const isInEditor = files.editorChanged.value && pane.value?.$el.contains(target)
  if (isInEditor || target.closest(TEXT_FIELDS) || document.querySelector('dialog[open]')) return
  if (files.undoLast()) event.preventDefault()
}

/** Back to the list. A dialog, a menu and a field have their own use for Escape. */
function leaveLarge(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !isLarge.value || event.defaultPrevented) return
  if ((event.target as HTMLElement).closest(TEXT_FIELDS) || document.querySelector('dialog[open]')) return
  isLarge.value = false
}

// --- Dropping files ------------------------------------------------------

type DropState = 'ready' | 'job' | 'dialog'
const dropping = ref<DropState | null>(null)
const dropMessage = useTemplateRef('dropMessage')

const dropState = (): DropState => {
  if (job.value) return 'job'
  return document.querySelector('dialog[open]') ? 'dialog' : 'ready'
}

// As a popover it also shows above an open dialog.
watch(dropMessage, (element) => element?.showPopover?.(), { flush: 'post' })

const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files')

function dragOver(event: DragEvent) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dropping.value = dropState()
  if (dropping.value !== 'ready') event.dataTransfer!.dropEffect = 'none'
}

function dragLeave(event: DragEvent) {
  if (!event.relatedTarget) dropping.value = null
}

async function drop(event: DragEvent) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dropping.value = null
  if (dropState() !== 'ready') return
  try {
    await files.addDropped(takeDropped(event.dataTransfer!))
  } catch (error) {
    notice.value = { kind: 'problem', text: explainError(error) }
  }
}

/** Only what a person pastes, so the browser doesn't have to ask for permission. */
function paste(event: ClipboardEvent) {
  const target = event.target as HTMLElement
  if (event.defaultPrevented || !event.clipboardData || target.closest?.(TEXT_FIELDS) || dropState() !== 'ready') return
  const pasted = takePasted(event.clipboardData)
  if (!pasted) return
  event.preventDefault()
  files.addPasted(pasted)
}

// --- Browser events ------------------------------------------------------

/** Shows new downloads when you come back to this tab. */
function comeBack() {
  if (current.value?.onDisk && !archive.value && !job.value) files.refresh('returns')
}

let isClosing = false

const hasWork = () => unsaved.value || !!job.value

function warnBeforeClosing(event: BeforeUnloadEvent) {
  if (hasWork() && !isClosing) event.preventDefault()
}

async function askToContinue() {
  // Cancel and Escape continue, so nothing is lost by accident.
  const answer = await ask({
    title: t.value.continueTitle,
    body: t.value.continueBody,
    confirm: t.value.closeEverything,
    cancel: t.value.continue,
    danger: true,
  })
  return answer === null
}

const backup = useBackup()

async function closeEverything() {
  isClosing = true
  await backup.forgetAll()
  location.reload()
}

onBeforeUnmount(coverWhileAway(hasWork, askToContinue, closeEverything))

onBeforeUnmount(onMissingPart(files.offerReload))
onMounted(() => {
  files.restoreLocations()
  backup.start()
  // On the window, because dialogs are outside the app element.
  window.addEventListener('dragover', dragOver)
  window.addEventListener('dragleave', dragLeave)
  window.addEventListener('drop', drop)
  window.addEventListener('paste', paste)
  window.addEventListener('focus', comeBack)
  window.addEventListener('keydown', undoWithKeys)
  window.addEventListener('keydown', leaveLarge)
  window.addEventListener('resize', reserveRoom)
  window.addEventListener('beforeunload', warnBeforeClosing)
})
onBeforeUnmount(() => {
  window.removeEventListener('dragover', dragOver)
  window.removeEventListener('dragleave', dragLeave)
  window.removeEventListener('drop', drop)
  window.removeEventListener('paste', paste)
  window.removeEventListener('focus', comeBack)
  window.removeEventListener('keydown', undoWithKeys)
  window.removeEventListener('keydown', leaveLarge)
  window.removeEventListener('resize', reserveRoom)
  window.removeEventListener('beforeunload', warnBeforeClosing)
})
</script>

<template>
  <div class="app" :class="{ 'with-pane': opened, 'with-bar': here, large: isLarge }">
    <p class="visually-hidden" role="status" translate="no">{{ announcement }}</p>
    <LocationList :inert="!!job" />

    <main ref="work" class="work">
      <div ref="folder" class="folder" tabindex="-1" :inert="!!job">
        <template v-if="here">
          <!-- The path shows this name, but isn't a heading that a screen reader can jump to. -->
          <h2 id="folder-title" class="visually-hidden"><FileName :name="(path.length > 1 ? here : current)?.name ?? ''" /></h2>
          <div ref="above" class="above">
            <nav class="path" :aria-label="t.path">
              <ol>
                <li v-for="(level, index) in path" :key="index">
                  <ChevronRight v-if="index" aria-hidden="true" />
                  <button
                    type="button"
                    :class="{ 'drop-target': over === `path ${index}` }"
                    :aria-current="index === path.length - 1 ? 'page' : undefined"
                    v-on="dropOn(() => placeAt(index))"
                    @click="files.goUp(index)"
                  >
                    <FileName :name="index ? level.folder.name : (current?.name ?? '')" />
                  </button>
                </li>
              </ol>
              <button type="button" class="icon-button" aria-keyshortcuts="Control+Z" :disabled="!files.lastStep.value" :title="undoLabel" :aria-label="t.undo" translate="no" @click="files.undoLast">
                <Undo2 aria-hidden="true" />
              </button>
              <button type="button" class="icon-button" :title="t.refresh" :aria-label="t.refresh" @click="refresh">
                <RefreshCw aria-hidden="true" />
              </button>
            </nav>

            <div v-if="archive" class="zip">
              <Archive aria-hidden="true" />
              <span>{{ isBlocked ? t.zipBlocked : archiveChanged ? t.zipChanged : archive.isZip ? t.insideZip : t.insideArchive }}{{ archive.isZip && archive.isProtected ? ` ${t.passwordKept}` : '' }}</span>
              <button type="button" class="button" @click="destination = { action: 'extract', zip: null }">
                <Archive aria-hidden="true" />{{ t.extractAll }}
              </button>
              <button type="button" class="button primary" :disabled="isBlocked || (!archiveChanged && archive.isZip)" @click="files.saveZip">
                <Save aria-hidden="true" />{{ saveLabel }}
              </button>
            </div>
            <div v-else-if="files.editedIn(current).length" class="zip">
              <Files aria-hidden="true" />
              <span><strong>{{ t.workingCopy }}.</strong> {{ t.onlyInTab(files.editedIn(current).length) }}</span>
              <button type="button" class="button primary" @click="files.downloadEdited">
                <Download aria-hidden="true" />{{ t.downloadEdited }}
              </button>
            </div>
            <template v-else-if="listProblem" />
            <p v-else-if="!current?.onDisk" class="zip">
              <Files aria-hidden="true" />
              <span><strong>{{ t.workingCopy }}.</strong> {{ t.workingCopyHelp }}</span>
            </p>
            <p v-else-if="isFolderBlocked" class="zip real">
              <HardDrive aria-hidden="true" />
              <span><strong>{{ t.realFiles }}.</strong> {{ t.changesBlocked }}</span>
            </p>
            <div v-else-if="inTrash" class="zip real">
              <Trash2 aria-hidden="true" />
              <span><strong>{{ t.deletedFiles }}.</strong> {{ t.inTrash }}</span>
              <button v-if="atTrashTop" type="button" class="button" :disabled="!files.entries.value.length" @click="files.emptyOpenTrash">
                <Trash2 aria-hidden="true" />{{ t.empty }}
              </button>
            </div>
            <p v-else class="zip real">
              <HardDrive aria-hidden="true" />
              <span><strong>{{ t.realFiles }}.</strong> {{ t.onDiskHelp(TRASH) }}</span>
            </p>

            <ArchiveRisks v-if="archive" :key="archive.name" @vue:updated="reserveRoom" />
            <SystemFiles v-if="archive" :key="`system ${archive.name}`" @vue:updated="reserveRoom" />

            <div v-if="incomplete.length" class="risks incomplete">
              <TriangleAlert aria-hidden="true" />
              <p>
                {{ t.incompleteFiles(incomplete.length) }}
                <strong><template v-for="({ name }, index) in incomplete.slice(0, 3)" :key="name">{{ index ? ', ' : '' }}<FileName :name="name" /></template></strong>
                <template v-if="incomplete.length > 3">&hellip;</template>
              </p>
              <button type="button" class="button" :disabled="isFolderBlocked" @click="files.removeIncomplete">{{ t.removeIncomplete }}</button>
            </div>

            <div v-if="unnamed" class="risks">
              <TriangleAlert aria-hidden="true" />
              <p>{{ t.unnamedItems(unnamed) }}</p>
            </div>

            <div v-if="!listProblem" class="tools">
              <input v-model="search" class="field" type="search" spellcheck="false" autocomplete="off" writingsuggestions="false" :placeholder="t.search" :aria-label="t.search" />
              <FilePicker :disabled="isFolderBlocked" @pick="(picked) => files.addEntries(picked.map((file) => fileEntry(file)))"><FilePlus aria-hidden="true" />{{ t.addFiles }}</FilePicker>
              <button type="button" class="button" :disabled="isFolderBlocked" @click="files.createFolder">
                <FolderPlus aria-hidden="true" />{{ t.newFolder }}
              </button>
              <button type="button" class="button" :disabled="isFolderBlocked" @click="files.createText">
                <FilePen aria-hidden="true" />{{ t.newText }}
              </button>
              <button v-if="!inTrash" type="button" class="button" @click="isFindingCopies = true">
                <CopyCheck aria-hidden="true" />{{ t.findDuplicates }}
              </button>
              <button v-if="!folderSizes.applies.value" type="button" class="button" @click="folderSizes.count">
                <ChartBarDecreasing aria-hidden="true" />{{ t.folderSizes }}
              </button>
              <span class="view" role="group" :aria-label="t.view">
                <button type="button" class="icon-button" :title="t.listView" :aria-label="t.listView" :aria-pressed="!grid" @click="showGrid(false)">
                  <List aria-hidden="true" />
                </button>
                <button type="button" class="icon-button" :title="t.gridView" :aria-label="t.gridView" :aria-pressed="grid" @click="showGrid(true)">
                  <LayoutGrid aria-hidden="true" />
                </button>
              </span>
              <template v-if="search.trim()">
                <div class="below">
                  <label><input ref="belowBox" v-model="below" type="checkbox" />{{ t.searchBelow }}</label>
                  <label :title="t.searchInsideHelp"><input v-model="inside" type="checkbox" />{{ t.searchInside }}</label>
                </div>
                <SearchFilters />
              </template>
            </div>
          </div>

          <FolderSizes v-if="folderSizes.applies.value && !listProblem" v-model:largest="wantsLargest" />
          <ListProblem v-if="listProblem" @remove="removeLocation" />
          <SearchResults v-else-if="showsResults" :search="search" :below="below" :inside="inside" :refreshes="refreshes" />
          <LargestFiles v-else-if="showsLargest" :blocked="isFolderBlocked" />
          <FileList v-else ref="list" :search="search" :grid="grid" :dialogs="dialogs" :blocked="isFolderBlocked" @search-below="searchBelow" />
        </template>

        <StartScreen v-else />
      </div>

      <SelectionBar
        v-if="here"
        :inert="!!job"
        :blocked="isFolderBlocked"
        :can-tick="!showsResults && !showsLargest && files.entries.value.length > 0"
        :dialogs="dialogs"
      />

      <FilePane v-if="opened" ref="pane" :blocked="isFolderBlocked" :inert="!!job" @keydown.f6="goToRow" />

      <div class="status" aria-live="polite">
        <!-- Changes with every file, so only the hidden status tells about it now and then. -->
        <JobMessage v-if="shownJob" :job="shownJob" class="toast" aria-live="off" />
        <div v-else-if="notice" class="toast" :class="notice.kind">
          <div>
            <p translate="no">{{ notice.text }}</p>
            <ul v-if="notice.failures">
              <li v-for="failure in notice.failures.slice(0, SHOWN_FAILURES)" :key="failure.name" translate="no">
                <strong><FileName :name="failure.name" /></strong>{{ t.colon }}{{ failure.reason }}
              </li>
              <li v-if="notice.failures.length > SHOWN_FAILURES">
                {{ t.andMore(notice.failures.length - SHOWN_FAILURES) }}
              </li>
            </ul>
          </div>
          <button v-if="notice.otherAction" type="button" class="button" @click="notice.otherAction.run">
            {{ notice.otherAction.label }}
          </button>
          <button v-if="notice.action" type="button" class="button" @click="notice.action.run">
            {{ notice.action.label }}
          </button>
          <button type="button" class="icon-button" :aria-label="t.dismiss" @click="notice = null">
            <X aria-hidden="true" />
          </button>
        </div>
        <div v-else-if="downloadsToCheck.length" class="toast">
          <div>
            <p translate="no">{{ t.checkDownload(downloadsToCheck) }}</p>
            <p v-for="note in downloadNotes" translate="no" :key="note">{{ note }}</p>
            <div class="answers">
              <button type="button" class="button primary" @click="files.confirmDownloads">
                {{ t.downloadArrived(downloadsToCheck.length) }}
              </button>
              <button type="button" class="button" @click="files.denyDownloads">{{ t.no }}</button>
            </div>
          </div>
        </div>
        <p v-else-if="loadingDetails" class="toast">{{ t.loadingDetails }}</p>
      </div>
    </main>

    <div v-if="dropping" ref="dropMessage" class="drop" popover="manual">
      <template v-if="dropping === 'job'">{{ t.dropDuringJob }}</template>
      <template v-else-if="dropping === 'dialog'">{{ t.dropDuringDialog }}</template>
      <template v-else-if="isFolderBlocked">{{ t.changesBlocked }}</template>
      <span v-else translate="no">{{ here ? t.dropToAdd(here.name) : t.dropToOpen }}</span>
    </div>
  </div>

  <DestinationDialog
    v-if="destination"
    :title="t[TITLES[destination.action]]"
    :confirm="t[LABELS[destination.action]]"
    :confirm-to="t[LABELS_TO[destination.action]]"
    :move="destination.action === 'move' || destination.action === 'restore'"
    :outside="destination.action === 'extract' && !destination.zip"
    :starts-here="destination.action === 'extract' ? !!destination.zip : destination.action !== 'restore'"
    :items="'items' in destination ? destination.items : []"
    @choose="choose"
    @close="destination = null"
  />
  <CombineDialog
    v-if="combining"
    :items="combining.items"
    :title="combining.title"
    :locked="!!archive?.locked"
    @combine="files.combinePdfs"
    @close="combining = null"
  />
  <CompareDialog v-if="comparing" :items="comparing" @close="comparing = null" />
  <DuplicatesDialog v-if="isFindingCopies" @close="isFindingCopies = false" />
  <ConvertDialog v-if="converting" :items="converting" @close="converting = null" />
  <BulkRenameDialog v-if="renaming" :items="renaming" @rename="files.renameSeveral" @close="renaming = null" />
  <QuestionDialog />
</template>

<style scoped>
.app {
  --sidebar: 15rem;
  --pane-min: 20rem;

  display: grid;
  grid-template-rows: minmax(0, 1fr) auto auto;
  grid-template-columns: var(--sidebar) minmax(0, 1fr);
  height: 100dvh;
}

.app > aside {
  grid-row: 1 / -1;
}

/* The list, the opened file and the messages are placed in the grid themselves. */
.work {
  display: contents;
}

.app.with-pane {
  grid-template-columns: var(--sidebar) minmax(0, 1fr) minmax(var(--pane-min), 38%);
}

.folder {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  outline: none;
  overflow-y: auto;
  container-type: inline-size;
}

.folder > * {
  flex-shrink: 0;
}

.above {
  display: flex;
  flex-direction: column;
}

/* Takes the room that is left over. */
.above .zip {
  flex: 1 0 auto;
}

/* Up to this width an opened file takes the place of the list. */
@media (min-width: 64.01rem) {
  .above {
    min-height: var(--room);
  }

  /* Only for measuring. As wide as the list is next to an opened file. */
  .above.as-with-pane {
    width: calc(100vw - var(--sidebar) - max(var(--pane-min), 38vw));
    min-height: 0;
  }
}

.path {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem 1rem 0.5rem 0.75rem;
}

.path ol,
.path li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-width: 0;
}

.path li svg {
  width: 1rem;
  color: var(--muted);
}

.path li button {
  padding: 0.25rem;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--muted);
  overflow-wrap: anywhere;
  text-align: start;
}

.path li button:hover {
  background: var(--hover);
  color: var(--text);
}

.path li button[aria-current] {
  font-weight: 600;
  color: var(--text);
}

.zip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin: 0 1rem 0.5rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: var(--selected);
}

.zip.real {
  border-color: var(--caution);
  background: var(--surface);
}

.zip > svg {
  flex: none;
  width: 1.125rem;
  color: var(--accent);
}

.zip.real > svg {
  color: var(--caution);
}

.zip span {
  flex: 1 1 14rem;
}

.zip strong {
  font-weight: 600;
}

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

.risks strong {
  font-weight: 600;
}

.incomplete {
  flex-wrap: wrap;
  align-items: center;
}

/* Leaves room for the icon, so the button goes below the text on a small screen. */
.incomplete p {
  flex: 1 1 14rem;
}

.view {
  display: flex;
}

.view [aria-pressed='true'] {
  background: var(--selected);
  color: var(--text);
}

.below {
  display: flex;
  flex-basis: 100%;
  flex-wrap: wrap;
  gap: 0.5rem 1.25rem;
}

.below label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.25rem 1rem 0.75rem;
}

.tools .field {
  flex: 1 1 12rem;
  width: auto;
}

/* Below the list, so ticking a file never moves the list. */
.bar {
  z-index: 3;
  grid-row: 2;
  grid-column: 2;
}

/* Part of the layout, so a message never covers a button. */
.status {
  grid-row: 3;
  grid-column: 2;
  min-width: 0;
}

.toast {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  width: min(30rem, 100% - 2rem);
  margin: 0.5rem auto 1rem;
  padding: 0.75rem 0.75rem 0.75rem 1rem;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  overflow-wrap: anywhere;
}

.toast > div {
  flex: 1;
  min-width: 0;
  padding-block: 0.375rem;
}

.answers {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.toast.problem {
  border-color: var(--danger);
  background: var(--danger-surface);
}

.toast ul {
  max-height: 10rem;
  margin-top: 0.5rem;
  overflow: auto;
}

.drop {
  position: fixed;
  z-index: 3;
  inset: 0.75rem;
  display: grid;
  place-items: center;
  width: auto;
  height: auto;
  margin: 0;
  padding: 1rem;
  color: var(--text);
  text-align: center;
  border: 2px dashed var(--accent);
  border-radius: 10px;
  background: color-mix(in oklab, var(--selected) 92%, transparent);
  font-size: 1.375rem;
  font-weight: 600;
  pointer-events: none;
}

@media (max-width: 64rem) {
  .app.with-pane {
    grid-template-rows: auto auto minmax(0, 1fr);
    grid-template-columns: var(--sidebar) minmax(0, 1fr);
  }

  .app.with-pane .folder,
  .app.with-pane .bar {
    display: none;
  }

  /* Between the name and the contents of the file, so the buttons above and below stay in place. */
  .with-pane .status {
    order: 2;
    grid-row: auto;
    background: var(--panel);
  }

  .with-pane .toast {
    margin-top: 0;
    margin-bottom: 0.75rem;
  }
}

/* Only the opened file. Also while it is deleted, until the next one opens. */
.app.large {
  grid-template-columns: minmax(0, 1fr);
}

.app.large > :deep(aside),
.app.large .folder,
.app.large .bar {
  display: none;
}

.app.large .status {
  grid-column: 1;
}

/* The page scrolls as a whole, because there is no room for parts that scroll on their own. */
@media (max-width: 48rem) {
  .app {
    display: flex;
    flex-direction: column;
    height: auto;
    min-height: 100dvh;
  }

  .work {
    display: flex;
    flex: 1 0 auto;
    flex-direction: column;
    min-width: 0;
  }

  .with-pane .work {
    min-height: 100dvh;
    /* Not every browser does this well, so the script keeps the place. */
    overflow-anchor: none;
  }

  .folder {
    flex: 1 0 auto;
    overflow: visible;
  }

  .status {
    position: sticky;
    z-index: 2;
    bottom: 0;
  }

  /* Not sticky, because Chromium then sometimes paints it too high. */
  .bar {
    position: fixed;
    inset: auto 0 0;
  }

  .with-bar:not(.with-pane) .work {
    padding-bottom: 3.25rem;
  }

  .with-bar .status {
    bottom: 3.25rem;
  }

  .with-pane .status {
    top: 0;
    bottom: auto;
  }

  .toast > div {
    max-height: 40dvh;
    overflow: auto;
  }

  .toast ul {
    max-height: none;
  }
}
</style>
