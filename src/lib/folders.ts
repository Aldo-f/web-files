import { markInUse, withLock } from './locks'
import { exactRules, isGitName, isLongName, NameSet } from './names'

export type ByteSink = WritableStream<Uint8Array<ArrayBuffer>>

export interface FileEntry {
  kind: 'file'
  name: string
  /** Null when the browser could not read the file's details. */
  size: number | null
  modified: Date | null
  /** Only while the size and date aren't read yet: reads them into this entry. */
  load?(): Promise<void>
  read(signal?: AbortSignal): Promise<File>
  /** Streams the contents without closing the target, so large files never fill memory. */
  writeTo(target: ByteSink, signal?: AbortSignal): Promise<void>
  /** Only for a file on disk: another value when another program changed it. */
  version?(): Promise<string>
  /** Only for a file on disk: the folder that the user added. */
  added?: DiskFolder
}

export interface FolderEntry {
  kind: 'directory'
  name: string
  open(): Promise<Folder>
  /** Only for a folder on disk: the folder that the user added. */
  added?: DiskFolder
}

export type Entry = FileEntry | FolderEntry

/** Something already has the name of a new file or folder. */
export class NameTakenError extends Error {}

/** Writing a new file stopped halfway, and the empty or partial file could not be removed. */
export class UnfinishedFileError extends Error {
  constructor(
    readonly file: string,
    override readonly cause: unknown,
  ) {
    super(file)
  }
}

/** The disk doesn't let this user look in a folder. */
export class NoReadAccessError extends Error {}

/** Another program changed a file while the app was copying it. */
export class ChangedError extends Error {}

/** Writing a file failed that is too large for a disk with FAT32. */
export class LargeFileError extends Error {
  constructor(override readonly cause: unknown) {
    super('Large file')
  }
}

/** The browser can't write a file with such a long name. */
export class LongNameError extends Error {}

/** The browser refuses this name or kind of file. */
export class BadNameError extends Error {}

/** A file whose contents can't be read, such as one that was deleted after the page got it. */
export class SourceError extends Error {
  constructor(
    readonly file: string,
    override readonly cause: unknown,
  ) {
    super('Unreadable')
  }
}

/** The browser didn't say if a file was moved, so it can be in either place. */
export class UnclearMoveError extends Error {
  constructor(override readonly cause: unknown) {
    super('Unclear')
  }
}

/** Not in the standard yet, and browsers can refuse it. */
interface MovableHandle extends FileSystemFileHandle {
  move?(folder: FileSystemDirectoryHandle, name: string): Promise<void>
}

/** The browser never lets a site make something with this name. */
export class RefusedNameError extends Error {}

/** The user withdrew access to a folder while the app was using it. */
export class AccessLostError extends Error {}

/** A folder can't be reached any more, such as on a USB stick that was pulled out. */
export class DiskGoneError extends Error {
  constructor(readonly folder: string) {
    super(folder)
  }
}

export interface ListOptions {
  onlyNames?: boolean
}

export interface Folder {
  readonly name: string
  /** How many items `list` left out last time, because the browser can't read their names. */
  readonly unnamed?: number
  /** With `onlyNames`, files on a disk have no size and date yet, because reading those takes long. */
  list(options?: ListOptions): Promise<Entry[]>
  names(): Promise<string[]>
  /** Names that follow the rules of this folder. */
  nameSet(names?: Iterable<string>): NameSet
  /** Asks for edit access when needed. Must run soon after a click. */
  allowChanges(): Promise<boolean>
  /** Makes a new folder. Fails with a `NameTakenError` when something has this name. */
  createFolder(name: string): Promise<Folder>
  /** Writes a new file. Fails with a `NameTakenError` when something has this name. */
  createFile(name: string, entry: FileEntry, signal?: AbortSignal): Promise<void>
  /** Writes a file, replacing the contents when the name already exists. */
  put(name: string, entry: FileEntry, signal?: AbortSignal): Promise<void>
  /** Removes a file, or a folder with everything in it. */
  remove(name: string): Promise<void>
  /**
   * Removes a file or an empty folder, and fails for a folder that still has something in it.
   * The browser leaves some files out of `list`, such as .lnk and desktop.ini, so a folder can
   * hold more than this app knows about.
   */
  removeSingle(name: string): Promise<void>
  /** True for the folder itself and for everything below it. */
  contains(other: Folder): Promise<boolean>
}

