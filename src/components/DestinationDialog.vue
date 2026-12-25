<script setup lang="ts">
import { Archive, ChevronRight, Folder as FolderIcon, FolderPlus } from '@lucide/vue'
import { computed, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useFiles, type Level, type Side } from '@/composables/useFiles'
import { t } from '@/i18n'
import { isArchive } from '@/lib/archives'
import { DiskFolder, type Entry, type Folder } from '@/lib/folders'
import { explainError } from '@/lib/operations'
import FileName from './FileName'

const props = defineProps<{
  title: string
  confirm: string
  move: boolean
  /** The open archive is what gets extracted, so it can't be the destination. */
  outside: boolean
  /** To look in, also inside a zip, and not to put files in. */
  onlyReads?: boolean
}>()
const emit = defineEmits<{ choose: [target: Folder, level: Level]; read: [side: Side]; close: [] }>()

const { locations, current, path: openPath, container, outerContainer, supportsDisk, addDiskFolder, isBlocked, openSide } = useFiles()
const dialog = useTemplateRef('dialog')

interface Start {
  id: string
  name: string
  level: Level
}

const own = computed(() => (props.outside ? outerContainer.value : container.value))
const isWorkingCopy = computed(() => !!own.value && !(own.value.folder instanceof DiskFolder))

/**
 * Files can go to any folder on this PC, or stay within the zip or upload they are in.
 * Moving out of a working copy is not offered, because the original would stay anyway.
 */
const starts = computed<Start[]>(() => {
  const disk = locations.value
    .filter((location) => location.onDisk || props.onlyReads)
    .map((location) => ({ id: location.id, name: location.name, level: { folder: location.folder } }))
  if (!own.value || !isWorkingCopy.value || (props.onlyReads && !own.value.archive)) return disk
  const isLocation = own.value.folder === current.value?.folder
  const name = isLocation ? current.value!.name : own.value.folder.name
  const start = { id: 'own', name, level: own.value }
  return props.move ? [start] : [start, ...disk]
})

const start = shallowRef<Start | null>(null)
const path = shallowRef<Folder[]>([])
const folders = shallowRef<Entry[]>([])
/** The archive that was entered, with its place in the path. */
const entered = shallowRef<{ side: Side; depth: number } | null>(null)
const problem = ref<string | null>(null)
const target = computed(() => path.value.at(-1) ?? null)
/** The names from the chosen start to the folder that is open now, or null when it is somewhere else. */
const openNames = computed(() => {
  const from = openPath.value.findIndex(({ folder }) => folder === start.value?.level.folder)
  return from < 0 ? null : openPath.value.slice(from + 1).map(({ folder }) => folder.name)
})
const isOpenNow = (name: string) => {
  const names = [...path.value.slice(1).map((folder) => folder.name), name]
  return names.length === openNames.value?.length && names.every((part, index) => part === openNames.value![index])
}
const holdsOpenFolder = ({ level }: Start) => openPath.value.some(({ folder }) => folder === level.folder)

async function show(next: Folder[]) {
  problem.value = null
  try {
    const list = await next.at(-1)!.list({ onlyNames: true })
    folders.value = list
      .filter((entry) => entry.kind === 'directory' || (props.onlyReads && !entered.value && isArchive(entry)))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    path.value = next
    if (entered.value && next.length < entered.value.depth) {
      entered.value = null
      await show(next)
    }
  } catch (error) {
    problem.value = explainError(error)
  }
}

async function enter(entry: Entry) {
  try {
    const side = entry.kind === 'file' ? await openSide(entry) : null
    if (entry.kind === 'file' && !side) return
    if (side) entered.value = { side, depth: path.value.length + 1 }
    await show([...path.value, side ? side.folder : await (entry as Extract<Entry, { kind: 'directory' }>).open()])
  } catch (error) {
    problem.value = explainError(error)
  }
}

function confirmChoice() {
  const folder = target.value!
  const { level, name } = start.value!
  if (props.onlyReads) {
    const zip = entered.value?.side
    emit('read', {
      name: zip?.folder === folder ? zip.name : path.value.length > 1 ? folder.name : name,
      folder,
      level: zip ? null : level,
      archive: zip?.archive ?? level.archive ?? null,
    })
  } else emit('choose', folder, level)
  dialog.value?.close()
}

/** Only looking needs less permission, and works in a folder that can't be changed. */
async function mayRead(folder: Folder) {
  if (!(folder instanceof DiskFolder)) return true
  const options = { mode: 'read' } as const
  return (await folder.handle.queryPermission(options)) === 'granted' || (await folder.handle.requestPermission(options)) === 'granted'
}

