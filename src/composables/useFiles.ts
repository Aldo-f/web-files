import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { t } from '@/i18n'
import { ArchiveError, isArchive, MEMORY_LIMIT, openArchive } from '@/lib/archives'
import { canChoosePlace, choosePlace, download, downloadedName, type Place, writeTo } from '@/lib/download'
import type { Dropped, Pasted } from '@/lib/drop'
import { type ConvertChoices, ConvertError, convertPicture, ENDINGS } from '@/lib/convert'
import { asEdited, asSecret, type Edit, editsOf, filesIn, type FoundFile, hasSecret, isEdited, markNew, markSecret, type TrackedFile } from '@/lib/edits'
import {
  AccessLostError,
  ChangedError,
  DiskFolder,
  DiskGoneError,
  fileEntry,
  SourceError,
  folderFromFiles,
  MemoryFolder,
  type Entry,
  type FileEntry,
  type Folder,
  versionOf,
  loadDetails,
} from '@/lib/folders'
import { fitsInMemory, hold, holdFile, markHeld } from '@/lib/hold'
import { endingChange, extensionOf, formatSize, nameProblem, NameSet, safeName, splitName, withEnding as withNameEnding, withEnding } from '@/lib/names'
import { JobProgress, NO_PROGRESS, type JobState } from '@/lib/jobProgress'
import {
  copyEntries,
  deleteEntries,
  explainError,
  forParts,
  isDiskFull,
  leftBehind,
  makeNew,
  moveEntries,
  renameEntry,
  StoppedError,
  type Failure,
  type JobOptions,
  type Placed,
} from '@/lib/operations'
import { isSame, NoPictureError, removePictureDetails } from '@/lib/pictureDetails'
import { renameEntries, type NewName } from '@/lib/renameSeveral'
import { isMissingPart } from '@/lib/parts'
import { passwordForms } from '@/lib/passwords'
import { choosePdfPassword, inheritLock, lostPassword, passwordOutcome, unlocked as unlockedPdf, type Protect } from './usePdfPassword'
import type { FoundCopy } from '@/lib/duplicates'
import { formatChecksumList } from '@/lib/checksumList'
import { copyMissing, listChecksums, type ComparedFile } from '@/lib/compare'
import { combine, isPdf, PdfError, type MissingPages, type PageSize, type Turned } from '@/lib/pdf'
import type { SavedPicture } from '@/lib/pdfPictures'
import { findRisks, leaveOut, type RiskReport } from '@/lib/risk'
import type { Level, SearchResult } from '@/lib/search'
import { findLeftovers, type Leftover, removeLeftovers } from '@/lib/leftovers'
import { restoreItems, splitByOrigin } from '@/lib/restore'
import {
  deletableIn, DiskTrash, emptyTrash, isTrashName, MemoryTrash, tidyTrash, TRASH, trashPlaceOf, withoutOrigin,
  type TrashPlace,
} from '@/lib/trash'
import { spotOf, undoCreate, undoCreateFile, undoDelete, undoTogether, undoMove, undoRename, type Spot, type Undo } from '@/lib/undo'
import { forgetFolder, loadFolders, saveFolder } from '@/lib/storage'
import { withoutSystemFiles } from '@/lib/systemFiles'
import { readable, ZipArchive, zipFile } from '@/lib/zip'
import { cutInPieces, findPieces, freeForPieces, pieceInName, pieceName, splitZip } from '@/lib/zipParts'
import { type CheckOptions, useDialogs, type ZipChoices } from './useDialogs'

export interface Location {
  id: string
  /** Different for each location. A folder on disk can have another name itself. */
  name: string
  folder: Folder
  onDisk: boolean
}

export type { Level }

export interface Notice {
  kind: 'done' | 'problem'
  text: string
  failures?: Failure[]
  action?: Action
  otherAction?: Action
  /** What its Undo button takes back. */
  undoes?: Step
}

/** An action that can be taken back. */
export interface Step {
  /** What Undo would do, in words. */
  label(): string
  undo: Undo
  /** The zips and locations where it was. Without them, there is nothing to put the items back in. */
  places: (ZipArchive | Location | null)[]
  /** The edits in what was deleted. Some can be downloaded by now. */
  edits: Edit[]
  doing: () => string
  done: () => (placed: Placed[], newNames: string[]) => string
  /** Added to a message when something failed. */
  note?(): string | undefined
}

/** Why the open folder can't be shown. */
interface ListProblem {
  kind: 'permission' | 'missing' | 'other'
  /** The folder that can't be read. */
  name: string
  cause: unknown
  /** True for the added folder itself, and false when only a folder in it can't be read. */
  isWholeLocation: boolean
}

interface Action {
  label: string
  run(): void
}

/** What a message offers after a job. All are asked afterwards, when the result is known. */
interface Offer {
  /** The next step, when everything is done. */
  done?(): Action | undefined
  /** The new items in the open folder. */
  made?(): string[]
  undo?(): Action | undefined
  /** For what failed. */
  failed?(failures: Failure[]): Action | undefined
  /** Replaces the text for when not everything is done. */
  problem?(): string | undefined
  /** Added to that text. */
  note?(): string | undefined
  undoes?: Step
  /** Something on this PC is changed, also when a working copy is open. */
  onDisk?: boolean
}

const UPLOADS = 'uploads'

const { ask, question } = useDialogs()

const locations = shallowRef<Location[]>([])
const current = shallowRef<Location | null>(null)
const path = shallowRef<Level[]>([])
const entries = shallowRef<Entry[]>([])
/** Shown in place of the list, which would look as if the files are gone. */
const listProblem = shallowRef<ListProblem | null>(null)
const loading = ref(false)
/** The list already shows, but not yet the size and date of every file. */
const loadingDetails = ref(false)
const selected = ref(new Set<string>())
/** New items, which the list scrolls to. */
const arrived = shallowRef<string[]>([])
const opened = shallowRef<FileEntry | null>(null)
interface Job {
  label: string
  progress: JobState
  cancel(): void
  /** Most jobs are done sooner than a message can be read. */
  isShown: boolean
  /** The files are on a drive, which has to stay connected. */
  onDisk: boolean
}

/** The job that changes something. The others wait for it. */
const running = shallowRef<Job | null>(null)
/** Archives that are being read, once that takes a while. */
const readings = shallowRef<Job[]>([])
const job = computed(() => running.value ?? readings.value[0] ?? null)
const notice = shallowRef<Notice | null>(null)
const MAX_STEPS = 20
/** What can be undone, with the last action at the end. */
const steps = shallowRef<readonly Step[]>([])
const lastStep = computed(() => steps.value.at(-1) ?? null)
/** Text typed in the editor that has not been saved yet. */
const editorChanged = ref(false)
/** Saves what is open in the editor. The pane sets this, because it knows the editor. */
const saveOpened = shallowRef<() => Promise<boolean>>(async () => false)
/** Makes a file of what is open in the editor, without saving it. Also set by the pane. */
const makeOpened = shallowRef<() => Promise<File | null>>(async () => null)
/** Zips with edits that are not written back yet. */
const changedZips = shallowRef<ReadonlySet<ZipArchive>>(new Set())
/** Suspicious files in the opened archive. */
const NO_RISKS: RiskReport = { findings: [], checkedOnly: null }
const archiveRisks = shallowRef(NO_RISKS)
/** The paths of system files in the opened archive, which extracting leaves out. */
const systemFiles = shallowRef<string[]>([])
/** Files in the open folder that were never written completely. */
const incomplete = shallowRef<Leftover[]>([])
/** How many items in the open folder have a name that the browser can't read. */
const unnamed = shallowRef(0)
/** Changed files in each working copy that have not been downloaded yet. */
const undownloaded = shallowRef<ReadonlyMap<Location, FoundFile[]>>(new Map())
/**
 * Files given to the browser with changes that only exist here. A page can't see whether the
 * browser saved or blocked them, so the person has to say that they arrived.
 */
const sent = shallowRef<{ name: string; edits: Edit[]; note?: string }[]>([])

/** What the pane shows of a file on disk, to notice when another program saves it. */
const shownVersion = shallowRef<{ entry: FileEntry; version: string } | null>(null)
/** The version of the file on disk that a zip was opened from. */
const zipVersions = new WeakMap<ZipArchive, string>()

const here = computed(() => path.value.at(-1)?.folder ?? null)
const archive = computed(() => path.value.findLast((level) => level.archive)?.archive ?? null)
/** The archive whose password a new zip made here gets. An archive without one can be inside another. */
const passwordSource = computed(
  () => path.value.findLast((level) => level.archive?.hasPassword)?.archive ?? null,
)
/** What is in the open folder is protected by a password, also when that is of an archive around it. */
const isSecretHere = computed(() => path.value.some(({ archive: zip }) => zip?.isBehindPassword))
/** What is made from these files here may not be kept without a password either. */
const isSecretFrom = (sources: TrackedFile[]) => isSecretHere.value || sources.some((file) => file.secret)
const archiveChanged = computed(() => !!archive.value && changedZips.value.has(archive.value))
const selection = computed(() => entries.value.filter((entry) => selected.value.has(entry.name)))
const unsaved = computed(
  () => editorChanged.value || changedZips.value.size > 0 || undownloaded.value.size > 0,
)
/** Leaves out what was saved again or deleted since: an answer can't settle that. */
const unconfirmed = computed(() => {
  const waiting = new Set([...undownloaded.value.values()].flat().flatMap(({ file }) => editsOf(file)))
  return sent.value.filter(({ edits }) => edits.some((edit) => waiting.has(edit)))
})
const editedIn = (location: Location | null) =>
  (location && undownloaded.value.get(location)?.filter(({ file }) => isEdited(file))) ?? []
/** Names in the open folder that are edited, or that have something edited inside. */
const editedHere = computed(() => {
  if (archive.value) return new Set<string>()
  const folders = path.value.slice(1).map((level) => level.folder.name)
  const below = editedIn(current.value).filter((found) => folders.every((name, index) => found.path[index] === name))
  return new Set(below.map((found) => found.path[folders.length] ?? found.file.name))
})
/** Names of the downloads to ask about. */
const downloadsToCheck = computed(() => [...new Set(unconfirmed.value.map(({ name }) => name))])
const downloadNotes = computed(() => [...new Set(unconfirmed.value.flatMap(({ note }) => note || []))])
/** Where the open folder is in the deleted files. */
const trashPlace = computed(() => trashPlaceOf(path.value.map(({ folder }) => folder)))
const inTrash = computed(() => !!trashPlace.value)
/** The folder that holds all deletions is open. */
const atTrashTop = computed(() => trashPlace.value?.inside.length === 0)
/** Another program changed the open file, so the pane shows old contents. */
const openedIsOutdated = computed(() => {
  const entry = opened.value
  if (!entry?.version) return false
  const listed = entries.value.find((item) => item.name === entry.name)
  if (listed === entry || listed?.kind !== 'file' || listed.size === null) return false
  return listedVersion(listed) !== versionShown(entry)
})
const supportsDisk = 'showDirectoryPicker' in window

/** The part of the path that belongs to one zip, upload or disk folder. */
const containerOf = (levels: Level[]): Level | null =>
  levels.findLast((level) => level.archive) ?? levels[0] ?? null
const container = computed(() => containerOf(path.value))
/** The archive or location that the open archive is in. */
const outerContainer = computed(() =>
  containerOf(path.value.slice(0, Math.max(0, path.value.findLastIndex((level) => level.archive)))),
)

const listedVersion = ({ size, modified }: FileEntry) =>
  versionOf({ size: size ?? -1, lastModified: modified?.getTime() ?? 0 })

const versionShown = (entry: FileEntry) =>
  shownVersion.value?.entry === entry ? shownVersion.value.version : listedVersion(entry)

/** Tells which contents of the open file the pane shows. */
function showsContents(entry: FileEntry, file: File) {
  if (entry === opened.value) shownVersion.value = { entry, version: versionOf(file) }
}

const without = <T>(set: ReadonlySet<T>, ...items: T[]) =>
  new Set([...set].filter((item) => !items.includes(item)))

function problem(text: string, failures?: Failure[]) {
  notice.value = { kind: 'problem', text, failures }
}

/** Reloading asks first when there is unsaved work. */
const reloadAction = () => ({ label: t.value.reload, run: () => location.reload() })

function offerReload() {
  notice.value = { kind: 'problem', text: t.value.errors.missingPart, action: reloadAction() }
}

const isWorkingCopy = () => !archive.value && !current.value?.onDisk

/** Looks again which changes only exist here. Closing the tab can't wait for this, so it is kept. */
async function findUndownloaded() {
  const found = new Map<Location, FoundFile[]>()
  for (const location of locations.value) {
    if (location.onDisk) continue
    const changed = (await filesIn(await location.folder.list())).filter(({ file }) => editsOf(file).length)
    if (changed.length) found.set(location, changed)
  }
  undownloaded.value = found
}

const editsIn = async (items: Entry[]) => (await filesIn(items)).flatMap(({ file }) => editsOf(file))

/** Everything that exists only here, except the edits in the zip that is being saved. */
async function onlyHere(saving?: ZipArchive) {
  const zips = [...changedZips.value].filter((zip) => zip !== saving)
  const inZips = await Promise.all(zips.map(async (zip) => filesIn(await zip.root.list())))
  return [...undownloaded.value.values(), ...inZips].flat().map(({ file }) => file)
}

/** Lets the person choose where to save, when the browser can do that. */
async function chooseFor(file: File, signal?: AbortSignal, saving?: ZipArchive): Promise<{ file: File; place: Place }> {
  // Picking an original replaces it, and work in this tab may still read from that original.
  // A normal download doesn't replace a file by itself, so it is the way out.
  const isSafe = await hold(await onlyHere(saving), signal)
  if (!isSafe || !canChoosePlace(file)) return { file, place: null }
  const ready = await holdFile(file)
  signal?.throwIfAborted()
  // The dialog only opens shortly after a click, and preparing the file can take longer.
  if (navigator.userActivation?.isActive === false) {
    const answer = await ask({ title: t.value.readyToSave(file.name), confirm: t.value.chooseWhere })
    if (answer === null) return { file: ready, place: 'cancelled' }
  }
  return { file: ready, place: await choosePlace(file.name) }
}

const withNote = (text: string, note?: string) => (note ? `${text} ${note}` : text)

/**
 * Saves the file in the chosen place, or else gives it to the browser as a download. `note` is
 * something to know about the file, and is told together with the result. Returns false when that
 * failed, after showing why.
 */
