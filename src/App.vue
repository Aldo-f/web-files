<script setup lang="ts">
import {
  Archive, ChevronRight, Copy, Download, FilePlus, FolderInput, FolderPlus, Pencil, RefreshCw, Save, Trash2, X,
} from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import DestinationDialog from '@/components/DestinationDialog.vue'
import FileList from '@/components/FileList.vue'
import FilePane from '@/components/FilePane.vue'
import FilePicker from '@/components/FilePicker.vue'
import LocationList from '@/components/LocationList.vue'
import QuestionDialog from '@/components/QuestionDialog.vue'
import { useFiles, type Level } from '@/composables/useFiles'
import type { Entry, FileEntry, Folder } from '@/lib/folders'
import { isZip } from '@/lib/zip'

const files = useFiles()
const { current, path, here, archive, archiveChanged, selection, selected, opened, job, notice, unsaved } = files

const search = ref('')
const dropping = ref(false)

type Destination =
  | { action: 'copy' | 'move'; items: Entry[] }
  | { action: 'extract'; zip: FileEntry | null }
const destination = shallowRef<Destination | null>(null)

const LABELS = { copy: 'Copy here', move: 'Move here', extract: 'Extract here' }
const TITLES = { copy: 'Copy to', move: 'Move to', extract: 'Extract to' }

const selectedZip = computed(() => {
  const [entry, ...others] = selection.value
  return entry?.kind === 'file' && !others.length && isZip(entry) ? entry : null
})
/** The zip sits directly in "Opened files", so saving also downloads the result. */
const zipIsUpload = computed(
  () => !current.value?.onDisk && path.value.filter((level) => level.archive).length === 1,
)

watch(here, () => (search.value = ''))

watch(notice, (shown, _, onCleanup) => {
  // Problems stay until they are dismissed.
  if (shown?.kind !== 'done') return
  const timer = setTimeout(() => (notice.value = null), 5000)
  onCleanup(() => clearTimeout(timer))
})

function choose(target: Folder, level: Level) {
  const choice = destination.value
  if (choice?.action === 'extract') files.extract(choice.zip, target, level)
  else if (choice) files.transfer(choice.action, choice.items, target, level)
}

// --- Dropping files ------------------------------------------------------

const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files')

function dragOver(event: DragEvent) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dropping.value = true
}

function dragLeave(event: DragEvent) {
  if (!event.relatedTarget) dropping.value = false
}

function drop(event: DragEvent) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dropping.value = false
  if (job.value || document.querySelector('dialog[open]')) return
  // A dropped folder looks like a file that can't be read, so leave it out.
  const items = [...event.dataTransfer!.items]
  const dropped = items
    .filter((item) => item.webkitGetAsEntry()?.isFile)
    .flatMap((item) => item.getAsFile() ?? [])
  if (dropped.length < items.length) {
    notice.value = { kind: 'problem', text: 'Folders can’t be dropped. Use Add folder instead.' }
  }
  if (!dropped.length) return
  if (here.value) files.addFiles(dropped)
  else files.openUploads(dropped)
}

// --- Browser events ------------------------------------------------------

/** Shows new downloads when you come back to this tab. */
function comeBack() {
  if (current.value?.onDisk && !archive.value && !job.value) files.refresh()
}

function warnBeforeClosing(event: BeforeUnloadEvent) {
  if (unsaved.value || job.value) event.preventDefault()
}

onMounted(() => {
  files.restoreLocations()
  window.addEventListener('focus', comeBack)
  window.addEventListener('beforeunload', warnBeforeClosing)
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', comeBack)
  window.removeEventListener('beforeunload', warnBeforeClosing)
})
</script>