/** Reads the sizes and dates that these entries don't have yet. */
export async function loadDetails(entries: Entry[]) {
  await Promise.all(entries.map((entry) => (entry.kind === 'file' ? entry.load?.() : undefined)))
}

/** The browser gives a TypeError for a name, but also for things such as reading a file that is gone. */
const named = <T>(step: Promise<T>): Promise<T> =>
  step.catch((error: unknown) => {
    throw error instanceof TypeError ? new BadNameError() : error
  })

const unreadable = () => new DOMException('Unreadable', 'NotReadableError')

/** Why a file can't be read, or null when it can. */
export async function readProblem(file: File): Promise<unknown> {
  try {
    await file.slice(0, 1).arrayBuffer()
    return null
  } catch (error) {
    // Firefox says this about a file that is gone.
    return isError(error, 'AbortError') ? unreadable() : error
  }
}

/** The reason when `error` came from reading the file, or else null. A stream only says "network error". */
export async function sourceProblem(file: File, error: unknown): Promise<unknown> {
  const isReading = error instanceof TypeError || isError(error, 'NotReadableError')
  return (await readProblem(file)) ?? (isReading ? unreadable() : null)
}

export function fileEntry(file: File, name = file.name): FileEntry {
  return {
    kind: 'file',
    name,
    size: file.size,
    modified: new Date(file.lastModified),
    read: async () => file,
    writeTo: async (target, signal) => {
      try {
        await file.stream().pipeTo(target, { signal, preventClose: true, preventAbort: true })
      } catch (error) {
        signal?.throwIfAborted()
        throw (await sourceProblem(file, error)) ?? error
      }
    },
  }
}

const isError = (error: unknown, name: string) => error instanceof DOMException && error.name === name

/**
 * Something is left in a folder that should be removed. The browser gives the second error for a
 * folder that only has a link to something that is gone.
 */
export const isNotEmpty = (error: unknown) =>
  isError(error, 'InvalidModificationError') || isError(error, 'InvalidStateError')

/** USB sticks with FAT32 keep the time in steps of 2 seconds, so the size helps there. */
export const versionOf = ({ size, lastModified }: Pick<File, 'size' | 'lastModified'>) =>
  `${size} ${lastModified}`

/** Pauses in milliseconds. After Stop, the browser can hold on to a file a little longer. */
const RETRIES = [50, 150, 300]
/** Milliseconds that a step may take to end by itself after Stop. */
const STOP_LIMIT = 400
const ABORT_LIMIT = 200
const ACCESS_CHECK = 2000
/** Moving takes no time on one disk, but the browser can wait for a check of the file. */
const MOVE_LIMIT = 5000

const pause = (time: number) => new Promise<void>((done) => setTimeout(done, time))

/**
 * Waits for a step on disk, but not for ever. The browser never answers a write that was going
 * on when the user withdrew access, and then Stop would not work either.
 */
async function answered<T>(
  step: Promise<T>,
  root: FileSystemDirectoryHandle,
  mode: 'read' | 'readwrite',
  signal?: AbortSignal,
  limit?: number,
): Promise<T> {
  let stop = () => {}
  let ending: ReturnType<typeof setTimeout> | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  const givenUp = new Promise<never>((_, reject) => {
    if (limit) ending = setTimeout(() => reject(new DOMException('No answer', 'TimeoutError')), limit)
    stop = () => void pause(STOP_LIMIT).then(() => reject(signal!.reason))
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop)
    timer = setInterval(async () => {
      const access = await root.queryPermission({ mode }).catch(() => null)
      if (access && access !== 'granted') reject(new AccessLostError())
    }, ACCESS_CHECK)
  })
  try {
    return await Promise.race([step, givenUp])
  } finally {
    clearInterval(timer)
    clearTimeout(ending)
    signal?.removeEventListener('abort', stop)
  }
}

/**
 * Removes something the app just made, and returns if that worked. A folder that got contents
 * from another program stays, because that isn't ours to remove.
 */