async function begin(choice: Start) {
  const { folder } = choice.level
  problem.value = null
  if (props.onlyReads) {
    if (!(await mayRead(folder).catch(() => false))) {
      problem.value = t.value.allowOpen(choice.name)
      return
    }
  } else if (!(await folder.allowChanges().catch(() => false))) {
    problem.value = (await isBlocked(folder)) ? t.value.changesBlocked : t.value.allowUse(choice.name)
    return
  }
  start.value = choice
  await show([folder])
}

async function addFolder() {
  const location = await addDiskFolder()
  if (location) await begin({ id: location.id, name: location.name, level: { folder: location.folder } })
}

function backToStart() {
  start.value = null
  entered.value = null
  path.value = []
  problem.value = null
}

const folderList = useTemplateRef('folderList')
const confirmButton = useTemplateRef('confirmButton')

// The folder that was chosen is gone from the list, so go on with the first one in it.
watch(path, () => (folderList.value?.querySelector('button') ?? confirmButton.value)?.focus(), { flush: 'post' })

onMounted(() => dialog.value?.showModal())
</script>

<template>
  <dialog ref="dialog" aria-labelledby="destination-title" @close="emit('close')">
    <h2 id="destination-title">{{ title }}</h2>

    <nav v-if="start" class="path" :aria-label="t.destination">
      <button type="button" @click="backToStart">{{ t.folders }}</button>
      <template v-for="(folder, index) in path" :key="index">
        <ChevronRight aria-hidden="true" />
        <button type="button" :aria-current="index === path.length - 1 || undefined" @click="show(path.slice(0, index + 1))">
          <FileName :name="index ? folder.name : start.name" />
        </button>
      </template>
    </nav>
    <p class="visually-hidden" role="status"><FileName v-if="target" :name="path.length > 1 ? target.name : start!.name" /></p>

    <!-- The list changes after one click, so the second of a double-click would hit another folder. -->
    <ul ref="folderList" class="folders">
      <template v-if="start">
        <li v-for="folder in folders" :key="folder.name">
          <button type="button" :aria-current="isOpenNow(folder.name) || undefined" @click="$event.detail < 2 && enter(folder)">
            <component :is="folder.kind === 'file' ? Archive : FolderIcon" aria-hidden="true" /><FileName :name="folder.name" />
            <small v-if="isOpenNow(folder.name)" aria-hidden="true">{{ t.openNow }}</small>
          </button>
        </li>
        <li v-if="!folders.length" class="empty">{{ onlyReads ? t.noFoldersOrZips : t.noSubfolders }}</li>
      </template>
      <template v-else>
        <li v-for="choice in starts" :key="choice.id">
          <button type="button" :aria-current="holdsOpenFolder(choice) || undefined" @click="$event.detail < 2 && begin(choice)">
            <FolderIcon aria-hidden="true" /><FileName :name="choice.name" />
            <small v-if="holdsOpenFolder(choice)" aria-hidden="true">{{ t.openNow }}</small>
          </button>
        </li>
        <li v-if="!starts.length" class="empty">{{ t.noDestinations }}</li>
      </template>
    </ul>

    <p class="problem" role="alert">{{ problem }}</p>
    <div class="dialog-actions">
      <button v-if="supportsDisk && !start && !(move && isWorkingCopy)" type="button" class="button add" @click="addFolder">
        <FolderPlus aria-hidden="true" />{{ t.addFolder }}
      </button>
      <button type="button" class="button" @click="dialog?.close()">{{ t.cancel }}</button>
      <button
        ref="confirmButton"
        type="button"
        class="button primary"
        :disabled="!target"
        @click="confirmChoice"
      >
        {{ confirm }}
      </button>
    </div>
  </dialog>
</template>

<style scoped>
.path {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  margin-top: 0.75rem;
}

.path svg {
  width: 1rem;
  color: var(--muted);
}

.path button,
.folders button {
  border: 0;
  border-radius: var(--radius);
  background: none;
  text-align: start;
}

.path button {
  padding: 0.25rem;
}

.path button:hover,
.folders button:hover {
  background: var(--hover);
}

.folders {
  height: 15rem;
  margin-top: 0.75rem;
  padding: 0.25rem;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: auto;
}

.folders button {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-height: 2.25rem;
  padding: 0.25rem 0.5rem;
}

.folders svg {
  flex: none;
  width: 1.125rem;
  color: var(--accent);
}

.folders small {
  margin-inline-start: auto;
  color: var(--muted);
}

.empty {
  padding: 0.5rem;
  color: var(--muted);
}

.problem {
  color: var(--danger);
}

.add {
  margin-inline-end: auto;
}
</style>