async function deliver(
  file: File,
  place: Exclude<Place, 'cancelled'>,
  edits: Edit[],
  { what, note, downloadAsZip }: {
    what: string
    note?: string
    /** Offered when the browser would change the name. */
    downloadAsZip?: () => void
  },
  signal?: AbortSignal,
) {
  try {
    if (place && (await writeTo(place, file, signal))) {
      for (const edit of edits) edit.kept = true
      notice.value = { kind: 'done', text: withNote(t.value.saved(place.name), note) }
      return true
    }
  } catch (error) {
    signal?.throwIfAborted()
    problem(t.value.cantSave(file.name, explainError(error)))
    return false
  }
  download(file)
  const name = downloadedName(file.name)
  if (edits.length) sent.value = [...sent.value, { name, edits, note }]
  if (name !== file.name && downloadAsZip) {
    const action = { label: t.value.downloadAsZip, run: downloadAsZip }
    notice.value = { kind: 'done', text: withNote(t.value.losesDot(name), note), action }
  } else if (!edits.length) notice.value = { kind: 'done', text: withNote(t.value.downloading(what), note) }
  return true
}

/** Only these versions are safe. What was changed after the download still counts. */
async function confirmDownloads() {
  for (const edit of unconfirmed.value.flatMap(({ edits }) => edits)) edit.kept = true
  sent.value = []
  await findUndownloaded()
}

function denyDownloads() {
  sent.value = []
  problem(supportsDisk ? t.value.downloadBlockedUseFolder : t.value.downloadBlocked)
}

/** Remembers the files that the action puts in a working copy. Changes in a zip belong to that zip. */
const track = <T>(folder: Folder, level: Level | null, mark: 'edited' | 'moved', action: () => Promise<T>) =>
  folder instanceof MemoryFolder && !level?.archive ? markNew(folder, mark, action) : action()

// --- Moving around -------------------------------------------------------

let listing = 0

/** More files than this show before their sizes and dates are read, because that can take many seconds. */
const LARGE_FOLDER = 500
/** How many files get their details first, about what the list shows, and how many together after that. */
const FIRST_DETAILS = 300
const DETAILS_TOGETHER = 200

const isUnread = (entry: Entry) => entry.kind === 'file' && !!entry.load
const isSameFile = (some: Entry, other: Entry) =>
  some.kind === 'file' && other.kind === 'file' && listedVersion(some) === listedVersion(other)

/** Reads the details in the order of the list. Returns false when the list isn't wanted any more. */
async function readDetails(list: Entry[], request: number, onFirst?: () => void): Promise<boolean> {
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare
  const unread = list.filter(isUnread).sort((a, b) => byName(a.name, b.name))
  await loadDetails(unread.slice(0, FIRST_DETAILS))
  if (request === listing) onFirst?.()
  for (let from = FIRST_DETAILS; from < unread.length && request === listing; from += DETAILS_TOGETHER) {
    await loadDetails(unread.slice(from, from + DETAILS_TOGETHER))
  }
  return request === listing
}

/** Fills in the sizes and dates of a large folder that already shows. */
async function completeList(folder: DiskFolder, list: Entry[], request: number) {
  loadingDetails.value = true
  if (!(await readDetails(list, request, () => (entries.value = [...list])))) return
  entries.value = [...list]
  loadingDetails.value = false
  const found = await findLeftovers(folder, list)
  if (request === listing) incomplete.value = found
}

/**
 * Looks for changes in a large folder that is already open, while the list stays as it is. An
 * unchanged file keeps its entry.
 */
async function checkList(folder: DiskFolder, list: Entry[], request: number) {
  const known = new Map(entries.value.map((entry) => [entry.name, entry]))
  const merge = () =>
    list.map((entry) => {
      const old = known.get(entry.name)
      return old?.kind === entry.kind && (entry.kind === 'directory' || isUnread(entry) || isSameFile(entry, old)) ? old : entry
    })
  const show = (merged: Entry[]) => {
    const isChanged = merged.length !== entries.value.length || merged.some((entry) => known.get(entry.name) !== entry)
    if (isChanged) entries.value = merged
  }
  const added = list.filter(({ name }) => !known.has(name))
  if (added.length <= LARGE_FOLDER) await loadDetails(added)
  if (request !== listing) return
  show(merge())
  if (entries.value.some(isUnread)) return completeList(folder, entries.value, request)
  if (await readDetails(list, request)) show(merge())
}

/**
 * Reads the open folder again. After a job, everything has to be known at once. When a folder
 * `opens`, its names are enough to start with, and when the person `returns` to it, the list
 * that is still there.
 */
async function refresh(reason: 'job' | 'opens' | 'returns' = 'job') {
  const folder = here.value
  const request = ++listing
  if (!folder) {
    entries.value = []
    loadingDetails.value = false
    return
  }
  const isQuiet = reason === 'returns' && entries.value.length > LARGE_FOLDER
  loading.value = !isQuiet
  try {
    const listed = await folder.list({ onlyNames: reason !== 'job' })
    const list = await withoutOrigin(path.value.map((level) => level.folder), listed)
    const isLarge = list.filter(isUnread).length > LARGE_FOLDER
    if (!isLarge) await loadDetails(list)
    if (request !== listing) return
    if (isLarge && isQuiet && folder instanceof DiskFolder) {
      listProblem.value = null
      const names = new Set(list.map((entry) => entry.name))
      selected.value = new Set([...selected.value].filter((name) => names.has(name)))
      void checkList(folder, list, request)
      return
    }
    entries.value = list
    loadingDetails.value = false
    listProblem.value = null
    if (retryNotice && notice.value === retryNotice) notice.value = null
    unnamed.value = folder.unnamed ?? 0
    const names = new Set(list.map((entry) => entry.name))
    selected.value = new Set([...selected.value].filter((name) => names.has(name)))
    if (isLarge && folder instanceof DiskFolder) {
      void completeList(folder, list, request)
      return
    }
    const found = folder instanceof DiskFolder ? await findLeftovers(folder, list) : []
    if (request === listing) incomplete.value = found
  } catch (error) {
    if (request !== listing) return
    const found = await explainList(folder, error)
    if (request !== listing) return
    entries.value = []
    loadingDetails.value = false
    incomplete.value = []
    unnamed.value = 0
    // The same object for the same problem, so a screen reader doesn't repeat it at each visit.
    const { kind, name } = listProblem.value ?? {}
    if (found.kind !== kind || found.name !== name) listProblem.value = found
  } finally {
    if (request === listing) loading.value = false
  }
}

async function explainList(folder: Folder, error: unknown): Promise<ListProblem> {
  const onDisk = folder instanceof DiskFolder ? folder : null
  const whole = (await onDisk?.addedFolder.whyLost()) ?? null
  const cause = whole ?? (await onDisk?.whyLost()) ?? error
  const kind = cause instanceof AccessLostError ? 'permission' : cause instanceof DiskGoneError ? 'missing' : 'other'
  const location = path.value[0]?.folder
  const isWholeLocation = !!whole || folder === location
  const name = isWholeLocation ? (current.value?.name ?? folder.name) : folder.name
  return { kind, name, cause, isWholeLocation }
}

/** The message of `retry`, which goes away when the folder can be read again. */
let retryNotice: Notice | null = null

/** For a click on Refresh or Try again, which must always give an answer. */
async function retry() {
  await refresh()
  const found = listProblem.value
  if (!found) return
  problem(t.value.cantOpen(found.name, explainError(found.cause)))
  retryNotice = notice.value
}

/** The names in a folder, or null after telling why it can't be read. */
async function namesOf(folder: Folder): Promise<string[] | null> {
  try {
    return await folder.names()
  } catch (error) {
    const { name, cause } = await explainList(folder, error)
    if (folder === here.value) await refresh()
    problem(t.value.cantOpen(name, explainError(cause)))
    return null
  }
}

/** Asks for access again. Must run soon after a click. */
async function allowAccess() {
  const folder = path.value[0]?.folder
  if (!(folder instanceof DiskFolder)) return
  await folder.handle.requestPermission({ mode: 'read' }).catch(() => {})
  await refresh()
  if (listProblem.value?.kind === 'permission') problem(t.value.allowOpen(folder.name))
}

/** Zips with unsaved edits that close when going to this path. */
const changedZipsLeftBy = (levels: Level[]) =>
  path.value
    .filter((level) => !levels.includes(level))
    .flatMap((level) => level.archive ?? [])
    .filter((zip) => changedZips.value.has(zip))

const placeOf = (level: Level | null) => level?.archive ?? locations.value.find(({ folder }) => folder === level?.folder) ?? null

/** Only for what really happened: a job can stop halfway or fail. */
function remember(step: Step) {
  if (step.undo.left()) steps.value = [...steps.value, step].slice(-MAX_STEPS)
}

/** Goes out of what is about to move or disappear. Returns false when the person wants to stay. */
async function leaveFor({ at, names }: Undo): Promise<boolean> {
  const levels = path.value
  const root = levels.findIndex(({ folder }) => folder === at.level.folder)
  const index = root + at.names.length
  const isInside = root >= 0 && at.names.every((name, place) => levels[root + 1 + place]?.folder.name === name)
  if (!isInside || index >= levels.length) return true
  const changing = new Set(names())
  const inner = levels[index + 1]
  if (inner) {
    if (!changing.has(inner.folder.name)) return true
    await goUp(index)
    return path.value.length === index + 1
  }
  return !opened.value || !changing.has(opened.value.name) || mayCloseEditor()
}

/** Takes back one action. What fails can be tried again from the message. */
async function undoStep(step: Step) {
  const { undo } = step
  if (!(await leaveFor(undo))) return
  for (const { level } of undo.spots) if (!(await canChange(level.folder))) return
  const before = undo.left()
  const open = opened.value
  let newName = undo.names().includes(open?.name ?? '') ? open?.name : undefined
  const others = steps.value.filter((other) => other !== step)
  steps.value = others
  const run = (options: JobOptions) => {
    for (const { level } of undo.spots) markChanged(level)
    const onDone = (placed: Placed) => {
      if (placed.from === newName) newName = placed.to
      options.onDone?.(placed)
    }
    return undo.run({ ...options, onDone })
  }
  await runJob(step.doing(), step.done(), run, {
    undoes: step,
    undo: () => (undo.left() ? { label: t.value.undo, run: () => undoStep(step) } : undefined),
    note: step.note,
  })
  // One that can't go on may not block the actions before it.
  const left = undo.left()
  if (left && left < before) remember(step)
  if (newName && here.value) reopen(here.value, open, [newName])
}

/** Takes back the last action. Returns whether there was one. */
function undoLast(): boolean {
  const step = lastStep.value
  if (!step || job.value) return false
  undoStep(step)
  return true
}

/** For something that is closed. */
function forgetUndo(place: ZipArchive | Location) {
  steps.value = steps.value.filter(({ places }) => !places.includes(place))
  if (notice.value?.undoes?.places.includes(place)) notice.value = null
}

/** Takes away an error about something else than what opens now. Names of failed items and buttons stay. */
function forgetError() {
  const { kind, failures, action, otherAction } = notice.value ?? {}
  if (kind === 'problem' && !failures && !action && !otherAction) notice.value = null
}

async function show(levels: Level[]) {
  forgetError()
  opening?.stop()
  const left = changedZipsLeftBy(levels)
  changedZips.value = without(changedZips.value, ...left)
  for (const level of path.value) if (level.archive && !levels.includes(level)) forgetUndo(level.archive)
  path.value = levels
  entries.value = []
  listProblem.value = null
  incomplete.value = []
  unnamed.value = 0
  selected.value = new Set()
  opened.value = null
  await refresh('opens')
}

// The only place that forgets typed text, so it stays marked until its file is really closed.
watch(opened, () => (editorChanged.value = false), { flush: 'sync' })

// Checks again after unlocking, because the contents could not be read before, and when a job
// in the archive is done. That also happens in a subfolder, so it always looks at the whole.
watch(
  () => [archive.value, archive.value?.locked, entries.value] as const,
  async ([zip, locked], [zipBefore], onCleanup) => {
    let stopped = false
    onCleanup(() => (stopped = true))
    if (zip !== zipBefore) {
      archiveRisks.value = NO_RISKS
      systemFiles.value = []
    }
    if (!zip) return
    const { leftOut } = await withoutSystemFiles(await zip.root.list())
    if (!stopped) systemFiles.value = leftOut
    const report = await findRisks(await zip.root.list(), !locked).catch(() => NO_RISKS)
    if (!stopped) archiveRisks.value = report
  },
)

const isOpenIn = (items: Entry[]) => items.some(({ name }) => name === opened.value?.name)

/** Only asks. The text stays until its file is really closed, because the action can still stop. */
async function mayCloseEditor(): Promise<boolean> {
  if (!editorChanged.value) return true
  const answer = await ask({
    title: t.value.discardTitle(opened.value?.name ?? ''),
    body: t.value.discardText,
    confirm: t.value.discard,
    cancel: t.value.keepEditing,
    danger: true,
  })
  return answer !== null
}

/** Asks only when this file is one of the items, because the others keep it as it is. */
const mayUse = async (items: Entry[]) => !isOpenIn(items) || mayCloseEditor()

/** The new file has the saved contents, so don't go on showing the text that isn't in it. */
function closeDiscarded(items: Entry[]) {
  if (editorChanged.value && isOpenIn(items)) opened.value = null
}

/** Asks before leaving a zip whose edits would be lost. `levels` is the new path. */
async function mayLeaveFor(levels: Level[]): Promise<boolean> {
  if (!(await mayCloseEditor())) return false
  const left = changedZipsLeftBy(levels)
  if (!left.length) return true
  const answer = await ask({
    title: t.value.discardTitle(left.map((zip) => zip.name).join(', ')),
    body: t.value.discardZip,
    confirm: t.value.discard,
    cancel: t.value.keepEditing,
    danger: true,
  })
  return answer !== null
}

const hasUnsaved = () => editorChanged.value || changedZipsLeftBy([]).length > 0

/** `isAgreed` when the person already chose to lose what is not saved. */
async function goTo(location: Location, isAgreed = false) {
  if (!isAgreed && !(await mayLeaveFor([]))) return
  if (location.folder instanceof DiskFolder) {
    const handle = location.folder.handle
    const options = { mode: 'read' } as const
    let refused = ''
    try {
      const granted =
        (await handle.queryPermission(options)) === 'granted' ||
        (await handle.requestPermission(options)) === 'granted'
      if (!granted) refused = t.value.allowOpen(location.name)
    } catch (error) {
      refused = t.value.cantOpen(location.name, explainError(error))
    }
    // Leaving would lose these edits for nothing. Otherwise the list shows what to do about it.
    if (refused && changedZipsLeftBy([]).length) return problem(refused)
  }
  current.value = location
  await show([{ folder: location.folder }])
}