export async function removeMade(folder: Folder, name: string): Promise<boolean> {
  for (const time of [...RETRIES, null]) {
    try {
      await folder.removeSingle(name)
      return true
    } catch (error) {
      if (isError(error, 'NotFoundError') || isNotEmpty(error)) return true
      if (time === null || !isError(error, 'NoModificationAllowedError')) return false
      await pause(time)
    }
  }
  return false
}

/**
 * Chromium can say that everything is written while the last part is still going on. When that part
 * fails, such as on a full disk, only the stream knows the reason.
 */
async function realError(writable: WritableStream, error: unknown): Promise<unknown> {
  if (writable.locked) return error
  const writer = writable.getWriter()
  const reason = writer.closed.then(() => error, (stored: unknown) => stored ?? error)
  const found = await Promise.race([reason, pause(0).then(() => error)])
  writer.releaseLock()
  return found
}

/** The first size in bytes that FAT32 can't hold. */
const FAT32_LIMIT = 2 ** 32

/** These have a clear cause that has nothing to do with the size. */
const OTHER_CAUSES = ['NotFoundError', 'NotAllowedError', 'NotReadableError', 'NoModificationAllowedError']

const isAboutSize = (error: unknown) =>
  error instanceof TypeError || (error instanceof DOMException && !OTHER_CAUSES.includes(error.name))

/** `onBytes` also hears about the part that fails. */
async function writeCounted(entry: FileEntry, target: ByteSink, onBytes: (count: number) => void, signal?: AbortSignal) {
  const writer = target.getWriter()
  const write = (part: Uint8Array<ArrayBuffer>) => {
    onBytes(part.byteLength)
    return writer.write(part)
  }
  try {
    await entry.writeTo(new WritableStream({ write }), signal)
  } finally {
    writer.releaseLock()
  }
}

/** The same file, that tells how much of it is written. */
export const countedFile = (entry: FileEntry, onBytes: (count: number) => void): FileEntry => ({
  ...entry,
  writeTo: (target, signal) => writeCounted(entry, target, onBytes, signal),
})

/** The lock for writing to a file with this name. */
export const writing = (name: string) => `write ${name}`

async function write(
  handle: FileSystemFileHandle,
  root: FileSystemDirectoryHandle,
  entry: FileEntry,
  signal?: AbortSignal,
) {
  const wait = <T>(step: Promise<T>) => answered(step, root, 'readwrite', signal)
  // The browser writes to a temporary file and swaps it in on close,
  // so an existing file stays intact when something goes wrong.
  const release = await markInUse(writing(handle.name), signal)
  const opening = handle.createWritable().catch((error: unknown) => {
    throw isError(error, 'InvalidStateError') && isLongName(handle.name) ? new LongNameError(handle.name) : error
  })
  const abort = async () => (await opening).abort()
  let writable: FileSystemWritableFileStream | undefined
  let size = entry.size ?? 0
  try {
    writable = await wait(opening)
    const isKnown = entry.size !== null
    // The size of a new zip is only known while it is written.
    await wait(isKnown ? entry.writeTo(writable, signal) : writeCounted(entry, writable, (count) => (size += count), signal))
    signal?.throwIfAborted()
    await wait(writable.close())
    release()
  } catch (error) {
    const reason = writable && !signal?.aborted ? await realError(writable, error) : error
    // This can wait for ever too, for the same write. Until then, the file stays in use.
    const aborting = abort().catch(() => {}).then(release)
    await Promise.race([aborting, pause(ABORT_LIMIT)])
    throw writable && !signal?.aborted && size >= FAT32_LIMIT && isAboutSize(reason) ? new LargeFileError(reason) : reason
  }
}

/** A real folder on this PC. Changes are made on disk straight away. */
export class DiskFolder implements Folder {
  readonly name: string
  unnamed = 0

  constructor(
    readonly handle: FileSystemDirectoryHandle,
    /** The folder the user picked. Permissions are granted on this one. */
    readonly root: FileSystemDirectoryHandle = handle,
  ) {
    this.name = handle.name
  }

