import { computed, ref, shallowRef } from 'vue'
import { download } from '@/lib/download'
import {
  DiskFolder,
  fileEntry,
  folderFromFiles,
  MemoryFolder,
  type Entry,
  type FileEntry,
  type Folder,
} from '@/lib/folders'
import { nameProblem, NameSet } from '@/lib/names'
import {
  copyEntries,
  deleteEntries,
  explainError,
  moveEntries,
  renameEntry,
  type Failure,
  type JobOptions,
  type Progress,
} from '@/lib/operations'
import { forgetFolder, loadFolders, saveFolder } from '@/lib/storage'
import { isZip, ZipArchive, zipFile } from '@/lib/zip'
import { useDialogs } from './useDialogs'

export interface Location {
  id: string
  name: string
  folder: Folder
  onDisk: boolean
}

export interface Level {
  folder: Folder
  /** Set when this level is the top of an opened zip. */
  archive?: ZipArchive
}

export interface Notice {
  kind: 'done' | 'problem'
  text: string
  failures?: Failure[]
}

const UPLOADS = 'uploads'

const { ask } = useDialogs()

const locations = shallowRef<Location[]>([])
const current = shallowRef<Location | null>(null)
const path = shallowRef<Level[]>([])
const entries = shallowRef<Entry[]>([])
const loading = ref(false)
const selected = ref(new Set<string>())
const opened = shallowRef<FileEntry | null>(null)
const job = shallowRef<{ label: string; progress: Progress; cancel(): void } | null>(null)
const notice = shallowRef<Notice | null>(null)
/** Text typed in the editor that has not been saved yet. */
const editorChanged = ref(false)
/** Zips with edits that are not written back yet. */
const changedZips = shallowRef<ReadonlySet<ZipArchive>>(new Set())
/** Edited uploads that have not been downloaded yet. */
const undownloaded = shallowRef<ReadonlySet<string>>(new Set())

const here = computed(() => path.value.at(-1)?.folder ?? null)
const archive = computed(() => path.value.findLast((level) => level.archive)?.archive ?? null)
const archiveChanged = computed(() => !!archive.value && changedZips.value.has(archive.value))
const selection = computed(() => entries.value.filter((entry) => selected.value.has(entry.name)))
const unsaved = computed(
  () => editorChanged.value || changedZips.value.size > 0 || undownloaded.value.size > 0,
)
const supportsDisk = 'showDirectoryPicker' in window

/** The part of the path that belongs to one zip, upload or disk folder. */
const container = computed<Level | null>(
  () => path.value.findLast((level) => level.archive) ?? path.value[0] ?? null,
)

const without = <T>(set: ReadonlySet<T>, ...items: T[]) =>
  new Set([...set].filter((item) => !items.includes(item)))

function problem(text: string, failures?: Failure[]) {
  notice.value = { kind: 'problem', text, failures }
}

const uploadKey = (name: string) =>
  [current.value?.id, ...path.value.slice(1).map((level) => level.folder.name), name].join('/')

/** Edits to an upload or to anything inside an uploaded folder. */
const undownloadedIn = (items: Entry[]) => {
  const keys = items.map((item) => uploadKey(item.name))
  return [...undownloaded.value].filter((edited) =>
    keys.some((key) => edited === key || edited.startsWith(`${key}/`)),
  )
}

// --- Moving around -------------------------------------------------------

let listing = 0

async function refresh() {
  const folder = here.value
  const request = ++listing
  if (!folder) {
    entries.value = []
    return
  }
  loading.value = true
  try {
    const list = await folder.list()
    if (request !== listing) return
    entries.value = list
    const names = new Set(list.map((entry) => entry.name))
    selected.value = new Set([...selected.value].filter((name) => names.has(name)))
  } catch (error) {
    if (request !== listing) return
    entries.value = []
    problem(`Can’t open “${folder.name}”. ${explainError(error)}`)
  } finally {
    if (request === listing) loading.value = false
  }
}