/** The start screen, without closing any location. */
async function goToStart() {
  if (!(await mayLeaveFor([]))) return
  current.value = null
  await show([])
}

async function goUp(index: number) {
  const levels = path.value.slice(0, index + 1)
  if (levels.length < path.value.length && (await mayLeaveFor(levels))) await show(levels)
}

async function open(entry: Entry, asArchive = isArchive(entry)) {
  if (entry === opened.value && !asArchive) return
  // Refreshing the list makes new entries, but this is still the file with the typed text.
  if (editorChanged.value && isOpenIn([entry])) return
  const isAgreed = editorChanged.value
  if (!(await mayCloseEditor())) return
  if (entry.kind === 'directory') {
    const levels = path.value
    const folder = await entry.open()
    if (path.value === levels) await show([...levels, { folder }])
  } else if (asArchive) {
    await openZip(entry, isAgreed)
  } else if (await unlocked(archive.value)) {
    opening?.stop()
    forgetError()
    // Limits depend on its size.
    if (entry.load) await entry.load()
    opened.value = entry
  }
}

/** Milliseconds. Most archives open faster, and then a message would only flash. */
const SHOWN_AFTER = 400

class StoppedByPersonError extends Error {}

/**
 * Shows that something is being read when that takes a while, with a button to stop. `unwanted`
 * ends it without a message.
 */
async function whileReading<T>(
  label: string,
  read: (signal: AbortSignal) => Promise<T>,
  unwanted?: AbortSignal,
): Promise<T> {
  const controller = new AbortController()
  const { signal } = controller
  const cancel = () => controller.abort(new StoppedByPersonError())
  unwanted?.addEventListener('abort', () => controller.abort(unwanted.reason))
  const shown = { label, progress: NO_PROGRESS, cancel, isShown: true, onDisk: false }
  const timer = setTimeout(() => (readings.value = [...readings.value, shown]), SHOWN_AFTER)
  // Not every step can be stopped, but waiting for it can.
  const stopped = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason))
  })
  try {
    return await Promise.race([read(signal), stopped])
  } finally {
    clearTimeout(timer)
    readings.value = readings.value.filter((item) => item !== shown)
  }
}

interface ReadOptions {
  label: string
  /** Checked before asking for the password. */
  isWanted?(): boolean
  /** Ends it without a message. */
  unwanted?: AbortSignal
}

/**
 * Opens an archive, asking for a password when its contents can't be listed without one. That
 * takes a moment, so it only asks when the archive is still wanted by then.
 */
async function readArchive(
  entry: TrackedFile,
  { label, isWanted, unwanted }: ReadOptions,
): Promise<ZipArchive | null> {
  const isSecret = !!entry.secret || isSecretHere.value
  const fail = async (error: unknown) => {
    if (unwanted?.aborted) return null
    // The message of a job that is still running would take the place of this one.
    await lastJob
    if (error instanceof StoppedByPersonError) {
      problem(t.value.readingStopped)
      return null
    }
    if (isMissingPart(error)) {
      offerReload()
      return null
    }
    const reason =
      error instanceof ArchiveError
        ? {
            damaged: t.value.zipDamaged,
            split: pieceInName(entry.name) ? t.value.joinFirst : t.value.splitArchive(error.part.number),
            webPage: t.value.webPageArchive,
            large: `${t.value.archiveLarge(formatSize(MEMORY_LIMIT))} ${t.value.use7Zip}`,
            password: t.value.wrongPassword,
            unsupported: `${t.value.methodUnsupported} ${t.value.use7Zip}`,
            unavailable: `${t.value.noWebAssembly} ${t.value.use7Zip}`,
          }[error.problem]
        : explainError(error)
    problem(t.value.cantOpen(entry.name, reason))
    return null
  }
  const read = async (signal: AbortSignal) => {
    const found = await entry.read(signal)
    const isHeld = !current.value?.onDisk && fitsInMemory(found.size)
    const file = isHeld ? await holdFile(found) : found
    const remember = (zip: ZipArchive) => {
      zip.isSecret = isSecret
      if (entry.version) zipVersions.set(zip, versionOf(found))
      return zip
    }
    try {
      const zip = await openArchive(file, entry.name, { signal })
      if (isHeld) markHeld((await filesIn(await zip.root.list())).map((item) => item.file))
      return { zip: remember(zip) }
    } catch (error) {
      if (!(error instanceof ArchiveError && error.problem === 'password')) throw error
      return { file, remember, hidesNames: error.hidesNames }
    }
  }
  try {
    const { zip, file, remember, hidesNames } = await whileReading(label, read, unwanted)
    if (zip) return zip
    if (isWanted?.() === false) return null
    let opened: ZipArchive | null = null
    let failure: unknown
    const answered = await askPassword(entry.name, async (password, options) => {
      try {
        opened = remember(await openArchive(file, entry.name, { password, hidesNames, signal: options?.signal }))
      } catch (error) {
        if (error instanceof ArchiveError && error.problem === 'password') return t.value.wrongPasswordOrDamaged
        failure = error
      }
      return null
    })
    if (!answered) return null
    return failure ? await fail(failure) : opened
  } catch (error) {
    return fail(error)
  }
}

/** What is in the original archive, but can't be shown here. */
const missingFrom = (zip: ZipArchive): Failure[] => [
  ...zip.failed.map(({ path, problem }) => ({
    name: path,
    reason: problem === 'damaged' ? t.value.fileDamaged : t.value.methodUnsupported,
  })),
  ...(zip.links ? [{ name: zip.name, reason: t.value.linksLeftOut(zip.links) }] : []),
]

/** The archive that is being opened. */
let opening: { name: string; levels: Level[]; done: Promise<void>; stop(): void } | null = null

/** A second click waits for the same archive. Opening another one ends the first. */
/** `isAgreed` when the person already chose to lose the typed text. */
async function openZip(entry: FileEntry, isAgreed: boolean) {
  if (!(await unlocked(archive.value))) return
  const levels = path.value
  if (opening?.name === entry.name && opening.levels === levels) return opening.done
  opening?.stop()
  const unwanted = new AbortController()
  const mine = { name: entry.name, levels, done: readAndShow(entry, isAgreed, unwanted.signal), stop: () => unwanted.abort() }
  opening = mine
  await mine.done.finally(() => {
    if (opening !== mine) return
    opening = null
    loading.value = false
  })
}

async function readAndShow(entry: FileEntry, isAgreed: boolean, unwanted: AbortSignal) {
  const levels = path.value
  const openedBefore = opened.value
  // Opening can take a while. Don't pull away what was opened or typed in the meantime.
  const isStillWanted = () => path.value === levels && opened.value === openedBefore && !question.value
  loading.value = true
  const zip = await readArchive(entry, { label: t.value.opening(entry.name), isWanted: isStillWanted, unwanted })
  // Something else is being opened by now.
  if (unwanted.aborted) return
  loading.value = false
  if (zip && isStillWanted() && (isAgreed || (await mayCloseEditor())) && isStillWanted()) {
    await show([...levels, { folder: zip.root, archive: zip }])
    const missing = missingFrom(zip)
    if (missing.length) problem(t.value.archiveIncomplete, missing)
  }
}

/** Goes to where a search result is, and opens it. */
async function openResult({ entry, levels }: SearchResult) {
  try {
    // Look before leaving, so nothing closes for a file that is gone.
    const names = await levels.at(-1)!.folder.names()
    if (!names.includes(entry.name)) return problem(t.value.errors.notFound)
  } catch (error) {
    return problem(explainError(error))
  }
  if (!(await mayLeaveFor(levels))) return
  await show(levels)
  const found = entries.value.find((item) => item.name === entry.name)
  if (found) await open(found)
}

/** Goes inside the open email, where its attachments work as the files in an archive. */
async function openAttachment(name?: string) {
  const mail = opened.value
  if (!mail) return
  await openZip(mail, false)
  const attachment = archive.value?.name === mail.name && entries.value.find((entry) => entry.name === name)
  if (attachment) await open(attachment)
}

async function closeFile() {
  if (await mayCloseEditor()) opened.value = null
}

async function askPassword(
  name: string,
  /** Returns what is wrong with the password, or null when it is right. */
  check: (password: string, options?: CheckOptions) => Promise<string | null>,
): Promise<boolean> {
  const answer = await ask({
    title: t.value.hasPassword(name),
    confirm: t.value.unlock,
    input: {
      label: t.value.password,
      type: 'password',
      checking: t.value.checkingPassword,
      check: async (value, options) => {
        if (!value) return t.value.enterPassword
        try {
          return await check(value, options)
        } catch (error) {
          return explainError(error)
        }
      },
    },
  })
  return answer !== null
}

const unlocked = async (zip: ZipArchive | null) =>
  !zip?.locked ||
  askPassword(zip.name, async (password, options) => {
    const result = await zip.unlock(password, options)
    if (result === 'open') return null
    const problem = result === 'wrong' ? t.value.wrongPassword : t.value.wrongPasswordOrDamaged
    return passwordForms(password).length > 1 ? `${problem} ${t.value.accentsCanFail}` : problem
  })

// --- Locations -----------------------------------------------------------

async function restoreLocations() {
  try {
    const saved = await loadFolders()
    // First those with a label, because a folder that was saved without one gives way to them.
    const labelled = new NameSet(saved.flatMap(({ label }) => label ?? []))
    const folders = saved.map(({ id, handle, label }) => {
      const name = label ?? labelled.claim(folderName(handle), true)
      return { location: diskLocation(id, handle, name), isNew: !label }
    })
    locations.value = [...folders.map(({ location }) => location), ...locations.value]
    for (const { location, isNew } of folders) if (isNew) await rememberLocation(location)
  } catch {
    // Private windows may block storage. The app works, but forgets its folders.
  }
}

const folderName = (handle: FileSystemDirectoryHandle) => handle.name || t.value.drive

const diskLocation = (id: string, handle: FileSystemDirectoryHandle, name: string): Location => {
  const shown = ref(name)
  return {
    id,
    get name() {
      return shown.value
    },
    set name(next) {
      shown.value = next
    },
    folder: new DiskFolder(handle),
    onDisk: true,
  }
}

const locationNames = (others = locations.value) => new NameSet(others.map(({ name }) => name))

/** Stores the name too. The order of saved folders is random, so a number could move to another folder. */
async function rememberLocation({ id, name, folder }: Location) {
  if (!(folder instanceof DiskFolder)) return
  const { handle } = folder
  await saveFolder(name === handle.name ? { id, handle } : { id, handle, label: name }).catch(() => {})
}

/** Changes the name in the list, and never that of the folder. */
async function labelLocation(location: Location) {
  if (!(location.folder instanceof DiskFolder)) return
  const others = locationNames(locations.value.filter((item) => item !== location))
  const ownName = folderName(location.folder.handle)
  const label = await ask({
    title: t.value.labelTitle(location.name),
    body: t.value.labelBody(ownName),
    confirm: t.value.rename,
    input: {
      label: t.value.labelName,
      value: location.name,
      check: (text) => {
        if (!text.trim()) return t.value.nameMissing
        return others.has(text.trim()) ? t.value.labelTaken : null
      },
    },
  })
  if (label === null) return
  location.name = label.trim()
  await rememberLocation(location)
}

async function pickDiskFolder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await window.showDirectoryPicker!({ id: 'web-files', mode: 'read' })
  } catch (error) {
    const reason = error instanceof DOMException ? error.name : ''
    // The person didn't refuse: that is an AbortError.
    if (reason === 'NotAllowedError') problem(t.value.foldersBlocked)
    else if (reason !== 'AbortError') problem(t.value.cantAddFolder(explainError(error)))
    return null
  }
}

async function findLocation(handle: FileSystemDirectoryHandle): Promise<Location | null> {
  for (const location of locations.value) {
    if (location.folder instanceof DiskFolder && (await location.folder.handle.isSameEntry(handle))) return location
  }
  return null
}

/** A name that someone typed stays. A name with a number belongs to the folder that is gone. */
function nameAfter(old: Location, handle: FileSystemDirectoryHandle): string {
  const oldName = old.folder.name || t.value.drive
  const isTyped = old.name !== oldName && !old.name.startsWith(`${oldName} (`)
  if (isTyped) return old.name
  return locationNames(locations.value.filter((item) => item !== old)).claim(folderName(handle), true)
}

/** Puts another folder in the place of the open one, such as after it was moved or renamed. */
async function chooseAgain() {
  const old = current.value
  const handle = old?.onDisk && (await pickDiskFolder())
  if (!handle) return
  const known = await findLocation(handle)
  if (known) return goTo(known)
  if (!(await mayLeaveFor([]))) return
  const location = diskLocation(old.id, handle, nameAfter(old, handle))
  locations.value = locations.value.map((item) => (item === old ? location : item))
  forgetUndo(old)
  await rememberLocation(location)
  await goTo(location)
}

async function addDiskFolder(): Promise<Location | null> {
  const handle = await pickDiskFolder()
  if (!handle) return null
  const known = await findLocation(handle)
  if (known) return known
  const name = locationNames().claim(folderName(handle), true)
  const location = diskLocation(crypto.randomUUID(), handle, name)
  locations.value = [...locations.value, location]
  await rememberLocation(location)
  return location
}

async function removeLocation(location: Location) {
  const isCurrent = current.value === location
  if (isCurrent && !(await mayLeaveFor([]))) return
  const deleted = steps.value
    .filter(({ places }) => places.includes(location))
    .flatMap(({ edits }) => edits.filter((edit) => !edit.kept))
  const lost = [...(undownloaded.value.get(location)?.flatMap(({ file }) => editsOf(file)) ?? []), ...deleted]
  if (lost.length) {
    const arriving = unconfirmed.value.filter(({ edits }) => edits.some((edit) => lost.includes(edit)))
    const isAllSent = lost.every((edit) => arriving.some(({ edits }) => edits.includes(edit)))
    const names = [...new Set(arriving.map(({ name }) => name))]
    const answer = await ask({
      title: t.value.closeTitle(location.name),
      body: isAllSent ? t.value.closeWhenDownloaded(names) : t.value.closeBody,
      confirm: t.value.closeConfirm,
      danger: true,
    })
    if (answer === null) return
  }
  locations.value = locations.value.filter((item) => item !== location)
  forgetUndo(location)
  await findUndownloaded()
  if (location.onDisk) await forgetFolder(location.id).catch(() => {})
  if (isCurrent) {
    current.value = null
    await show([])
  }
}

