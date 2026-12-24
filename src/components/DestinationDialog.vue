<script setup lang="ts">
import { ChevronRight, Folder as FolderIcon, FolderPlus } from '@lucide/vue'
import { computed, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useFiles, type Level } from '@/composables/useFiles'
import { t } from '@/i18n'
import { DiskFolder, type Folder, type FolderEntry } from '@/lib/folders'
import { explainError } from '@/lib/operations'
import FileName from './FileName'

const props = defineProps<{
  title: string
  confirm: string
  move: boolean
  /** The open archive is what gets extracted, so it can't be the destination. */
  outside: boolean
}>()
const emit = defineEmits<{ choose: [target: Folder, level: Level]; close: [] }>()

const { locations, container, outerContainer, supportsDisk, addDiskFolder, isBlocked } = useFiles()
const dialog = useTemplateRef('dialog')

interface Start {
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
    .filter((location) => location.onDisk)
    .map((location) => ({ name: location.name, level: { folder: location.folder } }))
  if (!own.value || !isWorkingCopy.value) return disk
  const start = { name: own.value.folder.name, level: own.value }
  return props.move ? [start] : [start, ...disk]
})

const start = shallowRef<Start | null>(null)
const path = shallowRef<Folder[]>([])
const folders = shallowRef<FolderEntry[]>([])
const problem = ref<string | null>(null)
const target = computed(() => path.value.at(-1) ?? null)

async function show(next: Folder[]) {
  problem.value = null
  try {
    const list = await next.at(-1)!.list()
    folders.value = list
      .filter((entry) => entry.kind === 'directory')
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    path.value = next
  } catch (error) {
    problem.value = explainError(error)
  }
}

async function enter(folder: FolderEntry) {
  await show([...path.value, await folder.open()])
}

async function begin(choice: Start) {
  const { folder } = choice.level
  problem.value = null
  if (!(await folder.allowChanges().catch(() => false))) {
    problem.value = (await isBlocked(folder)) ? t.value.changesBlocked : t.value.allowUse(choice.name)
    return
  }
  start.value = choice
  await show([folder])
}

async function addFolder() {
  const location = await addDiskFolder()
  if (location) await begin({ name: location.name, level: { folder: location.folder } })
}

function backToStart() {
  start.value = null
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
          <FileName :name="folder.name" />
        </button>
      </template>
    </nav>
    <p class="visually-hidden" role="status"><FileName v-if="target" :name="target.name" /></p>

    <!-- The list changes after one click, so the second of a double-click would hit another folder. -->
    <ul ref="folderList" class="folders">
      <template v-if="start">
        <li v-for="folder in folders" :key="folder.name">
          <button type="button" @click="$event.detail < 2 && enter(folder)">
            <FolderIcon aria-hidden="true" /><FileName :name="folder.name" />
          </button>
        </li>
        <li v-if="!folders.length" class="empty">{{ t.noSubfolders }}</li>
      </template>
      <template v-else>
        <li v-for="choice in starts" :key="choice.name">
          <button type="button" @click="$event.detail < 2 && begin(choice)">
            <FolderIcon aria-hidden="true" /><FileName :name="choice.name" />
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
        @click="(emit('choose', target!, start!.level), dialog?.close())"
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