<template>
  <div
    class="app"
    :class="{ 'with-pane': opened }"
    @dragover="dragOver"
    @dragleave="dragLeave"
    @drop="drop"
  >
    <LocationList />

    <main :inert="!!job">
      <template v-if="here">
        <nav class="path" aria-label="Path">
          <ol>
            <li v-for="(level, index) in path" :key="index">
              <ChevronRight v-if="index" aria-hidden="true" />
              <button
                type="button"
                :aria-current="index === path.length - 1 ? 'page' : undefined"
                @click="files.goUp(index)"
              >
                {{ index ? level.folder.name : current?.name }}
              </button>
            </li>
          </ol>
          <button type="button" class="icon-button" title="Refresh" aria-label="Refresh" @click="files.refresh">
            <RefreshCw aria-hidden="true" />
          </button>
        </nav>

        <div v-if="archive" class="zip">
          <span>{{ archiveChanged ? 'This zip has edits that are not saved yet.' : 'You are inside a zip. You can edit it like a folder.' }}</span>
          <button type="button" class="button" @click="destination = { action: 'extract', zip: null }">
            <Archive aria-hidden="true" />Extract all
          </button>
          <button type="button" class="button primary" :disabled="!archiveChanged" @click="files.saveZip">
            <Save aria-hidden="true" />{{ zipIsUpload ? 'Save and download zip' : 'Save zip' }}
          </button>
        </div>
        <p v-else-if="!current?.onDisk" class="zip">
          This is a working copy. The originals don’t change. Download files to keep your edits.
        </p>

        <div class="tools">
          <template v-if="selection.length">
            <span class="count">{{ selection.length }} selected</span>
            <button v-if="selectedZip" type="button" class="button" @click="destination = { action: 'extract', zip: selectedZip }">
              <Archive aria-hidden="true" />Extract
            </button>
            <button type="button" class="button" @click="files.downloadItems(selection)">
              <Download aria-hidden="true" />{{ selection.length > 1 ? 'Download as zip' : 'Download' }}
            </button>
            <button type="button" class="button" @click="destination = { action: 'copy', items: selection }">
              <Copy aria-hidden="true" />Copy to
            </button>
            <button type="button" class="button" @click="destination = { action: 'move', items: selection }">
              <FolderInput aria-hidden="true" />Move to
            </button>
            <button v-if="selection.length === 1" type="button" class="button" @click="files.rename(selection[0]!)">
              <Pencil aria-hidden="true" />Rename
            </button>
            <button type="button" class="button" @click="files.remove(selection)">
              <Trash2 aria-hidden="true" />Delete
            </button>
            <button type="button" class="icon-button" title="Clear selection" aria-label="Clear selection" @click="selected = new Set()">
              <X aria-hidden="true" />
            </button>
          </template>
          <template v-else>
            <input v-model="search" class="field" type="search" placeholder="Search in this folder" aria-label="Search in this folder" />
            <FilePicker @pick="files.addFiles"><FilePlus aria-hidden="true" />Add files</FilePicker>
            <button type="button" class="button" @click="files.createFolder">
              <FolderPlus aria-hidden="true" />New folder
            </button>
          </template>
        </div>

        <FileList :search="search" />
      </template>

      <div v-else class="welcome">
        <h2>Open a file, a zip or a folder</h2>
        <dl>
          <dt>Open files</dt>
          <dd>View or edit files and zips, then download the result. You can also drop them here.</dd>
          <dt>Check Downloads</dt>
          <dd>Pick your Downloads folder to look through it. The browser calls this “upload”, but nothing leaves this PC.</dd>
          <template v-if="files.supportsDisk">
            <dt>Add folder</dt>
            <dd>Work directly in a folder or on a USB drive. The browser doesn’t allow this for Downloads itself.</dd>
          </template>
        </dl>
      </div>
    </main>

    <FilePane v-if="opened" :inert="!!job" />

    <div class="status" aria-live="polite">
      <div v-if="job" class="toast">
        <div>
          <strong>{{ job.label }}</strong>
          <p class="progress">{{ job.progress.name }}</p>
          <p v-if="job.progress.files">{{ job.progress.files }} done</p>
        </div>
        <button type="button" class="button" @click="job.cancel">Stop</button>
      </div>
      <div v-else-if="notice" class="toast" :class="notice.kind">
        <div>
          <p>{{ notice.text }}</p>
          <ul v-if="notice.failures">
            <li v-for="failure in notice.failures" :key="failure.name">
              <strong>{{ failure.name }}</strong>: {{ failure.reason }}
            </li>
          </ul>
        </div>
        <button type="button" class="icon-button" aria-label="Dismiss" @click="notice = null">
          <X aria-hidden="true" />
        </button>
      </div>
    </div>

    <div v-if="dropping" class="drop">
      {{ here ? `Drop to add to ${here.name}` : 'Drop to open' }}
    </div>
  </div>

  <DestinationDialog
    v-if="destination"
    :title="TITLES[destination.action]"
    :confirm="LABELS[destination.action]"
    :move="destination.action === 'move'"
    @choose="choose"
    @close="destination = null"
  />
  <QuestionDialog />
</template>

<style scoped>
.app {
  display: grid;
  grid-template-columns: 15rem minmax(0, 1fr);
  height: 100dvh;
}

.app.with-pane {
  grid-template-columns: 15rem minmax(0, 1fr) minmax(20rem, 38%);
}

main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  container-type: inline-size;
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
  border-radius: var(--radius);
  background: var(--selected);
}

.zip span {
  flex: 1 1 14rem;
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

.count {
  margin-inline-end: 0.25rem;
  font-variant-numeric: tabular-nums;
}

.welcome {
  max-width: 34rem;
  margin: auto;
  padding: 2rem;
}

.welcome h2 {
  font-size: 1.375rem;
}

dt {
  margin-top: 1.25rem;
  font-weight: 600;
}

dd {
  margin: 0.125rem 0 0;
  color: var(--muted);
}

.status {
  position: fixed;
  z-index: 2;
  bottom: 1rem;
  left: 50%;
  width: min(30rem, calc(100vw - 2rem));
  transform: translateX(-50%);
}

.toast {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.75rem 0.75rem 0.75rem 1rem;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.18);
  overflow-wrap: anywhere;
}

.toast > div {
  min-width: 0;
  padding-block: 0.375rem;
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

.progress {
  overflow: hidden;
  color: var(--muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drop {
  position: fixed;
  z-index: 3;
  inset: 0.75rem;
  display: grid;
  place-items: center;
  border: 2px dashed var(--accent);
  border-radius: 10px;
  background: color-mix(in oklab, var(--selected) 92%, transparent);
  font-size: 1.375rem;
  font-weight: 600;
  pointer-events: none;
}

@media (max-width: 64rem) {
  .app.with-pane {
    grid-template-columns: 15rem minmax(0, 1fr);
  }

  .app.with-pane main {
    display: none;
  }
}

@media (max-width: 48rem) {
  .app,
  .app.with-pane {
    grid-template-rows: auto minmax(0, 1fr);
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