/** Opens picked or dropped items as working copies. A single item opens right away. */
/** `unreadable` is what could not be read at all. */
async function openUploads(items: Entry[], unreadable: Failure[] = []) {
  const isAgreed = hasUnsaved()
  if (items.length && !(await mayLeaveFor([]))) return
  if (items.length) await putInUploads(items, isAgreed)
  if (!unreadable.length) return
  const earlier = notice.value?.kind === 'problem' ? `${notice.value.text} ` : ''
  problem(earlier + t.value.someFailed, unreadable)
}

/** `isAgreed` when the person already chose to lose what is not saved. */
async function putInUploads(items: Entry[], isAgreed: boolean) {
  let location = locations.value.find((item) => item.id === UPLOADS)
  if (!location) {
    const folder = new MemoryFolder(() => t.value.openedFiles)
    location = {
      id: UPLOADS,
      get name() {
        return folder.name
      },
      folder,
      onDisk: false,
    }
    locations.value = [...locations.value, location]
  }
  const before = new Set(await location.folder.names())
  await copyEntries(items, location.folder)
  await goTo(location, isAgreed)
  const only = items.length === 1 && entries.value.find((entry) => !before.has(entry.name))
  if (only) await open(only)
}

/** Puts back what an earlier tab left. Their marks show later which ones are really in the list. */
async function bringBack(items: Entry[]) {
  await openUploads(items)
  await findUndownloaded()
}

/** Asks nothing, so the person has to agree first. */
async function closeAll() {
  editorChanged.value = false
  changedZips.value = new Set()
  sent.value = []
  steps.value = []
  notice.value = null
  locations.value = []
  current.value = null
  await show([])
  await findUndownloaded()
}

async function openFolderCopy(files: File[]) {
  if (!files.length) return problem(t.value.emptyPick)
  const name = files[0]!.webkitRelativePath.split('/')[0]
  if (!name) {
    // Some browsers, mostly on phones, let you pick separate files instead of a folder.
    await openUploads(files.map((file) => fileEntry(file)))
    // After opening, because that takes away older errors.
    return problem(t.value.noFolderPick)
  }
  const folder = folderFromFiles(name, files)
  const location = { id: crypto.randomUUID(), name: locationNames().claim(name, true), folder, onDisk: false }
  locations.value = [...locations.value, location]
  await goTo(location)
}

// --- Changing files ------------------------------------------------------

function markChanged(level: Level | null) {
  if (level?.archive) changedZips.value = new Set([...changedZips.value, level.archive])
}

let lastJob: Promise<void> = Promise.resolve()
let unfinishedJobs = 0

/** Runs after the job that is still running, because what someone asked for may not be skipped. */
function runJob(...options: Parameters<typeof startJob>): Promise<void> {
  const mustWait = unfinishedJobs++ > 0
  const run = lastJob.then(async () => {
    const earlier = mustWait ? notice.value : null
    await startJob(...options)
    // This message takes the place of the one before it, but a problem has to stay.
    if (earlier?.kind === 'problem') notice.value = joined(earlier, notice.value)
  })
  lastJob = run.catch(() => {}).finally(() => unfinishedJobs--)
  return run
}

const joined = (earlier: Notice, later: Notice | null): Notice => ({
  ...later,
  kind: 'problem',
  text: [earlier.text, later?.text].filter(Boolean).join(' '),
  failures: [...(earlier.failures ?? []), ...(later?.failures ?? [])],
})

/** Milliseconds, so the full bar can be seen. */
const FULL_SHOWN = 100
const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time))

async function startJob(
  label: string,
  /** A function when the name is only known afterwards, and null when something else tells the result. */
  done: string | ((placed: Placed[], newNames: string[]) => string) | null,
  action: (options: JobOptions) => Promise<Failure[]>,
  offer: Offer = {},
) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const folder = here.value
  const placed: Placed[] = []
  const newNames: string[] = []
  const withNote = (text: string) => [text, namesNote(newNames), offer.note?.()].filter(Boolean).join(' ')
  const onDisk = !!(offer.onDisk || current.value?.onDisk)
  const started: Job = { label, progress: NO_PROGRESS, cancel, isShown: false, onDisk }
  running.value = started
  const update = (changes: Partial<Job>) => (running.value = { ...(running.value ?? started), ...changes })
  const progress = new JobProgress((state) => update({ progress: state }))
  const timer = setTimeout(() => update({ isShown: true }), SHOWN_AFTER)
  notice.value = null
  try {
    const failures = await action({
      signal: controller.signal,
      onProgress: (now) => progress.report(now),
      onTotal: (total) => progress.setTotal(total),
      onBytes: (count) => progress.addBytes(count),
      onDone: (item) => placed.push(item),
      onNewName: (path) => newNames.push(path),
    })
    progress.finish(!failures.length)
    if (running.value.isShown) await pause(FULL_SHOWN)
    if (failures.length) {
      const text = withNote(offer.problem?.() ?? t.value.someFailed)
      const [action, otherAction] = [offer.failed?.(failures), offer.undo?.()]
      notice.value = { kind: 'problem', text, failures, action, otherAction }
    } else if (done) {
      const text = typeof done === 'string' ? done : done(placed, newNames)
      notice.value = { kind: 'done', text, action: offer.undo?.() ?? offer.done?.() }
    }
  } catch (error) {
    const finished = error instanceof StoppedError ? error.finished : ''
    const reason = [explainError(error), finished].filter(Boolean).join(' ')
    const text = withNote(controller.signal.aborted ? t.value.stopped : reason)
    const failures = leftBehind(error)
    const offered = failures && isDiskFull(error) ? offer.failed?.(failures) : undefined
    const action = isMissingPart(error) ? reloadAction() : offered
    notice.value = { kind: 'problem', text, failures, action, otherAction: offer.undo?.() }
  } finally {
    clearTimeout(timer)
    progress.stop()
    await findUndownloaded()
    running.value = null
    if (offer.undo?.()) notice.value = { ...notice.value!, undoes: offer.undoes }
    await refresh()
    if (notice.value?.kind === 'done' && here.value === folder) pointAt(offer.made?.() ?? [])
  }
}

/** Selects new items instead of what they were made of, so they are easy to find. */
function pointAt(names: string[]) {
  const wanted = new Set(names)
  const found = entries.value.flatMap(({ name }) => (wanted.has(name) ? name : []))
  if (!found.length) return
  arrived.value = found
  selected.value = new Set(found)
}

async function withItem(folder: Folder, name: string, run: (entry: Entry) => Promise<void>) {
  notice.value = null
  try {
    const entry = (await folder.list()).find((item) => item.name === name)
    if (entry) await run(entry)
    else problem(t.value.errors.notFound)
  } catch (error) {
    problem(explainError(error))
  }
}

/** In a working copy, nothing is on the PC until it is downloaded. */
const downloadStep = (folder: Folder, name: string): Action => ({
  label: t.value.download,
  run: () => withItem(folder, name, (entry) => (here.value === folder ? downloadItems([entry]) : sendItems([entry], name))),
})

/** What to do with a new item in the open folder. In a zip that is first saving the zip. */
function nextStep(folder: Folder, name: string): Action | undefined {
  if (isWorkingCopy()) return downloadStep(folder, name)
  if (!(folder instanceof DiskFolder)) return undefined
  const [levels, location] = [path.value, current.value]
  return {
    label: t.value.openItem,
    run: () => withItem(folder, name, (entry) => (here.value === folder ? open(entry) : showPlace(location, levels, name))),
  }
}

/** Goes to a folder, also in another location. Opens `name` in it, or selects `names`. */
async function showPlace(location: Location | null, levels: Level[], name: string | null, names: string[] = []) {
  if (location && !locations.value.includes(location)) return problem(t.value.errors.notFound)
  if (!(await mayLeaveFor(levels))) return
  current.value = location
  await show(levels)
  const found = entries.value.find((item) => item.name === name)
  if (found) await open(found)
  pointAt(names)
}

const isOpenSpot = ({ level, names }: Spot) => {
  const from = path.value.findIndex(({ folder }) => folder === level.folder)
  const inner = path.value.slice(from + 1).map(({ folder }) => folder.name)
  return from >= 0 && inner.length === names.length && inner.every((name, index) => name === names[index])
}

/** Shows where files went. `names` are the new items in that folder. */
function showStep({ level, names }: Spot, items: () => string[] = () => []): Action | undefined {
  const from = path.value.findIndex(({ folder }) => folder === level.folder)
  const start = from < 0 ? [level] : path.value.slice(0, from + 1)
  const location = from < 0 ? locations.value.find(({ folder }) => folder === level.folder) : current.value
  if (!location) return undefined
  return {
    label: t.value.showFolder,
    async run() {
      notice.value = null
      const levels = [...start]
      try {
        for (const name of names) {
          const listed = await levels.at(-1)!.folder.list({ onlyNames: true })
          const found = listed.find((entry) => entry.kind === 'directory' && entry.name === name)
          if (found?.kind !== 'directory') return problem(t.value.errors.notFound)
          levels.push({ folder: await found.open() })
        }
      } catch (error) {
        return problem(explainError(error))
      }
      await showPlace(location, levels, null, items())
    },
  }
}

const accessTo = async (folder: Folder | null): Promise<PermissionState> =>
  folder instanceof DiskFolder ? folder.root.queryPermission({ mode: 'readwrite' }) : 'granted'

/** The browser refuses without a question, for example because of a policy on this PC. */
const isBlocked = async (folder: Folder | null) => (await accessTo(folder)) === 'denied'

/** Says it before a name is typed or a question is answered for nothing. */
async function explainsBlocked(folder: Folder): Promise<boolean> {
  if (!(await isBlocked(folder))) return false
  problem(t.value.changesBlocked)
  return true
}

async function canChange(folder: Folder | null): Promise<boolean> {
  if (!folder) return false
  try {
    if (await folder.allowChanges()) return true
    problem((await isBlocked(folder)) ? t.value.changesBlocked : t.value.allowChanges(folder.name))
  } catch (error) {
    problem(explainError(error))
  }
  return false
}

const count = (items: Entry[]) => (items.length === 1 ? items[0]!.name : t.value.items(items.length))

const namesNote = (names: string[]) => (names.length ? t.value.namesChanged(names.length, names[0]!) : '')

/** Adds the new name of a single item, or how many names changed. */
const withNewNames = (text: string) => (placed: Placed[], names: string[]) => {
  const isSingle = placed.length === 1 && names.length === 1 && names[0] === placed[0]!.to
  const note = isSingle ? t.value.gotName(names[0]!) : namesNote(names)
  return note ? `${text} ${note}` : text
}

async function createFolder() {
  const folder = here.value
  if (!folder || (await explainsBlocked(folder))) return
  const names = await namesOf(folder)
  if (!names) return
  const taken = folder.nameSet(names)
  const name = await ask({
    title: t.value.newFolder,
    confirm: t.value.createFolder,
    input: {
      label: t.value.name,
      check: (value) => taken.problem(value),
    },
  })
  if (name === null || !(await canChange(folder))) return
  const level = container.value
  const at = await spotOf(folder, level)
  await runJob(t.value.creatingFolder, t.value.created(name), async () => {
    await folder.createFolder(name)
    createdFolder(at, level, name)
    return []
  })
}

function createdFolder(at: Spot, level: Level | null, name: string) {
  markChanged(level)
  remember({
    label: () => t.value.undoCreate(name),
    undo: undoCreate(at, name),
    places: [placeOf(level)],
    edits: [],
    doing: () => t.value.undoing,
    done: () => () => t.value.undoneCreate(name),
  })
}

/** While choosing where files go. Throws when it fails, because the dialog says why. */
async function createFolderIn(folder: Folder, level: Level, name: string): Promise<Folder> {
  const at = await spotOf(folder, level)
  const made = await folder.createFolder(name)
  createdFolder(at, level, name)
  // It can be made in the folder behind the dialog.
  await refresh()
  return made
}

/** Adds a file that didn't exist yet, such as a screenshot, under a free name. */
async function addNew(file: File, opens: boolean) {
  const folder = here.value
  if (!folder) return openUploads([asEdited(fileEntry(file))])
  if ((await explainsBlocked(folder)) || !(await canChange(folder))) return
  const level = container.value
  const before = opened.value
  const entry = isWorkingCopy() ? asEdited(fileEntry(file)) : fileEntry(file)
  let made = ''
  const step: Step = {
    label: () => t.value.undoCreateFile(made),
    undo: undoCreateFile(await spotOf(folder, level), () => made, file),
    places: [placeOf(level)],
    edits: [],
    doing: () => t.value.undoing,
    done: () => () => t.value.undoneCreate(made),
  }
  const run = async ({ signal }: JobOptions) => {
    made = await makeNew(file.name, folder.nameSet(await folder.names()), (free) => folder.createFile(free, entry, signal))
    markChanged(level)
    return []
  }
  await runJob(t.value.addingFiles, () => t.value.created(made), run, {
    undoes: step,
    undo: () => (step.undo.left() ? { label: t.value.undo, run: () => undoStep(step) } : undefined),
  })
  remember(step)
  if (!opens || !made || here.value !== folder || editorChanged.value || opened.value?.name !== before?.name) return
  const found = entries.value.find((item) => item.name === made)
  if (found) await open(found)
}

async function createText() {
  const folder = here.value
  if (!folder || (await explainsBlocked(folder))) return
  const names = await namesOf(folder)
  if (!names) return
  const taken = folder.nameSet(names)
  const withType = (name: string) => (!name.trim() || extensionOf(name) ? name : `${name.trim()}.txt`)
  const name = await ask({
    title: t.value.newText,
    body: t.value.newTextBody,
    confirm: t.value.createText,
    input: { label: t.value.name, check: (value) => taken.problem(withType(value)) },
  })
  if (name !== null) await addNew(new File([], withType(name)), true)
}

/** Adds what was pasted. Text opens, because it often still needs a change. */
async function addPasted(pasted: Pasted) {
  if (pasted.kind === 'files') return addDropped(pasted.read)
  const time = new Date().toLocaleString('sv').replace(/:/g, '.')
  if (pasted.kind === 'text') return addNew(new File([pasted.text], `${t.value.pastedText} ${time}.txt`), true)
  const { file } = pasted
  const ending = file.type === 'image/png' ? 'png' : extensionOf(file.name)
  return addNew(new File([file], `${t.value.screenshot} ${time}.${ending}`, { type: file.type }), false)
}

async function addEntries(added: Entry[]) {
  if (added.length) await addTo(here.value, async () => ({ entries: added, failures: [] }))
}

/** Adds what was dropped to the folder that is open now, also when reading it takes a while. */
async function addDropped(read: (options: JobOptions) => Promise<Dropped>) {
  if (here.value) return addTo(here.value, read)
  let dropped: Dropped | undefined
  await runJob(t.value.addingFiles, null, async (options) => {
    dropped = await read(options)
    return []
  })
  if (dropped) await openUploads(dropped.entries, dropped.failures)
}