async function show(levels: Level[]) {
  path.value = levels
  entries.value = []
  selected.value = new Set()
  opened.value = null
  editorChanged.value = false
  await refresh()
}

async function mayCloseEditor(): Promise<boolean> {
  if (!editorChanged.value) return true
  const answer = await ask({
    title: `Discard changes to ${opened.value?.name}?`,
    body: 'The text you changed has not been saved.',
    confirm: 'Discard changes',
    cancel: 'Keep editing',
    danger: true,
  })
  if (answer === null) return false
  editorChanged.value = false
  return true
}

/** Asks before leaving a zip whose edits would be lost. `levels` is the new path. */
async function mayLeaveFor(levels: Level[]): Promise<boolean> {
  if (!(await mayCloseEditor())) return false
  const left = path.value
    .filter((level) => !levels.includes(level))
    .flatMap((level) => level.archive ?? [])
    .filter((zip) => changedZips.value.has(zip))
  if (!left.length) return true
  const answer = await ask({
    title: `Discard changes to ${left.map((zip) => zip.name).join(', ')}?`,
    body: 'Your edits are not saved in the zip yet.',
    confirm: 'Discard changes',
    cancel: 'Keep editing',
    danger: true,
  })
  if (answer === null) return false
  changedZips.value = without(changedZips.value, ...left)
  return true
}

async function goTo(location: Location) {
  if (!(await mayLeaveFor([]))) return
  if (location.folder instanceof DiskFolder) {
    const handle = location.folder.handle
    const options = { mode: 'read' } as const
    try {
      const granted =
        (await handle.queryPermission(options)) === 'granted' ||
        (await handle.requestPermission(options)) === 'granted'
      if (!granted) return problem(`Allow access to open “${location.name}”.`)
    } catch (error) {
      return problem(`Can’t open “${location.name}”. ${explainError(error)}`)
    }
  }
  current.value = location
  await show([{ folder: location.folder }])
}

async function goUp(index: number) {
  const levels = path.value.slice(0, index + 1)
  if (levels.length < path.value.length && (await mayLeaveFor(levels))) await show(levels)
}

async function open(entry: Entry) {
  if (entry === opened.value) return
  if (!(await mayCloseEditor())) return
  if (entry.kind === 'directory') {
    const levels = path.value
    const folder = await entry.open()
    if (path.value === levels) await show([...levels, { folder }])
  } else if (isZip(entry)) {
    await openZip(entry)
  } else if (await unlocked(archive.value)) {
    opened.value = entry
  }
}

async function openZip(entry: FileEntry) {
  if (!(await unlocked(archive.value))) return
  const levels = path.value
  loading.value = true
  try {
    const zip = await ZipArchive.open(await entry.read())
    if (path.value === levels) await show([...levels, { folder: zip.root, archive: zip }])
  } catch (error) {
    const reason = error instanceof DOMException ? explainError(error) : 'The zip may be damaged.'
    problem(`Can’t open “${entry.name}”. ${reason}`)
  } finally {
    loading.value = false
  }
}

async function closeFile() {
  if (await mayCloseEditor()) opened.value = null
}

async function unlocked(zip: ZipArchive | null): Promise<boolean> {
  if (!zip?.locked) return true
  const answer = await ask({
    title: `${zip.name} has a password`,
    confirm: 'Unlock',
    input: {
      label: 'Password',
      type: 'password',
      check: async (value) => {
        try {
          return (await zip.unlock(value)) ? null : 'This password is wrong.'
        } catch (error) {
          return explainError(error)
        }
      },
    },
  })
  return answer !== null
}

// --- Locations -----------------------------------------------------------

async function restoreLocations() {
  try {
    const saved = await loadFolders()
    const folders = saved.map(({ id, handle }) => diskLocation(id, handle))
    locations.value = [...folders, ...locations.value]
  } catch {
    // Private windows may block storage. The app works, but forgets its folders.
  }
}

const diskLocation = (id: string, handle: FileSystemDirectoryHandle): Location => ({
  id,
  name: handle.name || 'Drive',
  folder: new DiskFolder(handle),
  onDisk: true,
})

