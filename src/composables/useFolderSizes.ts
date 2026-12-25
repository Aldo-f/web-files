import { computed, ref, shallowRef, watch } from 'vue'
import { useFiles } from '@/composables/useFiles'
import { explainError } from '@/lib/operations'
import { measureFolder, type FolderSize, type LargeFile, type Measured } from '@/lib/folderSizes'
import type { Level } from '@/lib/search'

const { path, job, here, container, remove } = useFiles()

/** The folder where counting started. */
const start = shallowRef<Level[] | null>(null)
const measured = shallowRef<Measured | null>(null)
const counting = ref(false)
const isStopped = ref(false)
/** Something was changed after counting started. */
const isOutdated = ref(false)
/** A function, so the message follows the language. */
const problem = shallowRef<(() => string) | null>(null)
let controller = new AbortController()

const isSamePath = (some: Level[], others: Level[]) =>
  some.length === others.length &&
  some[0]?.folder === others[0]?.folder &&
  some.every(({ folder, archive }, index) => folder.name === others[index]!.folder.name && archive === others[index]!.archive)

/** The open folder is the one that was counted, or is below it. */
const applies = computed(() => !!start.value && isSamePath(start.value, path.value.slice(0, start.value.length)))

/** Sizes of the folders in the open folder. */
const sizesHere = computed(() => {
  const found = new Map<string, FolderSize>()
  if (!applies.value || !measured.value) return found
  const above = path.value.slice(start.value!.length).map(({ folder }) => `${folder.name}/`).join('')
  for (const [names, size] of measured.value.sizes) {
    const name = names.slice(above.length)
    if (names.startsWith(above) && !name.includes('/')) found.set(name, size)
  }
  return found
})

function forget() {
  controller.abort()
  start.value = null
  measured.value = null
  problem.value = null
  counting.value = false
}

async function count() {
  forget()
  const mine = (controller = new AbortController())
  start.value = path.value
  isStopped.value = false
  isOutdated.value = false
  counting.value = true
  try {
    const onUpdate = (next: Measured) => {
      if (mine === controller) measured.value = next
    }
    const found = await measureFolder(path.value, { signal: mine.signal, onUpdate })
    if (mine === controller && start.value) measured.value = found
  } catch (error) {
    if (mine === controller && start.value) problem.value = () => explainError(error)
  }
  if (mine === controller) counting.value = false
}

function stop() {
  isStopped.value = true
  controller.abort()
}

/** Goes to the deleted files, and can be undone. */
async function removeLarge(file: LargeFile) {
  const folder = isSamePath(file.levels, path.value) ? here.value! : file.levels.at(-1)!.folder
  await remove([file.entry], false, folder, container.value)
  const names = await folder.names().catch(() => null)
  if (!names || names.includes(file.entry.name) || !measured.value) return
  measured.value = { ...measured.value, largest: measured.value.largest.filter((other) => other !== file) }
}

// Counting goes on in the background for nobody when another place is opened.
watch(applies, (isHere) => {
  if (!isHere) forget()
})
watch(job, (running) => {
  if (!running) isOutdated.value = true
})

export const useFolderSizes = () => ({ measured, counting, isStopped, isOutdated, problem, applies, sizesHere, count, stop, forget, removeLarge })
