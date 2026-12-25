import { computed, ref, shallowRef } from 'vue'
import { type Edit, editsOf, filesIn, type FoundFile, isEdited } from '@/lib/edits'
import type { Entry, Folder } from '@/lib/folders'
import type { Level } from '@/lib/search'
import type { ZipArchive } from '@/lib/zip'

/**
 * Files given to the browser with changes that only exist here. A page can't see whether the
 * browser saved or blocked them, so the person has to say that they arrived.
 */
export interface SentDownload {
  name: string
  edits: Edit[]
  note?: string
}

/** Edits of files that are kept somewhere else now, such as on this PC. */
export function keepEdits(edits: Edit[]) {
  for (const edit of edits) edit.kept = true
}

export const editsIn = async (items: Entry[]) => (await filesIn(items)).flatMap(({ file }) => editsOf(file))

/**
 * The only place that changes what is known about unsaved work: text in the editor, edits in zips
 * that aren't written back, and files in working copies that aren't downloaded. The marks on the
 * files themselves are in `lib/edits`, because those go along when a file is moved or copied.
 */
export function createUnsaved<Place extends { folder: Folder; onDisk: boolean }>(places: () => readonly Place[]) {
  /** Text typed in the editor that has not been saved yet. The pane sets this. */
  const editorChanged = ref(false)
  /** Zips with edits that are not written back yet. */
  const changedZips = shallowRef<ReadonlySet<ZipArchive>>(new Set())
  /** Changed files in each working copy that have not been downloaded yet. */
  const undownloaded = shallowRef<ReadonlyMap<Place, FoundFile[]>>(new Map())
  const sent = shallowRef<readonly SentDownload[]>([])

  const unsaved = computed(() => editorChanged.value || changedZips.value.size > 0 || undownloaded.value.size > 0)
  /** Leaves out what was saved again or deleted since: an answer can't settle that. */
  const unconfirmed = computed(() => {
    const waiting = new Set([...undownloaded.value.values()].flat().flatMap(({ file }) => editsOf(file)))
    return sent.value.filter(({ edits }) => edits.some((edit) => waiting.has(edit)))
  })

  const editedIn = (place: Place | null) =>
    (place && undownloaded.value.get(place)?.filter(({ file }) => isEdited(file))) ?? []

  const editsAt = (place: Place) => undownloaded.value.get(place)?.flatMap(({ file }) => editsOf(file)) ?? []

  /** Looks again which changes only exist here. Closing the tab can't wait for this, so it is kept. */
  async function findUndownloaded() {
    const found = new Map<Place, FoundFile[]>()
    for (const place of places()) {
      if (place.onDisk) continue
      const changed = (await filesIn(await place.folder.list())).filter(({ file }) => editsOf(file).length)
      if (changed.length) found.set(place, changed)
    }
    undownloaded.value = found
  }

  /** Something in the zip of this level was changed. */
  function markChanged(level: Level | null) {
    if (level?.archive) changedZips.value = new Set([...changedZips.value, level.archive])
  }

  /** These zips are saved, or closed after the person agreed to lose the edits. */
  function forgetZips(zips: ZipArchive[]) {
    changedZips.value = new Set([...changedZips.value].filter((zip) => !zips.includes(zip)))
  }

  /** Everything that exists only here, except the edits in the zip that is being saved. */
  async function onlyHere(saving?: ZipArchive) {
    const zips = [...changedZips.value].filter((zip) => zip !== saving)
    const inZips = await Promise.all(zips.map(async (zip) => filesIn(await zip.root.list())))
    return [...undownloaded.value.values(), ...inZips].flat().map(({ file }) => file)
  }

  function markSent(download: SentDownload) {
    if (download.edits.length) sent.value = [...sent.value, download]
  }

  /** Only these versions are safe. What was changed after the download still counts. */
  async function confirmSent() {
    keepEdits(unconfirmed.value.flatMap(({ edits }) => edits))
    sent.value = []
    await findUndownloaded()
  }

  /** The downloads didn't arrive, so their edits still only exist here. */
  function denySent() {
    sent.value = []
  }

  /** The person agreed to lose everything. */
  function forgetAll() {
    editorChanged.value = false
    changedZips.value = new Set()
    sent.value = []
  }

  return {
    editorChanged,
    changedZips: computed(() => changedZips.value),
    undownloaded: computed(() => undownloaded.value),
    unsaved,
    unconfirmed,
    editedIn,
    editsAt,
    findUndownloaded,
    markChanged,
    forgetZips,
    onlyHere,
    markSent,
    confirmSent,
    denySent,
    forgetAll,
  }
}
