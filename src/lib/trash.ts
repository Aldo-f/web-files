import { t } from '@/i18n'
import { AccessLostError, DiskFolder, fileEntry, MemoryFolder, type Entry, type Folder } from './folders'
import { whenUnused, withLock } from './locks'
import { NameSet, sameName } from './names'
import { deleteEntries, makeNew, moveEntries, type Failure, type JobOptions } from './operations'

/** Holds deleted files, at the top of an added folder. The name is the same in every language. */
export const TRASH = 'Deleted files (Web Files)'
/** Older versions used this name. Such a folder stays where it is until it is empty. */
export const OLD_TRASH = 'Web Files - Deleted'

export const isTrashName = (name: string) => name === TRASH || name === OLD_TRASH

/** Tells where the files of one deletion came from. It is in the folder of that deletion. */
export const ORIGIN = 'web-files-origin.json'
const MAX_ORIGIN_SIZE = 100_000

/** A folder in the deleted files, or the folder for deleted files itself. */
export interface TrashPlace {
  /** The folder that holds the deleted files. Null when the user added only the deleted files. */
  base: DiskFolder | null
  trash: DiskFolder
  /** The folder of one deletion, and the opened folders below it. */
  inside: DiskFolder[]
}

/** Null when these folders, from the added folder to the open one, are not in the deleted files. */
export function trashPlaceOf(folders: Folder[]): TrashPlace | null {
  const onDisk = folders.filter((folder) => folder instanceof DiskFolder)
  const index = onDisk.findIndex(({ name }) => isTrashName(name))
  if (index < 0 || onDisk.length < folders.length) return null
  return { base: onDisk[index - 1] ?? null, trash: onDisk[index]!, inside: onDisk.slice(index + 1) }
}

/** The path from the folder that holds the deleted files. Null for a deletion by an older version. */
export async function originOf(deletion: DiskFolder): Promise<string[] | null> {
  if (!(await deletion.names()).includes(ORIGIN)) return null
  const file = await deletion.fileNamed(ORIGIN).catch((error: unknown) => {
    if (error instanceof DOMException && error.name === 'TypeMismatchError') return null
    throw error
  })
  if (!file || file.size > MAX_ORIGIN_SIZE) return null
  const text = await file.text()
  try {
    const { from } = JSON.parse(text)
    return Array.isArray(from) && from.every((name) => typeof name === 'string' && name) ? from : null
  } catch {
    // The user's own file can have this name.
    return null
  }
}

/** The entries of an open folder, without the file that this app added. */
export async function withoutOrigin(folders: Folder[], entries: Entry[]): Promise<Entry[]> {
  if (!entries.some(({ name }) => name === ORIGIN)) return entries
  const inside = trashPlaceOf(folders)?.inside ?? []
  if (inside.length !== 1 || !(await originOf(inside[0]!).catch(() => null))) return entries
  return entries.filter(({ name }) => name !== ORIGIN)
}

/** Only one tab at a time fills, restores or deletes the folder of one deletion. */
export const usingDeletion = (name: string) => `deletion ${name}`

/** Deletes for good, but not what another tab is moving in or out at that moment. */
export const deletableIn = ({ inside }: TrashPlace, folder: Folder): Pick<Folder, 'remove'> => ({
  remove: async (name) => {
    const isDone = await whenUnused(usingDeletion(inside[0]?.name ?? name), async () => {
      await folder.remove(name)
      return true
    }).catch(async (error: unknown) => {
      throw (folder instanceof DiskFolder && (await folder.whyLost())) || error
    })
    if (!isDone) throw new DOMException('Busy', 'NoModificationAllowedError')
  },
})

/** Deletes everything in the deleted files for good, and then the folder itself. */
export async function emptyTrash({ base, trash }: TrashPlace, options: JobOptions): Promise<Failure[]> {
  const place = { base, trash, inside: [] }
  const failures = await deleteEntries(await trash.list(), deletableIn(place, trash), options)
  if (!base) return failures
  const itself: Entry = { kind: 'directory', name: trash.name, open: async () => trash }
  // Another tab can have deleted something in the meantime.
  const remove = () =>
    withLock(TRASH, async () => {
      if (!(await trash.names()).length) await base.remove(trash.name)
    })
  return [...failures, ...(await deleteEntries([itself], { remove }))]
}

/**
 * Removes the folder of a deletion, and the folder for deleted files, when nothing is left in
 * them. Only the disk knows if they are empty, because the browser hides some files.
 */
export function tidyTrash(base: DiskFolder | null, trash: DiskFolder, deletion?: string): Promise<void> {
  // Otherwise another tab could just have made its own folder in here.
  return withLock(TRASH, async () => {
    if (deletion) await whenUnused(usingDeletion(deletion), () => tidyDeletion(trash, deletion))
    await base?.removeSingle(trash.name).catch(() => {})
  })
}