async function addTo(folder: Folder | null, read: (options: JobOptions) => Promise<Dropped>) {
  const level = container.value
  if (!(await canChange(folder))) return
  let added: Entry[] = []
  const done = (...result: [Placed[], string[]]) => withNewNames(t.value.added(count(added)))(...result)
  await runJob(t.value.addingFiles, done, async (options) => {
    const { entries, failures } = await read(options)
    added = entries
    if (added.length) markChanged(level)
    return [...failures, ...(await copyEntries(added, folder!, options))]
  })
}

const renameStep = (what: string, at: Spot, renamed: Pick<Placed, 'from' | 'to'>[]): Step => ({
  label: () => t.value.undoRename(what),
  undo: undoRename(at, renamed),
  places: [placeOf(at.level)],
  edits: [],
  doing: () => t.value.renaming,
  done: () => withNewNames(t.value.undoneRename(what)),
})

/** Shows the file again that was open before it got one of these names. */
function reopen(folder: Folder, before: FileEntry | null, names: string[]) {
  if (!before || here.value !== folder || opened.value !== before) return
  const found = entries.value.findLast((item) => names.includes(item.name))
  opened.value = found?.kind === 'file' ? { ...found } : null
}

/** Many people don't see file types on their own PC, so they don't know what is lost. */
function endingNote(before: string, after: string) {
  const change = endingChange(before, after)
  if (!change) return null
  const { from, to, kept } = change
  return { text: to ? t.value.typeChanged(from, to) : t.value.typeMissing(from), label: t.value.keepType(from), value: kept }
}

async function rename(entry: Entry) {
  const folder = here.value
  if (!folder || (await explainsBlocked(folder))) return
  const names = await namesOf(folder)
  if (!names) return
  const taken = folder.nameSet(names.filter((name) => name !== entry.name))
  const name = await ask({
    title: t.value.renameTitle(entry.name),
    confirm: t.value.rename,
    input: {
      label: t.value.newName,
      value: entry.name,
      check: (value) => taken.problem(value),
      note: (value) => (entry.kind === 'file' ? endingNote(entry.name, value) : null),
    },
  })
  if (name === null || name === entry.name) return
  const before = opened.value
  const isOpen = before?.name === entry.name
  if (isOpen && !(await mayCloseEditor())) return
  if (!(await unlocked(archive.value)) || !(await canChange(folder))) return
  const level = container.value
  const at = await spotOf(folder, level)
  await runJob(t.value.renaming, t.value.renamed(name), async (options) => {
    markChanged(level)
    const failures = await track(folder, level, 'moved', () => renameEntry(entry, name, folder, options))
    if (!failures.length) remember(renameStep(entry.name, at, [{ from: entry.name, to: name }]))
    return failures
  })
  // Its text was given up, also when renaming fails.
  if (isOpen) reopen(folder, before, [name, entry.name])
}

/** The dialog already checked the names. */
async function renameSeveral(changes: NewName[]) {
  const folder = here.value
  const before = opened.value
  const openOne = changes.find(({ entry }) => entry.name === before?.name)
  if (!folder || (openOne && !(await mayCloseEditor()))) return
  if (!(await unlocked(archive.value)) || !(await canChange(folder))) return
  const level = container.value
  const at = await spotOf(folder, level)
  const renamed: Placed[] = []
  // Another file can have the old name by now.
  let newName = openOne?.entry.name
  await runJob(t.value.renaming, t.value.renamedSeveral(changes.length), (options) => {
    markChanged(level)
    const onDone = (item: Placed) => {
      if (item.from === openOne?.entry.name) newName = item.to
      renamed.push(item)
      options.onDone?.(item)
    }
    return track(folder, level, 'moved', () => renameEntries(changes, folder, { ...options, onDone }))
  }).finally(() => remember(renameStep(renamed.length === 1 ? renamed[0]!.from : t.value.items(renamed.length), at, renamed)))
  if (newName) reopen(folder, before, [newName])
}

/**
 * Moves items to a folder for deleted files, so this can be undone. Deletes for good when
 * asked to, or when the items are already in that folder.
 */
async function remove(
  chosen: Entry[],
  forGood = false,
  folder = here.value,
  level = container.value,
) {
  if (!folder || !chosen.length || (await explainsBlocked(folder))) return
  if (folder === here.value && !(await mayUse(chosen))) return
  const onDisk = folder instanceof DiskFolder
  const isTrash = ({ name }: Entry) => onDisk && folder.handle === folder.root && isTrashName(name)
  const others = chosen.filter((item) => !isTrash(item))
  const permanent = onDisk && (forGood || inTrash.value || !others.length)
  // Select all includes the earlier deleted files. Those stay, so everything can still come back.
  const items = permanent ? chosen : others
  if (permanent) {
    const answer = await ask({
      title: t.value.deleteTitle(count(items)),
      body: others.length ? t.value.deleteFromDisk : t.value.emptyTrash,
      list: items.length > 1 ? items.slice(0, SHOWN_NAMES).map(({ name }) => ({ name, text: '' })) : [],
      more: items.length - SHOWN_NAMES,
      confirm: t.value.deleteForGood,
      danger: true,
    })
    if (answer === null) return
  }
  if (!(await canChange(folder))) return
  if (folder === here.value && isOpenIn(items)) opened.value = null

  if (permanent) {
    await runJob(t.value.deleting, t.value.deleted(count(items)), (options) =>
      removeForGood(items, folder, isTrash, options),
    )
    return
  }

  /**
   * Only what could not be deleted, even when something else is open or selected by then. A file
   * that another program just changed is left out, because its new contents exist nowhere else.
   */
  const offerRest = (failures: Failure[]) => {
    const changed = new Set(failures.flatMap((failure) => (failure.changed ? [failure.item] : [])))
    if (failures.every(({ item }) => changed.has(item))) return
    const removeRest = async () => {
      const names = await namesOf(folder)
      if (!names) return
      const rest = items.filter(({ name }) => names.includes(name) && !changed.has(name))
      await remove(rest, true, folder, level)
    }
    // For example when there is no room for a copy.
    return { label: t.value.deleteForGood, run: removeRest }
  }
  const trash = onDisk ? new DiskTrash(folder.root) : new MemoryTrash()
  const edits = onDisk ? [] : await editsIn(items)
  const step: Step = {
    label: () => t.value.undoDelete(count(items)),
    undo: undoDelete(await spotOf(folder, level), trash),
    places: [placeOf(level)],
    edits,
    doing: () => t.value.restoring,
    done: () => withNewNames(t.value.restored(count(items))),
    note: () => (onDisk && trash.canRestore ? t.value.restInTrash(TRASH) : undefined),
  }
  const offerUndo: Offer = {
    undoes: step,
    undo: () => (trash.canRestore ? { label: t.value.undo, run: () => undoStep(step) } : undefined),
    note: step.note,
  }
  await runJob(
    t.value.deleting,
    onDisk ? t.value.movedToTrash(count(items), TRASH) : t.value.deleted(count(items)),
    (options) => {
      markChanged(level)
      return trash.take(items, folder, options)
    },
    { ...offerUndo, failed: onDisk ? offerRest : undefined },
  )
  remember(step)
}

/** Deleting from copies of files on this PC would free no space. */
const canRemoveCopies = computed(() => !!archive.value || !!current.value?.onDisk)

/** Deletes files from several folders below the open one, with one step to undo. */
async function removeCopies(copies: FoundCopy[]) {
  const [folder, level] = [here.value, container.value]
  if (!folder || !copies.length || !canRemoveCopies.value || (await explainsBlocked(folder))) return
  const items = copies.map(({ entry }) => entry)
  const answer = await ask({
    title: t.value.deleteTitle(count(items)),
    body: t.value.oneCopyStays,
    list: copies.slice(0, SHOWN_NAMES).map(({ path }) => ({ name: path, text: '' })),
    more: copies.length - SHOWN_NAMES,
    confirm: t.value.delete,
    danger: true,
  })
  if (answer === null || !(await canChange(folder))) return
  const inHere = copies.filter((copy) => copy.folder === folder).map(({ entry }) => entry)
  if (!(await mayUse(inHere))) return
  if (isOpenIn(inHere)) opened.value = null

  const onDisk = folder instanceof DiskFolder
  const byFolder = new Map<Folder, Entry[]>()
  for (const { folder: from, entry } of copies) byFolder.set(from, [...(byFolder.get(from) ?? []), entry])
  const parts = await Promise.all(
    [...byFolder].map(async ([from, entries]) => {
      const trash = onDisk ? new DiskTrash(folder.root) : new MemoryTrash()
      return { from, entries, trash, undo: undoDelete(await spotOf(from, level), trash) }
    }),
  )
  const step: Step = {
    label: () => t.value.undoDelete(count(items)),
    undo: undoTogether(parts.map(({ undo }) => undo) as [Undo, ...Undo[]]),
    places: [placeOf(level)],
    edits: onDisk ? [] : await editsIn(items),
    doing: () => t.value.restoring,
    done: () => withNewNames(t.value.restored(count(items))),
    note: () => (onDisk && step.undo.left() ? t.value.restInTrash(TRASH) : undefined),
  }
  const run = async (options: JobOptions) => {
    markChanged(level)
    const failures: Failure[] = []
    // One after the other, because every deletion makes its own folder in the deleted files.
    const each = forParts(options, parts.length)
    for (const { from, entries, trash } of parts) {
      options.signal?.throwIfAborted()
      failures.push(...(await trash.take(entries, from, each)))
    }
    return failures
  }
  await runJob(t.value.deleting, onDisk ? t.value.movedToTrash(count(items), TRASH) : t.value.deleted(count(items)), run, {
    undoes: step,
    undo: () => (step.undo.left() ? { label: t.value.undo, run: () => undoStep(step) } : undefined),
    note: step.note,
  })
  remember(step)
}

async function removeForGood(
  items: Entry[],
  folder: Folder,
  isTrash: (entry: Entry) => boolean,
  options: JobOptions,
) {
  const place = folder === here.value ? trashPlace.value : null
  const failures: Failure[] = []
  try {
    for (const item of items.filter(isTrash)) {
      const trash = item.kind === 'directory' && (await item.open())
      if (!(trash instanceof DiskFolder) || !(folder instanceof DiskFolder)) continue
      failures.push(...(await emptyTrash({ base: folder, trash, inside: [] }, options)))
    }
    const others = items.filter((item) => !isTrash(item))
    failures.push(...(await deleteEntries(others, place ? deletableIn(place, folder) : folder, options)))
    return failures
  } finally {
    if (place) await leaveTidied(place)
  }
}

/** Removes what is empty in the deleted files, and goes up when that was the open folder. */
async function leaveTidied(place: TrashPlace) {
  const { base, trash, inside } = place
  await tidyTrash(base, trash, inside[0]?.name).catch(() => {})
  const levels = path.value
  const isOpen = levels.at(-1)?.folder === (inside.at(-1) ?? trash)
  const parents = base ? [base, trash, ...inside] : [trash, ...inside]
  for (const [index, folder] of parents.slice(1).entries()) {
    const names = await parents[index]!.names().catch(() => null)
    if (!names || names.includes(folder.name)) continue
    if (isOpen && path.value === levels) path.value = levels.slice(0, levels.findIndex((level) => level.folder === folder))
    return
  }
}

/**
 * Puts deleted items back where they came from, or in `target`. Returns the items of older
 * deletions, that only the user knows the place of.
 */
async function restore(items: Entry[], target?: Folder): Promise<Entry[]> {
  const place = trashPlace.value
  if (!place || !items.length || !(await mayCloseEditor())) return []
  if (!(await canChange(place.trash)) || (target && !(await canChange(target)))) return []
  opened.value = null
  let known = items
  let unknown: Entry[] = []
  try {
    if (!target) ({ known, unknown } = await splitByOrigin(items, place))
  } catch (error) {
    problem(explainError(error))
    return []
  }
  const restored = (placed: Placed[], names: string[]) => {
    const what = placed.length === 1 ? placed[0]!.to : t.value.items(placed.length)
    return withNewNames(t.value.restored(what))(placed, names)
  }
  if (known.length) {
    await runJob(t.value.restoring, restored, (options) =>
      restoreItems(known, place, options, target).finally(() => leaveTidied(place)),
    )
  }
  return unknown
}

async function emptyOpenTrash() {
  const place = trashPlace.value
  if (!place || (await explainsBlocked(place.trash)) || !(await mayCloseEditor())) return
  const answer = await ask({
    title: t.value.emptyTrashTitle,
    body: t.value.emptyTrash,
    confirm: t.value.deleteForGood,
    danger: true,
  })
  if (answer === null || !(await canChange(place.trash))) return
  opened.value = null
  await runJob(t.value.deleting, t.value.trashEmptied, (options) =>
    emptyTrash(place, options).finally(() => leaveTidied(place)),
  )
}

/** Edits that are copied to a folder on this PC are safe there. */
async function copyToKeep(items: Entry[], target: Folder, options: JobOptions) {
  const failures = await copyEntries(items, target, options)
  if (target instanceof DiskFolder && !current.value?.onDisk && !failures.length) {
    for (const edit of await editsIn(items)) edit.kept = true
  }
  return failures
}

/** Removes the empty files that an interrupted copy left in the open folder. */
async function removeIncomplete() {
  const folder = here.value
  const found = incomplete.value
  if (!(folder instanceof DiskFolder) || !found.length || (await explainsBlocked(folder))) return
  const existing = (await new DiskFolder(folder.root).names().catch(() => [])).filter(isTrashName)
  const answer = await ask({
    title: t.value.removeIncompleteTitle,
    body: t.value.removeIncompleteBody(existing.length ? existing : [TRASH]),
    list: found.slice(0, SHOWN_NAMES).map(({ name }) => ({ name, text: '' })),
    more: found.length - SHOWN_NAMES,
    confirm: t.value.removeIncomplete,
    danger: true,
  })
  if (answer === null || !(await canChange(folder))) return
  if (found.some(({ name }) => name === opened.value?.name)) {
    if (!(await mayCloseEditor())) return
    opened.value = null
  }
  await runJob(t.value.deleting, t.value.incompleteRemoved, () => removeLeftovers(folder, found))
}