async function addDiskFolder(): Promise<Location | null> {
  let handle: FileSystemDirectoryHandle
  try {
    handle = await window.showDirectoryPicker!({ id: 'web-files', mode: 'read' })
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      problem(`Can’t add this folder. ${explainError(error)}`)
    }
    return null
  }
  for (const location of locations.value) {
    if (location.folder instanceof DiskFolder && (await location.folder.handle.isSameEntry(handle))) {
      return location
    }
  }
  const location = diskLocation(crypto.randomUUID(), handle)
  locations.value = [...locations.value, location]
  await saveFolder({ id: location.id, handle }).catch(() => {})
  return location
}

async function removeLocation(location: Location) {
  const isCurrent = current.value === location
  if (isCurrent && !(await mayLeaveFor([]))) return
  const lost = [...undownloaded.value].filter((key) => key.startsWith(`${location.id}/`))
  if (lost.length) {
    const answer = await ask({
      title: `Close ${location.name}?`,
      body: 'It has edited files that you have not downloaded. Those edits will be lost.',
      confirm: 'Close and lose edits',
      danger: true,
    })
    if (answer === null) return
    undownloaded.value = without(undownloaded.value, ...lost)
  }
  locations.value = locations.value.filter((item) => item !== location)
  if (location.onDisk) await forgetFolder(location.id).catch(() => {})
  if (isCurrent) {
    current.value = null
    await show([])
  }
}

/** Opens picked files as working copies. A single file opens right away. */
async function openUploads(files: File[]) {
  if (!files.length || !(await mayLeaveFor([]))) return
  let location = locations.value.find((item) => item.id === UPLOADS)
  if (!location) {
    const folder = new MemoryFolder('Opened files')
    location = { id: UPLOADS, name: folder.name, folder, onDisk: false }
    locations.value = [...locations.value, location]
  }
  const taken = new NameSet(await location.folder.names())
  const names = files.map((file) => taken.claim(file.name))
  for (const [index, file] of files.entries()) {
    await location.folder.put(names[index]!, fileEntry(file))
  }
  await goTo(location)
  const only = files.length === 1 && entries.value.find((entry) => entry.name === names[0])
  if (only) await open(only)
}

async function openFolderCopy(files: File[]) {
  const name = files[0]?.webkitRelativePath.split('/')[0]
  if (!name) return problem('That folder is empty.')
  const folder = folderFromFiles(name, files)
  const location = { id: crypto.randomUUID(), name, folder, onDisk: false }
  locations.value = [...locations.value, location]
  await goTo(location)
}

// --- Changing files ------------------------------------------------------

function markChanged(level: Level | null) {
  if (level?.archive) changedZips.value = new Set([...changedZips.value, level.archive])
}

async function runJob(
  label: string,
  done: string,
  action: (options: JobOptions) => Promise<Failure[]>,
) {
  if (job.value) return
  const controller = new AbortController()
  const cancel = () => controller.abort()
  job.value = { label, progress: { name: '', files: 0 }, cancel }
  notice.value = null
  try {
    const failures = await action({
      signal: controller.signal,
      onProgress: (progress) => (job.value = { label, progress, cancel }),
    })
    if (failures.length) problem('Some items could not be finished.', failures)
    else notice.value = { kind: 'done', text: done }
  } catch (error) {
    if (controller.signal.aborted) problem('Stopped. Items that were already finished stay as they are.')
    else problem(explainError(error))
  } finally {
    job.value = null
    await refresh()
  }
}

async function canChange(folder: Folder | null): Promise<boolean> {
  if (!folder) return false
  try {
    if (await folder.allowChanges()) return true
    problem(`Allow changes to “${folder.name}” to do this.`)
  } catch (error) {
    problem(explainError(error))
  }
  return false
}

const count = (items: Entry[]) => (items.length === 1 ? items[0]!.name : `${items.length} items`)