  async list({ onlyNames = false }: ListOptions = {}): Promise<Entry[]> {
    const entries: Entry[] = []
    let unnamed = 0
    for await (const child of this.children()) {
      // On Linux a name can have bytes that are not text. The browser gives "" and refuses every action.
      if (!child.name) {
        unnamed++
        continue
      }
      entries.push(
        child.kind === 'directory'
          ? this.folderEntry(child as FileSystemDirectoryHandle)
          : this.diskFileEntry(child as FileSystemFileHandle),
      )
    }
    this.unnamed = unnamed
    if (!onlyNames) await loadDetails(entries)
    return entries
  }

  async names(): Promise<string[]> {
    const names: string[] = []
    for await (const { name } of this.children()) if (name) names.push(name)
    return names
  }

  /** The browser doesn't say which names the disk sees as equal, so this is the careful answer. */
  nameSet(names?: Iterable<string>): NameSet {
    return new NameSet(names)
  }

  async allowChanges(): Promise<boolean> {
    if ((await this.root.queryPermission({ mode: 'readwrite' })) === 'granted') return true
    return (await this.root.requestPermission({ mode: 'readwrite' })) === 'granted'
  }

  async createFolder(name: string): Promise<DiskFolder> {
    return this.orLost(this.claim(name, () => this.openFolder(name)))
  }

  /** The folder that the user added, which can be this one. */
  get addedFolder(): DiskFolder {
    return this.handle === this.root ? this : new DiskFolder(this.root)
  }

  /** Why nothing works in this folder any more, or null when it can still be read. */
  async whyLost(): Promise<AccessLostError | DiskGoneError | null> {
    for (const handle of new Set([this.root, this.handle])) {
      try {
        await handle.values().next()
      } catch (error) {
        if (isError(error, 'NotAllowedError')) return new AccessLostError()
        // This folder is there, but nobody may look in it.
        if (!isError(error, 'NoModificationAllowedError')) return new DiskGoneError(handle.name)
      }
    }
    return null
  }

  /** After a problem, gives the reason that goes for the whole folder when there is one. */
  private async orLost<T>(step: Promise<T>, signal?: AbortSignal): Promise<T> {
    try {
      return await step
    } catch (error) {
      if (signal?.aborted || error instanceof NameTakenError) throw error
      const lost = await this.whyLost()
      if (!lost) throw error
      throw error instanceof UnfinishedFileError ? new UnfinishedFileError(error.file, lost) : lost
    }
  }

  /** Opens a folder, and makes it when it is missing. */
  async openFolder(name: string): Promise<DiskFolder> {
    const handle = await named(this.handle.getDirectoryHandle(name, { create: true }))
    return new DiskFolder(handle, this.root)
  }

  /**
   * Null when there is no folder with this name. Reading the list fails when this folder itself is
   * gone, such as on a USB stick that was pulled out.
   */
  async findFolder(name: string): Promise<DiskFolder | null> {
    if (!(await this.names()).includes(name)) return null
    return new DiskFolder(await this.handle.getDirectoryHandle(name), this.root)
  }

  async createFile(name: string, entry: FileEntry, signal?: AbortSignal): Promise<void> {
    await this.orLost(this.writeNew(name, entry, signal), signal)
  }

  private async writeNew(name: string, entry: FileEntry, signal?: AbortSignal) {
    const make = () => this.handle.getFileHandle(name, { create: true })
    const handle = await this.claim(name, make, signal)
    try {
      await write(handle, this.root, entry, signal)
    } catch (error) {
      throw (await removeMade(this, name)) ? error : new UnfinishedFileError(name, error)
    }
  }

  /**
   * Moves a file without copying it, so it keeps its date and needs no space. Returns false when
   * the browser can't do that. Then nothing has changed.
   */
  async moveFile(name: string, target: DiskFolder, newName: string, signal?: AbortSignal): Promise<boolean> {
    // Not the handle of an entry, because that one would follow the file.
    const handle: MovableHandle = await this.handle.getFileHandle(name)
    if (!handle.move) return false
    let isStarted = false
    const move = async () => {
      isStarted = true
      return handle.move!(target.handle, newName).then(
        () => true,
        () => false,
      )
    }
    try {
      // The browser would replace a file with this name without an error, so this checks it first.
      return await target.orLost(target.claim(newName, move, signal, MOVE_LIMIT), signal)
    } catch (error) {
      throw isStarted ? new UnclearMoveError(error) : error
    }
  }