/** `level` is the zip or location that `target` belongs to, and `from` is where the files are. */
async function transfer(
  action: 'copy' | 'move',
  chosen: Entry[],
  target: Folder,
  level: Level,
  from: { folder: Folder | null; archive: ZipArchive | null } = { folder: here.value, archive: archive.value },
) {
  const { folder: source, archive: zip } = from
  if (!source || !(await mayUse(chosen)) || !(await unlocked(zip))) return
  const isMove = action === 'move'
  const checked =
    zip && target instanceof DiskFolder
      ? await withoutRisks(chosen, isMove ? t.value.moveEverything : t.value.copyEverything, isMove)
      : { items: chosen, leftOut: 0 }
  if (!checked) return
  const { items, leftOut } = checked
  if (!(await canChange(target)) || (isMove && !(await canChange(source)))) return
  if (isOpenIn(items)) opened.value = null
  // Not what is open now, because that can change while dragging.
  if (zip?.isBehindPassword) await markSecret(items)
  // What comes out of an archive, or leaves this PC, has no original outside this tab.
  const mark = zip || source instanceof DiskFolder ? 'edited' : 'moved'
  if (isMove) {
    const spots = [await spotOf(source, container.value), await spotOf(target, level)] as const
    const moved: Placed[] = []
    const offer: Offer = { onDisk: target instanceof DiskFolder, done: () => showStep(spots[1], () => moved.map(({ to }) => to)) }
    await runJob(t.value.moving, withLeftOut(withNewNames(t.value.moved(count(items), target.name)), leftOut), (options) => {
      markChanged(level)
      const onDone = (item: Placed) => {
        if (item.isMoved) moved.push(item)
        options.onDone?.(item)
      }
      return track(target, level, mark, () => moveEntries(items, source, target, { ...options, onDone }))
    }, offer)
    const what = moved.length === 1 ? moved[0]!.from : t.value.items(moved.length)
    remember({
      label: () => t.value.undoMove(what, target.name),
      undo: undoMove(...spots, moved),
      places: spots.map((spot) => placeOf(spot.level)),
      edits: [],
      doing: () => t.value.moving,
      done: () => withNewNames(t.value.undoneMove(what, target.name)),
    })
  } else {
    const spot = await spotOf(target, level)
    const isHere = isOpenSpot(spot)
    const copied: string[] = []
    const offer: Offer = isHere ? { made: () => copied } : { done: () => showStep(spot, () => copied) }
    await runJob(t.value.copying, withLeftOut(withNewNames(t.value.copied(count(items), target.name)), leftOut), async (options) => {
      markChanged(level)
      const onDone = (item: Placed) => {
        copied.push(item.to)
        options.onDone?.(item)
      }
      const copy = () => (level.archive ? copyEntries : copyToKeep)(items, target, { ...options, onDone })
      // A copy from this PC is like adding a file: the original stays where it was.
      const failures = await (source instanceof DiskFolder && !zip ? copy() : track(target, level, mark, copy))
      if (!failures.length) selected.value = new Set()
      return failures
    }, offer)
  }
}

// --- Comparing -----------------------------------------------------------

/** One side of a comparison. Without a `level` nothing can be copied to it. */
export interface Side {
  name: string
  folder: Folder
  level: Level | null
  archive: ZipArchive | null
}

/** Opens a folder or archive of the open folder, and asks for a password when it needs one. Null when cancelled. */
async function openSide(entry: Entry, level: Level | null = container.value): Promise<Side | null> {
  const { name } = entry
  if (entry.kind === 'directory') return { name, folder: await entry.open(), level, archive: archive.value }
  // What is copied into a zip that isn't open would never be saved.
  const zip = await readArchive(entry, { label: t.value.opening(entry.name) })
  return zip && (await unlocked(zip)) ? { name, folder: zip.root, level: null, archive: zip } : null
}

/** Copies what is missing on the other side, to the same subfolders. */
async function copyMissingFiles(missing: ComparedFile[], from: Side, to: Side) {
  const { folder: target, level } = to
  if (!level) return
  let files = missing
  let leftOut = 0
  if (from.archive && target instanceof DiskFolder) {
    // Each in its own folder, because names in different folders can be the same.
    const checked = await withoutRisks(files.flatMap(({ entry }) => entry ?? []), t.value.copyEverything)
    if (!checked) return
    const safe = new Set<Entry>(checked.items)
    files = files.filter(({ entry }) => entry && safe.has(entry))
    leftOut = checked.leftOut
  }
  const items = files.flatMap(({ entry }) => entry ?? [])
  if (!items.length || !(await canChange(target))) return
  if (from.archive?.isBehindPassword) await markSecret(items)
  const mark = from.archive || from.folder instanceof DiskFolder ? 'edited' : 'moved'
  await runJob(t.value.copying, withLeftOut(withNewNames(t.value.copied(count(items), to.name)), leftOut), (options) => {
    markChanged(level)
    return track(target, level, mark, () => copyMissing(files, target, options))
  }, { onDisk: target instanceof DiskFolder })
}

/** Saves the checksums of these items next to them. */
const saveChecksumList = (items: Entry[]) => {
  const base = items.length === 1 ? items[0]!.name : (here.value?.name ?? '')
  return addMade(`${base}.sha256`, t.value.makingChecksumList, [], async (name, { signal, onProgress }) => {
    const list = await listChecksums(items, 'SHA-256', { signal, onProgress })
    return new File([formatChecksumList(list)], name, { type: 'text/plain' })
  })
}

const SHOWN_NAMES = 8

/**
 * Warns before suspicious files are put on this PC. Returns what to go on with, or null to stop.
 * `everything` is the button that takes the suspicious files too.
 */
async function withoutRisks(items: Entry[], everything: string, isMove = false) {
  const { findings, checkedOnly } = await findRisks(items, true).catch(() => NO_RISKS)
  if (!findings.length && !checkedOnly) return { items, leftOut: 0 }
  const safe = await leaveOut(items, new Set(findings.map(({ path }) => path)))
  const hasFiles = (await filesIn(safe)).length > 0
  // Moving a folder removes it, together with what would be left out.
  const canLeaveOut = findings.length > 0 && hasFiles && !(isMove && findings.some(({ path }) => path.includes('/')))
  const shown = findings.slice(0, SHOWN_NAMES)
  const answer = await ask({
    title: findings.length ? t.value.risksTitle(findings.length) : t.value.partlyChecked,
    body: [checkedOnly && t.value.checkedOnly(checkedOnly), t.value.risksBody].filter(Boolean).join(' '),
    list: shown.map(({ path, risk }) => ({ name: path, text: t.value.risks[risk.reason](risk.actual) })),
    more: findings.length - shown.length,
    ...(canLeaveOut
      ? {
          confirm: t.value.leaveOut(findings.length),
          alternative: { label: everything, value: 'everything', danger: true },
        }
      : { confirm: t.value.continueAnyway, danger: true }),
  })
  if (answer === null) return null
  const isEverything = !canLeaveOut || answer === 'everything'
  return isEverything ? { items, leftOut: 0 } : { items: safe, leftOut: findings.length }
}

const systemNote = (paths: string[]) => (paths.length ? t.value.systemFilesLeftOut(paths.length) : '')

/** Adds to the message about a job that some files were left out. */
const withLeftOut =
  (done: (placed: Placed[], newNames: string[]) => string, count: number) => (placed: Placed[], newNames: string[]) =>
    [done(placed, newNames), count && t.value.leftOut(count)].filter(Boolean).join(' ')

/** Opens the folder of a suspicious file in the open archive, and shows the file. */
async function openRisk(filePath: string) {
  const zip = archive.value
  if (!zip) return
  const levels = path.value.slice(0, path.value.findIndex((level) => level.archive === zip) + 1)
  const folders = filePath.split('/')
  const name = folders.pop()!
  try {
    for (const folder of folders) {
      const found = (await levels.at(-1)!.folder.list({ onlyNames: true })).find((entry) => entry.name === folder)
      if (found?.kind !== 'directory') return
      levels.push({ folder: await found.open() })
    }
    const entry = (await levels.at(-1)!.folder.list()).find((item) => item.name === name)
    if (entry) await openResult({ entry, levels })
  } catch (error) {
    problem(explainError(error))
  }
}

/** Asks to save the open file, because the result would have its old contents. */
async function agreesToSave(confirm: string): Promise<boolean> {
  const answer = await ask({
    title: t.value.saveFirstTitle(opened.value?.name ?? ''),
    body: t.value.saveFirstBody,
    confirm,
  })
  return answer !== null
}

const savedFirst = async (confirm: string) =>
  !editorChanged.value || ((await agreesToSave(confirm)) && saveOpened.value())

/** Unpacks an archive into a new folder named after it. */
async function extract(entry: FileEntry | null, target: Folder, level: Level) {
  if (!(await unlocked(archive.value))) return
  // The open file is in this archive when all of it is extracted.
  if (!entry && !(await savedFirst(t.value.saveAndExtract))) return
  const zip = entry ? await readArchive(entry, { label: t.value.reading(entry.name) }) : archive.value
  if (!zip || !(await unlocked(zip))) return
  const checked = await withoutRisks(await zip.root.list(), t.value.extractEverything)
  if (!checked || !(await canChange(target))) return
  let { root } = zip
  const { items, leftOut } = await withoutSystemFiles(checked.items)
  if (checked.leftOut || leftOut.length) {
    root = new MemoryFolder('')
    await copyEntries(items, root)
  }
  if (zip.isBehindPassword) await markSecret(await root.list())
  // Without ".zip", a name can end in a space, or be one that Windows keeps for itself.
  const folderName = zip.baseName.trim() ? safeName(zip.baseName) : t.value.extractedFolder
  const extracted = ([folder]: Placed[], names: string[]) => {
    const name = folder?.to ?? folderName
    // The new name of the folder itself is in the text already.
    return [t.value.extracted(name), namesNote(names.filter((path) => path !== name)), systemNote(leftOut)].filter(Boolean).join(' ')
  }
  const spot = await spotOf(target, level)
  const isHere = isOpenSpot(spot)
  let made = folderName
  const offer: Offer = {
    onDisk: target instanceof DiskFolder,
    done: () => showStep({ ...spot, names: [...spot.names, made] }),
    made: () => (isHere ? [made] : []),
  }
  await runJob(t.value.extracting, withLeftOut(extracted, checked.leftOut), async (options) => {
    markChanged(level)
    const folder: Entry = { kind: 'directory', name: folderName, open: async () => root }
    const onDone = (item: Placed) => {
      made = item.to
      options.onDone?.(item)
    }
    const failures = await track(target, level, 'edited', () => copyEntries([folder], target, { ...options, onDone }))
    return [...missingFrom(zip), ...failures]
  }, offer)
}

/** Writes a new or changed zip. In memory it may not depend on its sources, so build it first. */
const putZip = async (
  folder: Folder,
  name: string,
  zip: TrackedFile,
  signal?: AbortSignal,
  write: 'put' | 'createFile' = 'put',
) =>
  folder[write](name, folder instanceof MemoryFolder ? { ...fileEntry(await zip.read(signal)), secret: zip.secret } : zip, signal)

async function createZip(items: Entry[]) {
  const folder = here.value
  if (!folder || !items.length || (await explainsBlocked(folder)) || !(await mayUse(items)) || !(await unlocked(archive.value))) return
  const names = await namesOf(folder)
  if (!names) return
  const taken = folder.nameSet(names)
  const only = items.length === 1 ? items[0]!.name.replace(/\.\w+$/, '') : folder.name.replace(/\.zip$/i, '')
  const withEnding = (name: string) => (/\.zip$/i.test(name) ? name : `${name}.zip`)
  const source = passwordSource.value
  const choices = reactive<ZipChoices>({
    isProtected: !!source,
    password: source?.password ?? '',
    explorerPassword: source?.opensInExplorer ? source.password : null,
    partSize: null,
    loadSizes: () => sizesOf(items),
  })
  const answer = await ask({
    title: t.value.createZip,
    confirm: t.value.createZip,
    input: {
      label: t.value.name,
      value: folder.nameSet(names).claim(`${only}.zip`),
      check: (value) =>
        nameProblem(value) ?? taken.problem(withEnding(value)),
    },
    zip: choices,
  })
  if (answer === null || !(await canChange(folder))) return
  closeDiscarded(items)
  let name = withEnding(answer)
  const level = container.value
  const { protection, note } = protectionFor(choices, source)
  const isPlain = !protection?.hasPassword && !(folder instanceof DiskFolder)
  const isSecret = isPlain && (isSecretHere.value || (await hasSecret(items)))
  const skipped: Failure[] = []
  let leftOut: string[] = []
  let made = ''
  const action = async ({ signal, onProgress, onTotal, onBytes }: JobOptions) => {
    onProgress?.({ name, files: 0 })
    const found = await withoutSystemFiles(items, signal)
    leftOut = found.leftOut
    const zip = { ...zipFile(name, found.items, { source: protection, onUnnamed: skipUnnamed(skipped), onProgress, onTotal, onBytes }), secret: isSecret }
    const whole = choices.partSize ? await zip.read(signal) : null
    const make = async () => {
      if (whole && choices.partSize && whole.size > choices.partSize) {
        const target = { folder, taken, limit: choices.partSize, isSecret, signal }
        made = await makeParts(target, whole, name, found.items, protection)
      } else {
        const only = whole ? { ...fileEntry(whole), secret: isSecret } : zip
        name = await makeNew(name, taken, (free) => putZip(folder, free, only, signal, 'createFile'))
      }
    }
    await track(folder, level, 'edited', make)
    markChanged(level)
    return skipped
  }
  const created = () => withNote(withNote(made || t.value.created(name), note), systemNote(leftOut))
  const problem = () => (skipped.length ? created() : undefined)
  await runJob(t.value.creatingZip, created, action, {
    problem,
    done: () => (made ? undefined : nextStep(folder, name)),
    made: () => (made ? entries.value.flatMap((entry) => (names.includes(entry.name) ? [] : entry.name)) : [name]),
  })
}

async function sizesOf(items: Entry[]) {
  const sizes: { name: string; size: number }[] = []
  for (const { file } of await filesIn((await withoutSystemFiles(items)).items)) {
    sizes.push({ name: file.name, size: file.size ?? (await file.read()).size })
  }
  return sizes
}

interface PartsTarget {
  folder: Folder
  taken: NameSet
  limit: number
  /** The files come from an archive with a password, and the parts have none. */
  isSecret: boolean
  signal?: AbortSignal
}