async function createFolder() {
  const folder = here.value
  if (!folder) return
  const taken = new NameSet(await folder.names())
  const name = await ask({
    title: 'New folder',
    confirm: 'Create folder',
    input: {
      label: 'Name',
      check: (value) => nameProblem(value) ?? (taken.has(value) ? 'This name is already used here.' : null),
    },
  })
  if (name === null || !(await canChange(folder))) return
  const level = container.value
  await runJob('Creating folder', `Created ${name}.`, async () => {
    await folder.createFolder(name)
    markChanged(level)
    return []
  })
}

async function addFiles(files: File[]) {
  const folder = here.value
  if (!folder || !files.length || !(await canChange(folder))) return
  const added = files.map((file) => fileEntry(file))
  const level = container.value
  await runJob('Adding files', `Added ${count(added)}.`, (options) => {
    markChanged(level)
    return copyEntries(added, folder, options)
  })
}

async function rename(entry: Entry) {
  const folder = here.value
  if (!folder || !(await mayCloseEditor())) return
  opened.value = null
  const taken = new NameSet((await folder.names()).filter((name) => name !== entry.name))
  const name = await ask({
    title: `Rename ${entry.name}`,
    confirm: 'Rename',
    input: {
      label: 'New name',
      value: entry.name,
      check: (value) => nameProblem(value) ?? (taken.has(value) ? 'This name is already used here.' : null),
    },
  })
  if (name === null || name === entry.name) return
  if (!(await unlocked(archive.value)) || !(await canChange(folder))) return
  const edited = undownloadedIn([entry])
  const [oldKey, newKey] = [uploadKey(entry.name), uploadKey(name)]
  undownloaded.value = new Set([
    ...without(undownloaded.value, ...edited),
    ...edited.map((key) => newKey + key.slice(oldKey.length)),
  ])
  const level = container.value
  await runJob('Renaming', `Renamed to ${name}.`, (options) => {
    markChanged(level)
    return renameEntry(entry, name, folder, options)
  })
}

async function remove(items: Entry[]) {
  const folder = here.value
  if (!folder || !items.length) return
  const onDisk = folder instanceof DiskFolder
  const answer = await ask({
    title: `Delete ${count(items)}?`,
    body: onDisk
      ? 'This permanently deletes it from this PC. It does not go to the recycle bin.'
      : 'This removes it from the working copy. The original on this PC stays.',
    confirm: 'Delete',
    danger: true,
  })
  if (answer === null || !(await canChange(folder))) return
  if (opened.value && items.some((item) => item.name === opened.value?.name)) {
    editorChanged.value = false
    opened.value = null
  }
  undownloaded.value = without(undownloaded.value, ...undownloadedIn(items))
  const level = container.value
  await runJob('Deleting', `Deleted ${count(items)}.`, (options) => {
    markChanged(level)
    return deleteEntries(items, folder, options)
  })
}

/** `level` is the zip or location that `target` belongs to. */
async function transfer(action: 'copy' | 'move', items: Entry[], target: Folder, level: Level) {
  const source = here.value
  if (!source || !(await mayCloseEditor()) || !(await unlocked(archive.value))) return
  if (!(await canChange(target)) || (action === 'move' && !(await canChange(source)))) return
  opened.value = null
  const place = `“${target.name}”`
  if (action === 'move') {
    await runJob('Moving', `Moved ${count(items)} to ${place}.`, (options) => {
      markChanged(level)
      return moveEntries(items, source, target, options)
    })
  } else {
    await runJob('Copying', `Copied ${count(items)} to ${place}.`, (options) => {
      markChanged(level)
      return copyEntries(items, target, options)
    })
  }
}

/** Unpacks a zip into a new folder named after it. */
async function extract(entry: FileEntry | null, target: Folder, level: Level) {
  if (!(await unlocked(archive.value))) return
  let zip = entry ? null : archive.value
  try {
    if (entry) zip = await ZipArchive.open(await entry.read())
  } catch {
    return problem(`Can’t open “${entry?.name}”. The zip may be damaged.`)
  }
  if (!zip || !(await unlocked(zip)) || !(await canChange(target))) return
  const root = zip.root
  const folderName = zip.name.replace(/\.zip$/i, '') || 'Extracted'
  await runJob('Extracting', `Extracted to “${folderName}”.`, (options) => {
    markChanged(level)
    const folder: Entry = { kind: 'directory', name: folderName, open: async () => root }
    return copyEntries([folder], target, options)
  })
}