  async put(name: string, entry: FileEntry, signal?: AbortSignal): Promise<void> {
    await this.orLost(this.replace(name, entry, signal), signal)
  }

  private async replace(name: string, entry: FileEntry, signal?: AbortSignal) {
    const handle = await named(this.handle.getFileHandle(name)).catch((error: unknown) => {
      if (isError(error, 'NotFoundError')) return null
      throw error
    })
    if (handle) await write(handle, this.root, entry, signal)
    else await this.writeNew(name, entry, signal)
  }

  /** The path of the first thing called .git in this folder, or null. */
  async findGit(signal?: AbortSignal): Promise<string | null> {
    for await (const child of this.children()) {
      signal?.throwIfAborted()
      if (isGitName(child.name)) return child.name
      if (child.kind !== 'directory') continue
      const inner = await new DiskFolder(child as FileSystemDirectoryHandle, this.root).findGit(signal)
      if (inner) return `${child.name}/${inner}`
    }
    return null
  }

  /** Null when there is no file with this name. */
  async fileNamed(name: string): Promise<File | null> {
    try {
      return await (await this.handle.getFileHandle(name)).getFile()
    } catch (error) {
      if (isError(error, 'NotFoundError')) return null
      throw error
    }
  }

  /** Null when there is no file with this name. */
  async versionOf(name: string): Promise<string | null> {
    const file = await this.fileNamed(name)
    return file && versionOf(file)
  }

  async remove(name: string): Promise<void> {
    await this.handle.removeEntry(name, { recursive: true })
  }

  async removeSingle(name: string): Promise<void> {
    await this.handle.removeEntry(name)
  }

  async contains(other: Folder): Promise<boolean> {
    return other instanceof DiskFolder && (await this.handle.resolve(other.handle)) !== null
  }

  /**
   * Makes an empty item when the name is free. Other tabs wait for that, but not for the
   * contents, because by then the name is taken.
   */
  private claim<T>(name: string, make: () => Promise<T>, signal?: AbortSignal, limit?: number): Promise<T> {
    const checkAndMake = async () => {
      await this.checkFree(name)
      return make().catch((error: unknown) => {
        throw isError(error, 'SecurityError') ? new RefusedNameError(name) : error
      })
    }
    const take = () => answered(named(checkAndMake()), this.root, 'readwrite', signal, limit)
    return withLock('new name', take, signal)
  }

  /** Asks the disk itself, because each disk has its own rules for which names are equal. */
  private async checkFree(name: string): Promise<void> {
    try {
      await this.handle.getFileHandle(name)
    } catch (error) {
      if (isError(error, 'NotFoundError')) return
      // A folder has this name.
      if (!isError(error, 'TypeMismatchError')) throw error
    }
    throw new NameTakenError(name)
  }

  /** The browser uses one error for a folder without read access and for a file in use. */
  private async *children() {
    try {
      yield* this.handle.values()
    } catch (error) {
      throw isError(error, 'NoModificationAllowedError') ? new NoReadAccessError(this.name) : error
    }
  }

  private folderEntry(handle: FileSystemDirectoryHandle): FolderEntry {
    return {
      kind: 'directory',
      name: handle.name,
      open: async () => new DiskFolder(handle, this.root),
      added: new DiskFolder(this.root),
    }
  }

  private diskFileEntry(handle: FileSystemFileHandle): FileEntry {
    const version = async () => versionOf(await handle.getFile())
    let loading: Promise<void> | undefined
    const load = async () => {
      const file = await handle.getFile().catch(() => null)
      if (file) Object.assign(entry, { size: file.size, modified: new Date(file.lastModified) })
      delete entry.load
    }
    const entry: FileEntry = {
      kind: 'file',
      name: handle.name,
      size: null,
      modified: null,
      load: () => (loading ??= load()),
      read: () => handle.getFile(),
      writeTo: async (target, signal) => {
        const contents = await handle.getFile()
        const before = versionOf(contents)
        // Also after an error, because the browser can stop when the file changes.
        const checkUnchanged = async () => {
          if (signal?.aborted) return
          const after = await version().catch(() => before)
          if (after !== before) throw new ChangedError()
        }
        try {
          await answered(fileEntry(contents).writeTo(target, signal), this.root, 'read', signal)
        } catch (error) {
          await checkUnchanged()
          throw error
        }
        await checkUnchanged()
      },
      version,
      added: new DiskFolder(this.root),
    }
    return entry
  }
}