/** Puts several zips in the folder, and pieces of the files that are too large for one. Returns what to say. */
async function makeParts(target: PartsTarget, whole: File, name: string, items: Entry[], protection: ZipArchive | null) {
  const { folder, taken, limit, isSecret, signal } = target
  const put = (wanted: string, contents: Blob) =>
    makeNew(wanted, taken, (free) => folder.createFile(free, asSecret(fileEntry(new File([contents], free)), isSecret), signal))
  const { parts, tooLarge } = await splitZip(whole, limit, signal)
  for (const [index, part] of parts.entries()) {
    const number = parts.length > 1 ? ` ${t.value.partOf(index + 1, parts.length)}` : ''
    await put(withNameEnding(name.replace(/\.zip$/i, ''), `${number}.zip`), part)
  }
  const files = new Map((await filesIn(items)).map((found) => [[...found.path, found.file.name].join('/'), found.file]))
  const cut: string[] = []
  for (const file of tooLarge.flatMap((path) => files.get(path) ?? [])) {
    // Pieces of the file itself would have no password.
    const source = protection ? zipFile(`${file.name}.zip`, [file], { source: protection }) : file
    const contents = await readable(source, file.name, signal)
    const pieces = cutInPieces(contents, limit)
    const base = freeForPieces(source.name, pieces.length, (piece) => taken.has(piece))
    for (const [index, piece] of pieces.entries()) await put(pieceName(base, index + 1), piece)
    cut.push(base)
  }
  return [parts.length && t.value.createdZips(parts.length), cut.length && t.value.cutInPieces(cut.join(', '))]
    .filter(Boolean)
    .join(' ')
}

/** Makes one file again from pieces such as `film.mp4.001`, which can also come from 7-Zip. */
async function joinPieces(first: Entry) {
  const folder = here.value
  const base = pieceInName(first.name)?.base
  if (!folder || !base || (await explainsBlocked(folder)) || !(await unlocked(archive.value))) return
  const { pieces, missing } = findPieces(await folder.names(), base)
  if (missing.length) {
    const more = missing.length > MAX_NAMED ? [t.value.andMore(missing.length - MAX_NAMED)] : []
    return problem(t.value.missingPieces([...missing.slice(0, MAX_NAMED), ...more].join(', ')))
  }
  if (!(await canChange(folder))) return
  const level = container.value
  let name = base
  let mayHaveMore = false
  const joined = () => withNote(t.value.joinedPieces(name), mayHaveMore ? t.value.mayHaveMorePieces : '')
  await runJob(t.value.joiningPieces, joined, async ({ signal, onProgress }) => {
    onProgress?.({ name, files: 0 })
    const listed = new Map((await folder.list()).map((entry) => [entry.name, entry]))
    const files: File[] = []
    const sources: TrackedFile[] = []
    for (const piece of pieces) {
      const entry = listed.get(piece)
      if (entry?.kind !== 'file') return [{ name: piece, reason: t.value.errors.notFound }]
      sources.push(entry)
      files.push(await readable(entry, piece, signal))
    }
    // Only the last piece can be smaller.
    const uneven = files.findIndex(({ size }, index) => index < files.length - 1 && size !== files[0]!.size)
    if (uneven >= 0) return [{ name: pieces[uneven]!, reason: t.value.unevenPiece }]
    if (files.at(-1)!.size > files[0]!.size) return [{ name: pieces[0]!, reason: t.value.unevenPiece }]
    mayHaveMore = files.at(-1)!.size === files[0]!.size
    const taken = folder.nameSet(await folder.names())
    const isSecret = isSecretFrom(sources)
    const make = () =>
      makeNew(base, taken, (free) => folder.createFile(free, asSecret(fileEntry(new File(files, free)), isSecret), signal))
    name = await track(folder, level, 'edited', make)
    markChanged(level)
    return []
  }, { done: () => nextStep(folder, name), made: () => [name] })
}

/** The archive whose password the new zip gets, and what to say about it. */
function protectionFor({ isProtected, password }: ZipChoices, source: ZipArchive | null) {
  if (!isProtected) return { protection: null, note: source ? t.value.noPassword : '' }
  if (password === source?.password) return { protection: source, note: passwordNote(source) }
  const protection = ZipArchive.fromFolder(new MemoryFolder(''), { password })
  return { protection, note: t.value.explorerCantOpen }
}

const skipUnnamed = (skipped: Failure[]) => (path: string, count: number) =>
  // A zip is sometimes built again, for example under another name.
  skipped.some(({ name }) => name === path) || skipped.push({ name: path, reason: t.value.unnamedItems(count) })

const withPdfEnding = (name: string) => (/\.pdf$/i.test(name) ? name : `${name}.pdf`)

/** Returns why a new PDF can't have this name here, or null when it can. */
const newPdfProblem = (name: string, taken: NameSet) =>
  nameProblem(name) ?? taken.problem(withPdfEnding(name))

/** More attached files than this are counted instead of named. */
const MAX_NAMED = 3

type MakeFile = (name: string, options: JobOptions) => Promise<File>

/** Puts a new PDF in the open folder. Returns its name, or null when that didn't work. */
const addPdf = (typed: string, sources: TrackedFile[], make: MakeFile, more?: () => string, opens = false) =>
  addMade(withPdfEnding(typed), t.value.creatingPdf, sources, make, more, opens)

/** Puts a JPG next to the photo that it is made of. */
const saveJpg = (photo: FileEntry, jpeg: Blob) =>
  addMade(`${splitName(photo.name).base}.jpg`, t.value.savingJpg, [photo], async (name) => new File([jpeg], name))

async function addMade(
  name: string,
  label: string,
  sources: TrackedFile[],
  make: MakeFile,
  /** What else to say afterwards. */
  more = () => '',
  /** It opens by itself afterwards. */
  opens = false,
) {
  const folder = here.value
  if (!folder || !(await canChange(folder))) return null
  let madeName: string | null = null
  const secret = isSecretFrom(sources)
  const level = container.value
  const inWorkingCopy = isWorkingCopy()
  let password = ''
  await runJob(label, () => [t.value.created(name), password, more()].filter(Boolean).join(' '), async (options) => {
    try {
      const contents = await make(name, options)
      password = passwordOutcome(contents)
      const made = { ...fileEntry(contents), secret: secret || lostPassword(contents) }
      const file = inWorkingCopy ? asEdited(made) : made
      const taken = folder.nameSet(await folder.names())
      madeName = name = await makeNew(name, taken, (free) => folder.createFile(free, file, options.signal))
    } catch (error) {
      if (error instanceof PdfError && error.file) return [{ name: error.file, reason: explainError(error) }]
      throw error
    }
    markChanged(level)
    return []
  }, { done: () => (opens && !inWorkingCopy ? undefined : nextStep(folder, name)), made: () => [name] })
  return madeName
}

/** Asks whether to go on without the pages of a damaged PDF that can't be read. */
async function acceptsMissing({ name, readable, total }: MissingPages) {
  const answer = await ask({
    title: t.value.missingPagesTitle(name),
    body: t.value.missingPagesBody(readable, total),
    confirm: t.value.continueAnyway,
    danger: true,
  })
  return answer !== null
}

/** Attached files are easy to miss, and can hold more than someone wants to share. */
function attachedText(names: string[]) {
  if (!names.length) return ''
  return names.length > MAX_NAMED ? t.value.attachedCount(names.length) : t.value.attachedNames(names.join(', '))
}

/** Makes one PDF from PDFs and images, in this order, and opens it. */
async function combinePdfs(files: Turned<FileEntry>[], name: string, pageSize: PageSize) {
  const items = files.map(({ item }) => item)
  if (!(await mayUse(items)) || !(await unlocked(archive.value))) return
  let attached: string[] = []
  const [folder, before] = [here.value, opened.value]
  const onAttachments = (names: string[]) => (attached = names)
  const made = await addPdf(
    name,
    items,
    async (fullName, options) => {
      closeDiscarded(items)
      let locked: File | null = null
      const read = async (item: FileEntry, signal?: AbortSignal) => {
        const file = await item.read(signal)
        if (!isPdf(item.name)) return file
        const typed = new File([file], item.name)
        const copy = await unlockedPdf(typed)
        if (!copy) throw new PdfError('password')
        if (copy !== typed) locked ??= copy
        return copy
      }
      const sources = files.map(({ item, turn }) => ({ name: item.name, turn, read: (signal?: AbortSignal) => read(item, signal) }))
      const combined = await combine(sources, fullName, { ...options, pageSize, acceptsMissing, onAttachments })
      if (locked) inheritLock(combined, locked)
      const protect = await choosePdfPassword(combined)
      if (!protect) {
        running.value?.cancel()
        throw new DOMException('Cancelled', 'AbortError')
      }
      return protect(combined)
    },
    () => attachedText(attached),
    true,
  )
  // Not when someone went on with something else meanwhile.
  const isElsewhere = opened.value && opened.value.name !== before?.name
  if (!made || here.value !== folder || isElsewhere || editorChanged.value) return
  const entry = entries.value.find((item) => item.name === made)
  if (entry) await open(entry)
}

/** Asks for a name, and saves a PDF made from the open file next to it. Returns whether it was saved. */
async function savePdfCopy(
  suggestion: string,
  make: (name: string) => Promise<File>,
  /** Gives the new file a password, or not. */
  protect: Protect = async (file) => file,
  title = t.value.extractPages,
): Promise<boolean> {
  const folder = here.value
  const from = opened.value
  if (!folder || (await explainsBlocked(folder))) return false
  const names = await namesOf(folder)
  if (!names) return false
  const taken = folder.nameSet(names)
  const name = await ask({
    title,
    confirm: t.value.save,
    input: {
      label: t.value.name,
      value: folder.nameSet(names).claim(suggestion),
      check: (value) => newPdfProblem(value, taken),
    },
  })
  return name !== null && (await addPdf(name, from ? [from] : [], async (free) => protect(await make(free)))) !== null
}

/** Saves pictures of pages next to the open file, or in a new folder when there are more. */
function pictureProblem(error: unknown) {
  if (error instanceof ConvertError) return t.value.convertProblems[error.problem]
  return error instanceof NoPictureError ? t.value.notAPicture : explainError(error)
}

/** Makes a new picture from each file, next to it. */
async function newPictures(
  items: FileEntry[],
  label: string,
  done: (made: string[]) => string,
  nameFor: (name: string) => string,
  change: (file: File, name: string, signal?: AbortSignal) => Promise<File | null>,
) {
  const folder = here.value
  if (!folder || (await explainsBlocked(folder)) || !(await mayUse(items)) || !(await unlocked(archive.value))) return
  if (!(await canChange(folder))) return
  closeDiscarded(items)
  const level = container.value
  const inWorkingCopy = isWorkingCopy()
  const made: string[] = []
  await runJob(label, () => done(made), async ({ signal, onProgress, onTotal }) => {
    const failures: Failure[] = []
    onTotal?.({ files: items.length, bytes: null })
    const taken = folder.nameSet(await folder.names())
    for (const [index, item] of items.entries()) {
      signal?.throwIfAborted()
      onProgress?.({ name: item.name, files: index })
      let file: File | null
      try {
        file = await change(await item.read(signal), nameFor(item.name), signal)
      } catch (error) {
        signal?.throwIfAborted()
        failures.push({ name: item.name, reason: pictureProblem(error) })
        continue
      }
      if (!file) continue
      const picture = asSecret(fileEntry(file), isSecretFrom([item]))
      const entry = inWorkingCopy ? asEdited(picture) : picture
      made.push(await makeNew(file.name, taken, (free) => folder.createFile(free, entry, signal)))
      markChanged(level)
    }
    return failures
  }, { done: () => (made.length === 1 ? nextStep(folder, made[0]!) : undefined), made: () => made })
}

function convertPictures(items: FileEntry[], choices: ConvertChoices) {
  let [before, after] = [0, 0]
  return newPictures(
    items,
    t.value.convertingPictures,
    (made) => t.value.picturesConverted(made.length, made[0] ?? '', formatSize(before), formatSize(after)),
    (name) => {
      const converted = withEnding(splitName(name).base, ENDINGS[choices.type])
      return converted === name ? withEnding(t.value.convertedName(splitName(name).base), ENDINGS[choices.type]) : converted
    },
    async (file, name, signal) => {
      const { blob } = await convertPicture({ ...choices, file }, signal)
      before += file.size
      after += blob.size
      return new File([blob], name, { type: blob.type })
    },
  )
}

/** Puts a copy without hidden details next to each picture that has them. */
const copyWithoutDetails = (items: FileEntry[]) =>
  newPictures(
    items,
    t.value.removingDetails,
    (made) => t.value.detailsRemoved(made.length, made[0] ?? '', items.length - made.length),
    (name) => t.value.withoutDetails(name.replace(/\.[^.]*$/, ''), /\.[^.]*$/.exec(name)?.[0] ?? ''),
    async (file, name) => {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const clean = removePictureDetails(bytes)
      if (isSame(clean, bytes)) return null
      return new File([clean], name, { type: file.type, lastModified: file.lastModified })
    },
  )

async function savePictures(name: string, count: number, make: (signal?: AbortSignal) => AsyncGenerator<SavedPicture>) {
  const folder = here.value
  if (!folder || (await explainsBlocked(folder)) || !(await canChange(folder))) return
  const level = container.value
  const inWorkingCopy = isWorkingCopy()
  const from: TrackedFile | null = opened.value
  const secret = isSecretHere.value || from?.secret
  let made = name
  await runJob(t.value.savingPictures, () => t.value.picturesSaved(count, made), async ({ signal, onProgress, onTotal }) => {
    const failures: Failure[] = []
    onTotal?.({ files: count, bytes: null })
    const taken = folder.nameSet(await folder.names())
    let target = folder
    let files = 0
    onProgress?.({ name, files })
    for await (const { file, isComplete } of make(signal)) {
      signal?.throwIfAborted()
      if (count > 1 && target === folder) {
        made = await makeNew(name, taken, async (free) => (target = await folder.createFolder(free)), true)
      }
      const picture = { ...fileEntry(file), secret }
      const entry = inWorkingCopy ? asEdited(picture) : picture
      const names = target === folder ? taken : target.nameSet(await target.names())
      const saved = await makeNew(file.name, names, (free) => target.createFile(free, entry, signal))
      if (count === 1) made = saved
      markChanged(level)
      if (!isComplete) failures.push({ name: saved, reason: t.value.pageIncomplete })
      onProgress?.({ name: saved, files: ++files })
    }
    return failures
  }, { done: () => nextStep(folder, made), made: () => [made] })
}

/** Saved versions that the editor already shows. */
const justSaved = new WeakSet<FileEntry>()
/** True once for each saved version, when it takes the place of the old one. */
const isJustSaved = (entry: FileEntry) => justSaved.delete(entry)

/**
 * Asks what to do when another program changed the open file. Returns null when cancelled, and
 * otherwise the version that may be replaced.
 */