async function saveText(file: File) {
  const folder = here.value
  const name = opened.value?.name
  if (!folder || !name || !(await canChange(folder))) return false
  try {
    await folder.put(name, fileEntry(file))
  } catch (error) {
    problem(`Can’t save ${name}. ${explainError(error)}`)
    return false
  }
  editorChanged.value = false
  markChanged(container.value)
  if (!archive.value && !current.value?.onDisk) {
    undownloaded.value = new Set([...undownloaded.value, uploadKey(name)])
  }
  notice.value = { kind: 'done', text: `Saved ${name}.` }
  await refresh()
  // Point at the saved version, so a download or copy doesn't use the old contents.
  const saved = entries.value.find((entry) => entry.name === name)
  if (opened.value?.name === name && saved?.kind === 'file') opened.value = saved
  return true
}

/** Writes the edits back into the zip file itself, in the folder that holds it. */
async function saveZip() {
  const zip = archive.value
  if (!zip || !(await mayCloseEditor()) || !(await unlocked(zip))) return
  const index = path.value.findIndex((level) => level.archive === zip)
  const parent = path.value[index - 1]!.folder
  if (!(await canChange(parent))) return
  const outer = path.value.slice(0, index).findLast((level) => level.archive) ?? null
  const inside = path.value.slice(index + 1).map((level) => level.folder.name)
  const isUpload = !outer && !current.value?.onDisk

  await runJob('Saving zip', `Saved ${zip.name}.`, async ({ signal }) => {
    const result = await zip.toFile()
    // In memory the new zip must not depend on the old one, so build it right away.
    const isMemory = parent instanceof MemoryFolder
    await parent.put(zip.name, isMemory ? fileEntry(await result.read(signal)) : result, signal)
    changedZips.value = without(changedZips.value, zip)
    markChanged(outer)

    // The old contents point at the replaced file, so continue in the new one.
    const saved = (await parent.list()).find((item) => item.name === zip.name) as FileEntry
    const file = await saved.read()
    const fresh = await ZipArchive.open(file)
    fresh.unlockLike(zip)
    const levels: Level[] = [...path.value.slice(0, index), { folder: fresh.root, archive: fresh }]
    for (const depth of inside.keys()) {
      levels.push({ folder: fresh.root.descend(inside.slice(0, depth + 1)) })
    }
    await show(levels)
    if (isUpload) download(file)
    return []
  })
}

/** Sends items to the browser's download folder. Several items become one zip. */
async function downloadItems(items: Entry[]) {
  if (!items.length || !(await unlocked(archive.value))) return
  const only = items.length === 1 ? items[0]! : null
  const downloaded = undownloadedIn(items)
  const zipName = `${only?.name ?? here.value?.name.replace(/\.zip$/i, '') ?? 'Files'}.zip`
  await runJob('Preparing download', `Downloading ${count(items)}.`, async ({ signal }) => {
    const entry = only?.kind === 'file' ? only : zipFile(zipName, items)
    const file = await entry.read(signal)
    download(new File([file], entry.name, { type: 'application/octet-stream' }))
    undownloaded.value = without(undownloaded.value, ...downloaded)
    return []
  })
}

export const useFiles = () => ({
  locations, current, path, entries, loading, selected, opened, job, notice, editorChanged,
  here, archive, archiveChanged, container, selection, unsaved, supportsDisk,
  refresh, goTo, goUp, open, closeFile, unlocked,
  restoreLocations, addDiskFolder, removeLocation, openUploads, openFolderCopy,
  createFolder, addFiles, rename, remove, transfer, extract, saveText, saveZip, downloadItems,
})