/**
 * A working copy in memory: uploaded files, or the contents of a zip. It only refers
 * to the original contents, so editing it never touches the originals.
 */
export class MemoryFolder implements Folder {
  /** One list, so a file and a folder never have the same name. */
  private readonly items = new Map<string, FileEntry | MemoryFolder>()
  /** Only kept while an archive is read. Any other change makes it out of date. */
  private claimed: NameSet | null = null
  unnamed = 0

  /** Pass a function for a name that follows the language of the app. */
  constructor(private readonly label: string | (() => string)) {}

  get name(): string {
    return typeof this.label === 'string' ? this.label : this.label()
  }

  async list(): Promise<Entry[]> {
    const folders: FolderEntry[] = []
    const files: FileEntry[] = []
    for (const item of this.items.values()) {
      if (item instanceof MemoryFolder) {
        folders.push({ kind: 'directory', name: item.name, open: async () => item })
      } else files.push(item)
    }
    return [...folders, ...files]
  }

  async names(): Promise<string[]> {
    return [...this.items.keys()]
  }

  nameSet(names?: Iterable<string>): NameSet {
    return new NameSet(names, exactRules)
  }

  async allowChanges(): Promise<boolean> {
    return true
  }

  async createFolder(name: string): Promise<MemoryFolder> {
    this.checkFree(name)
    return this.descend([name])
  }

  async createFile(name: string, entry: FileEntry): Promise<void> {
    this.checkFree(name)
    await this.put(name, entry)
  }

  async put(name: string, entry: FileEntry): Promise<void> {
    if (this.items.get(name) instanceof MemoryFolder) throw new NameTakenError(name)
    // The working copy has its own life, also when the file on disk is changed or gone.
    this.items.set(name, { ...entry, name, version: undefined, added: undefined })
    this.claimed = null
  }

  async remove(name: string): Promise<void> {
    this.items.delete(name)
    this.claimed = null
  }

  async removeSingle(name: string): Promise<void> {
    const item = this.items.get(name)
    if (item instanceof MemoryFolder && item.items.size) {
      throw new DOMException('Not empty', 'InvalidModificationError')
    }
    await this.remove(name)
  }

  async contains(other: Folder): Promise<boolean> {
    if (other === this) return true
    for (const item of this.items.values()) {
      if (item instanceof MemoryFolder && (await item.contains(other))) return true
    }
    return false
  }

  private checkFree(name: string) {
    if (this.items.has(name)) throw new NameTakenError(name)
  }

  /** Adds a file under a path, creating the folders on the way. Never replaces a file. */
  add(path: string[], entry: FileEntry) {
    const folder = this.descend(path)
    const name = folder.freeName(entry.name)
    folder.items.set(name, { ...entry, name })
  }

  private freeName(name: string): string {
    this.claimed ??= this.nameSet(this.items.keys())
    return this.claimed.claim(name)
  }

  /** Opens the folder at a path, creating what is missing. A file that is in the way gets a number. */
  descend(path: string[]): MemoryFolder {
    return path.reduce<MemoryFolder>((folder, name) => folder.subfolder(name), this)
  }

  private subfolder(name: string): MemoryFolder {
    const known = this.items.get(name)
    if (known instanceof MemoryFolder) return known
    if (known) {
      const free = this.freeName(name)
      this.items.set(free, { ...known, name: free })
    } else this.claimed?.add(name)
    const child = new MemoryFolder(name)
    this.items.set(name, child)
    return child
  }
}

/** Builds a working copy from a folder chosen with a folder input. */
export function folderFromFiles(name: string, files: Iterable<File>): MemoryFolder {
  const root = new MemoryFolder(name)
  for (const file of files) {
    // "Downloads/sub/file.txt": drop the picked folder itself and the file name.
    root.add(file.webkitRelativePath.split('/').slice(1, -1), fileEntry(file))
  }
  return root
}