async function mayOverwrite(folder: DiskFolder, entry: FileEntry) {
  let known: string | null = versionShown(entry)
  for (;;) {
    const version = await folder.versionOf(entry.name)
    if (version === null || version === known) return { version, asCopy: false }
    const answer = await ask({
      title: t.value.changedTitle(entry.name),
      body: t.value.changedBody,
      confirm: t.value.overwrite,
      alternative: { label: t.value.saveAsCopy, value: 'copy' },
      danger: true,
    })
    if (answer === null) return null
    if (answer === 'copy') return { version, asCopy: true }
    // It can change once more while the question is open.
    known = version
  }
}

/** Checks once more right before the new contents take the place of the old. */
const unlessChanged = (contents: FileEntry, folder: DiskFolder, name: string, version: string): FileEntry => ({
  ...contents,
  writeTo: async (target, signal) => {
    await contents.writeTo(target, signal)
    const now = await folder.versionOf(name)
    if (now !== null && now !== version) throw new ChangedError()
  },
})

/** Saves the open file on disk. Returns the name it got, or null when cancelled. */
async function saveOnDisk(folder: DiskFolder, entry: FileEntry, file: File): Promise<string | null> {
  const choice = await mayOverwrite(folder, entry)
  if (!choice) return null
  const { version, asCopy } = choice
  const contents = fileEntry(file)
  let name = entry.name
  if (asCopy) {
    const taken = folder.nameSet(await folder.names())
    name = await makeNew(name, taken, (free) => folder.createFile(free, contents))
  } else if (version === null) await folder.put(name, contents)
  else await folder.put(name, unlessChanged(contents, folder, name, version))
  const written = await folder.versionOf(name).catch(() => null)
  // With another size, another program was there right after, so ask again next time.
  const isOurs = written?.startsWith(`${file.size} `)
  shownVersion.value = { entry, version: isOurs ? written! : '' }
  return name
}

/**
 * `contents` can also make the file, which happens after access is given. It returns null when
 * there is nothing to save, for example because a question was cancelled.
 */
async function saveFile(contents: File | (() => Promise<File | null>)) {
  const folder = here.value
  const entry: TrackedFile | null = opened.value
  let name = entry?.name
  const level = container.value
  const secret = isSecretHere.value || entry?.secret
  const inWorkingCopy = isWorkingCopy()
  let password = ''
  if (!folder || !entry || !name || !(await canChange(folder))) return false
  try {
    const file = contents instanceof File ? contents : await contents()
    // Making the file can take a while, and its changes may be discarded by now.
    const isDiscarded = !(contents instanceof File) && (opened.value !== entry || !editorChanged.value)
    if (!file || isDiscarded) return false
    password = passwordOutcome(file)
    if (folder instanceof DiskFolder) {
      const savedName = await saveOnDisk(folder, entry, file)
      if (savedName === null) return false
      name = savedName
    } else {
      const made = { ...fileEntry(file), secret: secret || lostPassword(file) }
      await folder.put(name, inWorkingCopy ? asEdited(made) : made)
    }
  } catch (error) {
    problem(t.value.cantSave(name, explainError(error)))
    return false
  }
  if (opened.value === entry) editorChanged.value = false
  markChanged(level)
  await findUndownloaded()
  const text = inWorkingCopy ? t.value.savedInCopy(name) : t.value.saved(name)
  const action = inWorkingCopy ? downloadStep(folder, name) : undefined
  notice.value = { kind: 'done', text: [text, password].filter(Boolean).join(' '), action }
  await refresh()
  // Point at the saved version, so a download or copy doesn't use the old contents.
  // Something else may be open by now.
  if (here.value !== folder || opened.value !== entry) return true
  const saved = entries.value.find((item) => item.name === name)
  if (saved?.kind === 'file') {
    justSaved.add(saved)
    if (shownVersion.value?.entry === entry) shownVersion.value = { ...shownVersion.value, entry: saved }
    opened.value = saved
  }
  return true
}

/** Asks whether a new zip gets the password of `source`. Returns null when the person cancels. */
async function choosePassword(zip: ZipArchive, source: ZipArchive): Promise<{ keep: boolean } | null> {
  const about = [
    zip.hidesNames && t.value.zipShowsNames,
    !source.opensInExplorer && t.value.withPassword,
    t.value.withoutPassword,
  ]
  const answer = await ask({
    title: t.value.keepPasswordTitle(source.name),
    body: about.filter(Boolean).join(' '),
    confirm: t.value.keepPassword,
    alternative: { label: t.value.saveWithoutPassword, value: 'without' },
    prefersConfirm: true,
  })
  return answer === null ? null : { keep: answer !== 'without' }
}

const passwordNote = (source: ZipArchive | null) =>
  source ? withNote(t.value.samePassword(source.name), source.opensInExplorer ? '' : t.value.explorerCantOpen) : ''

/** The zip on this PC, that the other files in it are read from, is not the one that was opened. */
const isSourceGone = (error: unknown) =>
  !(error instanceof DOMException) || ['NotReadableError', 'NotFoundError'].includes(error.name)

/** Writes the edits back into the zip file itself, in the folder that holds it. */
async function saveZip() {
  const zip = archive.value
  if (!zip || !(await mayCloseEditor()) || !(await unlocked(zip))) return
  // Other archives become a new zip, and that can have the same password.
  const original = zip.isZip ? null : passwordSource.value
  const choice = original && (await choosePassword(zip, original))
  if (original && !choice) return
  const before = path.value
  const index = before.findIndex((level) => level.archive === zip)
  const parent = before[index - 1]!.folder
  if (!(await canChange(parent))) return
  const outer = before.slice(0, index).findLast((level) => level.archive) ?? null
  const inside = before.slice(index + 1).map((level) => level.folder.name)
  const isUpload = !outer && !current.value?.onDisk

  // Other archives can't be written, so those become a new zip next to the original.
  let name = zip.isZip ? zip.name : `${zip.baseName}.zip`
  const version = zip.isZip && parent instanceof DiskFolder ? zipVersions.get(zip) : undefined
  const outdated = [{ name, reason: t.value.zipOutdated }]
  const keepsPassword = !original || choice?.keep
  const source = keepsPassword ? (original ?? zip) : null
  const newZipNote = original && (keepsPassword ? passwordNote(original) : t.value.noPassword)
  const note = newZipNote ?? undefined

  const done = isUpload ? null : () => withNote(t.value.saved(name), note)
  await runJob(t.value.savingZip, done, async ({ signal, onProgress, onTotal, onBytes }) => {
    // The save dialog shows the name, so it has to be known before that.
    if (isUpload && !zip.isZip) name = parent.nameSet(await parent.names()).claim(name)
    const wasSecret = zip.isBehindPassword || (await hasSecret(await zip.root.list()))
    const secret = !source?.hasPassword && wasSecret
    const zipped = await zip.toFile(name, { source, onProgress, onTotal, onBytes })
    let contents: File | null = null
    try {
      if (!current.value?.onDisk) contents = await zipped.read(signal)
    } catch (error) {
      if (signal?.aborted || !isSourceGone(error)) throw error
      return [{ name, reason: t.value.zipSourceGone }]
    }
    const chosen = isUpload && contents ? await chooseFor(new File([contents], name), signal, zip) : null
    if (chosen?.place === 'cancelled') return []
    const file = { ...(contents ? fileEntry(contents) : zipped), secret }
    const write = async () => {
      if (version !== undefined && parent instanceof DiskFolder) {
        const now = await parent.versionOf(name)
        if (now !== null && now !== version) throw new ChangedError()
        return parent.put(name, unlessChanged(file, parent, name, version), signal)
      }
      if (zip.isZip) return putZip(parent, name, file, signal)
      const taken = parent.nameSet(await parent.names())
      name = await makeNew(name, taken, (free) => putZip(parent, free, file, signal, 'createFile'))
    }
    try {
      await (isUpload ? markNew(parent, 'edited', write) : write())
    } catch (error) {
      if (error instanceof ChangedError && version !== undefined) return outdated
      throw error
    }
    changedZips.value = without(changedZips.value, zip)
    markChanged(outer)

    // The old contents point at the replaced file, so continue in the new one.
    const saved = (await parent.list()).find((item) => item.name === name) as FileEntry
    const written = await saved.read()
    const fresh = await openArchive(written, name)
    if (source) fresh.unlockLike(source)
    fresh.isSecret = secret || zip.isSecret
    if (saved.version) zipVersions.set(fresh, versionOf(written))
    const levels: Level[] = [...before.slice(0, index), { folder: fresh.root, archive: fresh }]
    for (const depth of inside.keys()) {
      levels.push({ folder: fresh.root.descend(inside.slice(0, depth + 1)) })
    }
    if (path.value === before) await show(levels)
    if (chosen) await deliver(chosen.file, chosen.place, editsOf(saved), { what: name, note }, signal)
    return []
  })
}

/** The items with what was typed in the open file, or null to stop. */
async function withTypedText(items: Entry[]): Promise<Entry[] | null> {
  if (!isOpenIn(items)) return items
  const { name } = opened.value!
  // Saving makes a new entry, and the old one may still have the old contents.
  const replaceBy = (file: FileEntry) => items.map((item) => (item.name === name ? file : item))
  if (!editorChanged.value) return replaceBy(opened.value!)
  if (!(await isBlocked(here.value))) {
    if (!(await agreesToSave(t.value.saveAndDownload))) return null
    if (await saveOpened.value()) return replaceBy(opened.value!)
    if ((await accessTo(here.value)) === 'granted' || !opened.value) return null
  }
  // A download is then the only way to keep the text.
  const typed = await makeOpened.value()
  return typed && replaceBy(fileEntry(typed))
}

/** Saves items on this PC, outside the app. Several items become one zip. */
async function downloadItems(chosen: Entry[]) {
  if (!chosen.length || !(await unlocked(archive.value))) return
  const latest = await withTypedText(chosen)
  if (!latest) return
  const checked = archive.value
    ? await withoutRisks(latest, t.value.downloadEverything)
    : { items: latest, leftOut: 0 }
  if (!checked) return
  const { items, leftOut } = checked
  const zipName = items.length === 1 ? items[0]!.name : here.value?.name.replace(/\.zip$/i, '')
  await sendItems(items, zipName ?? t.value.downloadName, passwordSource.value, 'normal', leftOut)
}

/** Downloads every edited file in this working copy, and nothing else. */
async function downloadEdited() {
  if (!(await savedFirst(t.value.saveAndDownload))) return
  const found = editedIn(current.value)
  const [only, ...others] = found
  if (only && !others.length) return sendItems([only.file], only.file.name)
  // Keeps the folders, because two files can have the same name.
  const folder = new MemoryFolder('')
  for (const { file, path } of found) folder.add(path, file)
  await sendItems(await folder.list(), current.value?.name ?? t.value.downloadName)
}

/**
 * How to download: a single file as it is and the rest as a zip, always as a zip, or without the
 * files that can't be read. The last one says which ones.
 */
type Sending = 'normal' | 'zip' | 'rest'

/** `source` is the archive that the items come from, if a new zip of them gets its password. */
async function sendItems(
  items: Entry[],
  baseName: string,
  source: ZipArchive | null = null,
  sending: Sending = 'normal',
  leftOut = 0,
) {
  const [first] = items
  const only = items.length === 1 && first?.kind === 'file' && sending !== 'zip' ? first : null
  const zipName = `${downloadedName(baseName) || t.value.downloadName}.zip`
  const baseNote = [only ? '' : passwordNote(source), leftOut ? t.value.leftOut(leftOut) : ''].filter(Boolean).join(' ')
  let note = baseNote
  const skipped: Failure[] = []
  const onSkip = sending === 'rest' ? (error: SourceError) => skipped.push(...leftBehind(error)!) : undefined
  let isSent = false

  const send = async ({ signal, onProgress, onTotal, onBytes }: JobOptions) => {
    const found = only ? null : await withoutSystemFiles(items, signal)
    if (found) note = [baseNote, systemNote(found.leftOut)].filter(Boolean).join(' ')
    const [name, contents] = only
      ? [only.name, await readable(only, only.name, signal)]
      : [zipName, await zipFile(zipName, found?.items ?? items, { source, onSkip, onUnnamed: skipUnnamed(skipped), onProgress, onTotal, onBytes }).read(signal)]
    const isSkipped = ({ file, path }: FoundFile) => skipped.some((item) => item.name === [...path, file.name].join('/'))
    const included = (await filesIn(items)).filter((found) => !isSkipped(found))
    if (skipped.length && !included.length) return skipped
    const edits = current.value?.onDisk ? [] : included.flatMap(({ file }) => editsOf(file))
    const prepared = new File([contents], name, { type: 'application/octet-stream' })
    const { file, place } = await chooseFor(prepared, signal)
    if (place === 'cancelled') return []
    const downloadAsZip = () => sendItems(items, baseName, source, 'zip', leftOut)
    isSent = await deliver(file, place, edits, { what: count(items), note, downloadAsZip }, signal)
    return isSent ? skipped : []
  }
  const action = (options: JobOptions) =>
    send(options).catch((error: unknown) => {
      if (error instanceof SourceError) return leftBehind(error)!
      throw error
    })
  const others = { label: t.value.downloadOthers, run: () => sendItems(items, baseName, source, 'rest', leftOut) }
  await runJob(t.value.preparingDownload, null, action, {
    problem: () => (isSent ? withNote(t.value.downloadedRest, note) : undefined),
    failed: () => (only || sending === 'rest' || isSent ? undefined : others),
  })
}

export const useFiles = () => ({
  locations, current, path, entries, listProblem, loading, loadingDetails, selected, opened, openedIsOutdated, showsContents, job, notice, editorChanged,
  here, archive, archiveChanged, container, outerContainer, selection, arrived, unsaved, supportsDisk, inTrash, atTrashTop, archiveRisks, systemFiles, incomplete, unnamed, downloadsToCheck, downloadNotes, editedIn, editedHere,
  offerReload, refresh, retry, allowAccess, chooseAgain, goTo, goToStart, goUp, open, openResult, openRisk, openAttachment, closeFile, mayCloseEditor,
  restoreLocations, addDiskFolder, labelLocation, removeLocation, openUploads, openFolderCopy, bringBack, closeAll, undownloaded, changedZips,
  canRemoveCopies, removeCopies, openSide, copyMissingFiles, saveChecksumList, createFolder, createFolderIn, createText, addPasted, addEntries, addDropped, rename, renameSeveral, remove, lastStep, undoLast, restore, emptyOpenTrash, removeIncomplete, transfer, extract, createZip, joinPieces, combinePdfs, newPdfProblem, savePdfCopy, saveJpg, savePictures, convertPictures, copyWithoutDetails, saveFile, saveOpened, makeOpened, isBlocked, isJustSaved, saveZip, downloadItems, downloadEdited, confirmDownloads, denyDownloads,
})