async function tidyDeletion(trash: DiskFolder, name: string) {
  const deletion = await trash.findFolder(name)
  if (!deletion) return
  const names = await deletion.names()
  if (names.length === 1 && (await originOf(deletion))) await deletion.removeSingle(ORIGIN)
  await trash.removeSingle(name).catch(() => {})
}

/** Keeps the items of one deletion together, so their names stay the same. */
export interface Trash {
  take(items: Entry[], from: Folder, options: JobOptions): Promise<Failure[]>
  restore(to: Folder, options: JobOptions): Promise<Failure[]>
  readonly canRestore: boolean
}

/** Knows what was moved. A copy whose original could not be removed has nothing to undo. */
class Moved {
  private items: { name: string; original: string }[] = []

  get canRestore() {
    return this.items.length > 0
  }

  protected moveIn(items: Entry[], from: Folder, trash: Folder, options: JobOptions) {
    const onDone: JobOptions['onDone'] = (placed) => {
      if (placed.isMoved) this.items.push({ name: placed.to, original: placed.from })
      options.onDone?.(placed)
    }
    return moveEntries(items, from, trash, { ...options, onDone })
  }

  /** `trash` is null when another program or tab removed it. */
  protected async moveBack(trash: Folder | null, to: Folder, options: JobOptions) {
    const present = (await trash?.list()) ?? []
    // The disk of a Mac can write an accent in another way than the name that was asked for.
    const find = (name: string) =>
      present.find((item) => item.name === name) ?? present.find((item) => sameName(name, item.name))
    const missing = this.items.filter(({ name }) => !find(name))
    this.items = this.items.filter(({ name }) => find(name))
    const items = this.items.flatMap(({ name }) => find(name) ?? [])
    // Trying again must not put back a second copy, so this also goes for one that stays here.
    const onDone: JobOptions['onDone'] = (placed) => {
      this.items = this.items.filter(({ name }) => find(name)?.name !== placed.from)
      options.onDone?.(placed)
    }
    const failures = trash ? await moveEntries(items, trash, to, { ...options, onDone }) : []
    const gone = missing.map(({ original }) => ({ name: original, reason: t.value.errors.notInTrash }))
    return [...gone, ...failures]
  }
}

export class MemoryTrash extends Moved implements Trash {
  private readonly folder = new MemoryFolder(TRASH)

  take(items: Entry[], from: Folder, options: JobOptions) {
    return this.moveIn(items, from, this.folder, options)
  }

  restore(to: Folder, options: JobOptions) {
    return this.moveBack(this.folder, to, options)
  }
}

export class DiskTrash extends Moved implements Trash {
  /** Such as "2026-12-12 15.04.05", in local time. */
  private name = new Date().toLocaleString('sv').replace(/:/g, '.')

  constructor(private readonly root: FileSystemDirectoryHandle) {
    super()
  }

  async take(items: Entry[], from: Folder, options: JobOptions) {
    const folder = await withLock(TRASH, () => this.create(), options.signal).catch((error: unknown) => this.explain(error))
    const move = async () => {
      await this.writeOrigin(from, folder, options.signal)
      return this.moveIn(items, from, folder, options)
    }
    try {
      return await withLock(usingDeletion(this.name), move, options.signal)
    } finally {
      await this.tidy()
    }
  }

  async restore(to: Folder, options: JobOptions) {
    const folder = await this.find().catch((error: unknown) => this.explain(error))
    try {
      const move = () => this.moveBack(folder, to, options)
      return await withLock(usingDeletion(this.name), move, options.signal)
    } finally {
      await this.tidy()
    }
  }

  private async explain(error: unknown): Promise<never> {
    throw (await new DiskFolder(this.root).whyLost()) ?? error
  }

  private async create() {
    const trash = await new DiskFolder(this.root).openFolder(TRASH)
    const taken = new NameSet(await trash.names())
    // Two deletions in the same second must not end up together, also not from two tabs.
    this.name = await makeNew(this.name, taken, (name) => trash.createFolder(name), true)
    return trash.openFolder(this.name)
  }

  /** Before the files, so they can also be restored when the tab closes halfway. */
  private async writeOrigin(from: Folder, folder: DiskFolder, signal?: AbortSignal) {
    const path = from instanceof DiskFolder && (await this.root.resolve(from.handle))
    if (!path) return
    const file = new File([JSON.stringify({ from: path })], ORIGIN)
    try {
      await folder.createFile(ORIGIN, fileEntry(file), signal)
    } catch (error) {
      if (signal?.aborted || error instanceof AccessLostError) throw error
      // Without it, Restore asks for the place.
    }
  }

  private async find() {
    const trash = await new DiskFolder(this.root).findFolder(TRASH)
    return (await trash?.findFolder(this.name)) ?? null
  }

  /** The result of the job matters more than an empty folder that stays. */
  private async tidy() {
    const root = new DiskFolder(this.root)
    const trash = await root.findFolder(TRASH).catch(() => null)
    if (trash) await tidyTrash(root, trash, this.name).catch(() => {})
  }
}
