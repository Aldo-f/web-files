import {
  BlobReader,
  BlobWriter,
  configure,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ERR_AMBIGUOUS_ARCHIVE,
  ERR_INVALID_PASSWORD,
  WARNING_MISMATCHED_LOCAL_FILE_HEADER_BIT_FLAG as DIFFERENT_FLAGS,
  ZipReader,
  ZipWriter,
  type DirectoryEntry as ZipFolderEntry,
  type EntryGetDataCheckPasswordOptions,
  type FileEntry as ZipFileEntry,
} from '@zip.js/zip.js'
import { shallowRef } from 'vue'
import {
  AccessLostError,
  MemoryFolder,
  readProblem,
  SourceError,
  sourceProblem,
  type ByteSink,
  type Entry,
  type FileEntry,
} from './folders'
import { safeName } from './names'
import type { JobOptions, Progress } from './operations'
import { passwordForms } from './passwords'
import type { FailedItem } from './sevenZip'
import { Counter, FileMeter } from './totals'

// The browser already decompresses off the main thread, and the content security
// policy of this app blocks workers.
configure({ useWebWorkers: false, useCompressionStream: true })

/** The compression methods that zip.js can read: none, Deflate and Deflate64. */
const METHODS = new Set([0, 8, 9])

interface Encryption {
  /** The form of the password that the original used, so the same programs open the saved zip. */
  rawPassword: Uint8Array
  /** The older zip encryption. Kept when every file used it, so the same programs open it. */
  zipCrypto: boolean
}

interface ContentsOptions {
  isZip?: boolean
  password?: string
  hidesNames?: boolean
  links?: number
  failed?: FailedItem[]
}

/** `unsure`: the password seemed right, but the contents can't be read with it. */
export type UnlockResult = 'open' | 'wrong' | 'unsure'

export interface UnlockOptions {
  signal?: AbortSignal
  /** Gets a number from 0 to 1. */
  onProgress?(part: number): void
}

/** Archive paths are untrusted: drop anything that could climb out of the folder. */
export function zipPath(filename: string): string[] {
  return filename
    .split(/[/\\]/)
    .filter((part) => part && part !== '.' && part !== '..')
    .map(safeName)
}

/** Each file in a zip can have its own password. */
class OtherPasswordError extends Error {
  override name = 'OtherPasswordError'
}

const aboutPassword = (error: unknown): never => {
  throw error instanceof Error && error.message === ERR_INVALID_PASSWORD ? new OtherPasswordError() : error
}

const UTF8_FLAG = 0x800

/** Whether the only difference is a flag about the letters in a name that has only plain ones. */
function isHarmless({ rawBitFlag, localDirectory, rawFilename }: ZipFileEntry): boolean {
  const difference = (localDirectory?.rawBitFlag ?? 0) ^ (rawBitFlag ?? 0)
  // The other flags that zip.js compares: encryption and where the sizes are.
  const compared = 0x1 | 0x8 | 0x40 | UTF8_FLAG
  return (difference & compared) === UTF8_FLAG && rawFilename.every((byte) => byte < 0x80)
}

/**
 * Reads a file from a zip. A zip describes each file twice, and zip.js refuses a file when the two
 * differ, because it could then look different in another program.
 */
async function readEntry<T>(
  entry: ZipFileEntry,
  target: BlobWriter | Uint8ArrayWriter | ByteSink,
  options: EntryGetDataCheckPasswordOptions,
): Promise<T> {
  try {
    return await entry.getData<T>(target, options)
  } catch (error) {
    const isAboutFlags =
      error instanceof Error &&
      error.message === ERR_AMBIGUOUS_ARCHIVE &&
      'reason' in error &&
      error.reason === DIFFERENT_FLAGS
    if (!isAboutFlags || !isHarmless(entry)) throw error
    // Nothing was written yet. Now zip.js lists all differences, instead of stopping at the first.
    const data = await entry.getData<T>(target, { ...options, checkLocalDirectory: false })
    if (entry.warnings?.some(({ reason }) => reason !== DIFFERENT_FLAGS)) throw error
    return data
  }
}

/** How many other files a refused password is tried on. More would make a typing mistake slow. */
const MAX_OTHERS = 100

const BUSY_LIMIT = 50

/** Waits a moment when the page has been busy, because the older encryption is undone in this thread. */
function pauses(): () => Promise<void> {
  let last = performance.now()
  return async () => {
    if (performance.now() - last < BUSY_LIMIT) return
    await new Promise((resolve) => setTimeout(resolve))
    last = performance.now()
  }
}

/** Tells about every file, and lets the page show it now and then, because waiting for that takes long too. */
function reports(onProgress?: (progress: Progress) => void) {
  let last = -Infinity
  return async (progress: Progress) => {
    onProgress?.(progress)
    if (performance.now() - last < BUSY_LIMIT) return
    await new Promise((resolve) => setTimeout(resolve))
    last = performance.now()
  }
}

const MAX_PRELOAD = 64 * 1024 * 1024

/** Reads a zip. Each small read of a file takes a while, so with many files it helps to read all at once. */
class ZipBytes extends BlobReader {
  private bytes: Uint8Array | null = null

  constructor(private readonly file: File) {
    super(file)
  }

  async preload() {
    if (this.file.size <= MAX_PRELOAD) this.bytes ??= new Uint8Array(await this.file.arrayBuffer())
  }

  release() {
    this.bytes = null
  }

  override async readUint8Array(offset: number, length: number): Promise<Uint8Array> {
    return this.bytes?.slice(offset, offset + length) ?? super.readUint8Array(offset, length)
  }

  override createReadable(options: { offset?: number; size?: number } = {}): ReadableStream<Uint8Array> {
    const { offset = 0, size = this.size - offset } = options
    const part = this.bytes?.slice(offset, offset + size)
    if (!part) return super.createReadable(options)
    return new ReadableStream({
      start(controller) {
        if (part.length) controller.enqueue(part)
        controller.close()
      },
    })
  }
}

/** An opened archive. Its contents can be edited; `toFile` describes the resulting zip. */
export class ZipArchive {
  /** Reactive, so warnings appear once the contents can be read. */
  readonly encryption = shallowRef<Encryption>()
  /** What was typed to open it, or '' without a password. */
  password = ''
  /** True when some files can't be read here, because of the way they are compressed. */
  hasUnknownMethod = false
  /** True when the zip itself came out of an archive with a password. */
  isSecret = false
  private readonly encrypted: ZipFileEntry[] = []
  /** Files and folders as they are in the zip itself. Anything that is added or edited isn't here. */
  private readonly files = new WeakMap<FileEntry['read'], ZipFileEntry>()
  private readonly folders = new WeakMap<object, ZipFolderEntry>()
  private comment = new Uint8Array()
  private bytes?: ZipBytes

  private constructor(
    readonly root: MemoryFolder,
    /** False for other kinds of archives and incomplete zips, which can only be saved as a new zip. */
    readonly isZip: boolean,
    /** True when the names of its files can't be seen without the password. A zip can't do that. */
    readonly hidesNames = false,
    /** The number of links in it that can't be shown. */
    readonly links = 0,
    /** The files that were left out, because they are damaged or use an unknown method. */
    readonly failed: FailedItem[] = [],
  ) {}

  /** For contents that were unpacked by another program. `password` is the one it needed, if any. */
  static fromFolder(
    root: MemoryFolder,
    { password = '', isZip = false, hidesNames = false, links = 0, failed = [] }: ContentsOptions = {},
  ): ZipArchive {
    const archive = new ZipArchive(root, isZip, hidesNames, links, failed)
    const [rawPassword] = passwordForms(password)
    if (password && rawPassword) archive.encryption.value = { rawPassword, zipCrypto: false }
    archive.password = password
    return archive
  }

  get name(): string {
    return this.root.name
  }

  get baseName(): string {
    return this.name.replace(/\.(tar\.\w+|\w+)$/i, '') || this.name
  }

  /** `name` can differ from the name of the file, for example after renaming it. */
  static async open(file: File, name = file.name, { leaveOutUnknown = false } = {}): Promise<ZipArchive> {
    // `zipPath` makes every path safe, so one odd name doesn't have to block the whole zip.
    const bytes = new ZipBytes(file)
    const reader = new ZipReader(bytes, { filenameValidation: 'tolerant' })
    const entries = await reader.getEntries()
    const unknown = new Set(entries.filter((entry) => !entry.directory && !METHODS.has(entry.compressionMethod)))
    const failed = leaveOutUnknown
      ? [...unknown].map(({ filename }): FailedItem => ({ path: filename, problem: 'unsupported' }))
      : []
    const archive = new ZipArchive(new MemoryFolder(name), !failed.length, false, 0, failed)
    archive.bytes = bytes
    archive.hasUnknownMethod = unknown.size > 0
    for (const entry of entries) {
      if (leaveOutUnknown && unknown.has(entry)) continue
      const path = zipPath(entry.filename)
      if (entry.directory) archive.folders.set(archive.root.descend(path), entry)
      else if (path.length) archive.add(path, entry)
    }
    archive.comment = new Uint8Array(reader.comment)
    return archive
  }

  get locked(): boolean {
    return this.encrypted.length > 0 && !this.encryption.value
  }

  /** True when it has a password, also before someone typed it. */
  get isProtected(): boolean {
    return this.encrypted.length > 0 || this.hasPassword
  }

  /** What comes out of it was protected, by its own password or that of an archive around it. */
  get isBehindPassword(): boolean {
    return this.isProtected || this.isSecret
  }

  /** True when its password is known, so that a new zip can get the same one. */
  get hasPassword(): boolean {
    return !!this.encryption.value
  }

  /** Windows File Explorer can't open AES, which a new zip gets unless the older encryption is kept. */
  get opensInExplorer(): boolean {
    return !this.encryption.value || this.encryption.value.zipCrypto
  }

  async unlock(password: string, options: UnlockOptions = {}): Promise<UnlockResult> {
    const results: UnlockResult[] = []
    for (const rawPassword of passwordForms(password)) {
      const result = await this.check(rawPassword, options)
      if (result === 'open') {
        this.useKey(rawPassword, password)
        return 'open'
      }
      results.push(result)
    }
    // Each file can have its own password, which can also look right for the first file.
    for (const rawPassword of passwordForms(password)) {
      if (!(await this.opensAnother(rawPassword, options.signal))) continue
      this.useKey(rawPassword, password)
      return 'open'
    }
    return results.includes('unsure') ? 'unsure' : 'wrong'
  }

  private useKey(rawPassword: Uint8Array, password: string) {
    this.encryption.value = { rawPassword, zipCrypto: this.encrypted.every((entry) => entry.zipCrypto) }
    this.password = password
  }

  /** Whether it is the password of another file than the one that was checked first. */
  private async opensAnother(rawPassword: Uint8Array, signal?: AbortSignal): Promise<boolean> {
    const first = this.firstToCheck()
    const others = this.encrypted.filter((entry) => entry !== first && entry.uncompressedSize > 0)
    for (const entry of others.slice(0, MAX_OTHERS)) {
      try {
        // Reads the whole file when the quick check accepts the password, because more checks give
        // a wrong one more chances.
        await readEntry(entry, new WritableStream(), { rawPassword, checkSignature: true, signal })
        return true
      } catch {
        signal?.throwIfAborted()
      }
    }
    return false
  }

  private firstToCheck(): ZipFileEntry {
    return this.encrypted.find((entry) => !entry.zipCrypto) ?? this.smallestToCheck()
  }

  private async check(
    rawPassword: Uint8Array,
    { signal, onProgress }: UnlockOptions,
  ): Promise<UnlockResult> {
    const checked = this.firstToCheck()
    const letPageRespond = pauses()
    try {
      await readEntry(checked, new WritableStream(), {
        rawPassword,
        checkSignature: true,
        // The quick check of AES accepts 1 in 65,536 wrong passwords, and that of the older zip
        // encryption 1 in 256. So for the older one, the checksum of the whole file is needed too.
        checkPasswordOnly: !checked.zipCrypto,
        signal,
        onprogress: async (done, total) => {
          onProgress?.(done / total)
          await letPageRespond()
        },
      })
      signal?.throwIfAborted()
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof Error && error.message === ERR_INVALID_PASSWORD) return 'wrong'
      // A DOMException comes from the browser, for example when the zip itself can't be read.
      if (!checked.zipCrypto || error instanceof DOMException) throw error
      return 'unsure'
    }
    return 'open'
  }

  /** Takes over the password of an earlier version of this zip, after saving it. */
  unlockLike(other: ZipArchive) {
    this.encryption.value = other.encryption.value
    this.password = other.password
  }

  /**
   * The zip with all edits, and with the password of `source` if that has one. What was not edited is
   * copied as it is, with its date, permissions and comment, so a damaged file doesn't get in the way.
   */
  async toFile(name = this.name, { source = this, ...reports }: SaveOptions = {}): Promise<FileEntry> {
    const { files, folders, comment, bytes } = this
    const originals = { files, folders, comment, bytes }
    return zipFile(name, await this.root.list(), { ...reports, source, originals })
  }

  /** An empty file has nothing that shows a wrong password. */
  private smallestToCheck(): ZipFileEntry {
    const filled = this.encrypted.filter((entry) => entry.uncompressedSize > 0)
    const candidates = filled.length ? filled : this.encrypted
    return candidates.reduce((a, b) => (a.compressedSize <= b.compressedSize ? a : b))
  }

  private add(path: string[], entry: ZipFileEntry) {
    const name = path[path.length - 1]!
    const options = (signal?: AbortSignal) => ({
      rawPassword: this.encryption.value?.rawPassword,
      checkSignature: true,
      signal,
    })
    if (entry.encrypted) this.encrypted.push(entry)
    const read = async (signal?: AbortSignal) =>
      new File([await readEntry<Blob>(entry, new BlobWriter(), options(signal)).catch(aboutPassword)], name, {
        lastModified: entry.lastModDate.getTime(),
      })
    this.files.set(read, entry)
    this.root.add(path.slice(0, -1), {
      kind: 'file',
      name,
      size: entry.uncompressedSize,
      modified: entry.lastModDate,
      read,
      writeTo: async (target, signal) => {
        await readEntry(entry, target, { ...options(signal), preventClose: true }).catch(aboutPassword)
      },
    })
  }
}

/** What can be copied from the zip that is saved again. */
interface Originals {
  files: WeakMap<FileEntry['read'], ZipFileEntry>
  folders: WeakMap<object, ZipFolderEntry>
  comment: Uint8Array
  bytes?: ZipBytes
}

type Reports = Pick<JobOptions, 'onProgress' | 'onTotal' | 'onBytes'>

interface SaveOptions extends Reports {
  /** The archive whose password the zip gets, if it has one. */
  source?: ZipArchive | null
}

interface ZipOptions extends SaveOptions {
  /** Called for each file that can't be read, which is then left out. Without it, the zip fails. */
  onSkip?: (error: SourceError) => void
  /** Called for each folder with items whose names can't be read. */
  onUnnamed?: (path: string, count: number) => void
  originals?: Originals
}

/** Describes a zip of these entries. It is built when it is read or written. */
export function zipFile(name: string, entries: Entry[], options: ZipOptions = {}): FileEntry {
  const { source, originals } = options
  const encryption = source?.encryption.value
  const build = async (target: ByteSink | BlobWriter, signal?: AbortSignal) => {
    const writer = new ZipWriter(target, { ...encryption, preventClose: true, signal })
    const counter = new Counter()
    if (options.onTotal) void counter.count(entries).then((total) => total && options.onTotal?.(total))
    try {
      // When this fails, reading a file fails too, and that says which one.
      await originals?.bytes?.preload().catch(() => {})
      await addAll({ ...options, encryption, writer, signal, done: 0, tell: reports(options.onProgress) }, entries, '')
    } finally {
      counter.stop()
      originals?.bytes?.release()
    }
    return writer.close(originals?.comment)
  }
  return {
    kind: 'file',
    name,
    size: null,
    modified: null,
    read: async (signal) => {
      const blob = new BlobWriter('application/zip')
      await build(blob, signal)
      return new File([await blob.getData()], name)
    },
    writeTo: async (target, signal) => {
      await build(target, signal)
    },
  }
}

interface Build extends ZipOptions {
  encryption?: Encryption
  writer: ZipWriter<unknown>
  signal?: AbortSignal
  /** The number of files that are finished. */
  done: number
  tell(progress: Progress): Promise<void>
}

async function addAll(build: Build, entries: Entry[], path: string) {
  const { writer, signal, onSkip, onUnnamed, originals } = build
  // An e-book reader looks for this file at the start.
  const isFirst = ({ name }: Entry) => !path && name === 'mimetype'
  const sorted = originals ? [...entries.filter(isFirst), ...entries.filter((entry) => !isFirst(entry))] : entries
  for (const entry of sorted) {
    signal?.throwIfAborted()
    if (entry.kind === 'directory') {
      const folder = await entry.open()
      const original = originals?.folders.get(folder)
      await writer.add(`${path}${entry.name}/`, undefined, { directory: true, ...(original && { entry: original }) })
      const inside = await folder.list()
      if (folder.unnamed) onUnnamed?.(path + entry.name, folder.unnamed)
      await addAll(build, inside, `${path}${entry.name}/`)
    } else {
      await build.tell({ name: path + entry.name, files: build.done++ })
      const meter = new FileMeter(entry.size ?? 0, build.onBytes)
      const original = originals?.files.get(entry.read)
      if (original && (await copyOriginal(build, original, path + entry.name, meter))) {
        meter.finish()
        continue
      }
      const file = await readable(entry, path + entry.name, signal).catch((error: unknown) => {
        if (!onSkip || !(error instanceof SourceError)) throw error
        onSkip(error)
      })
      if (file) await addFile(writer, file, path + entry.name, meter, signal)
      meter.finish()
    }
  }
}

/** Bytes. The browser can put a Blob on disk, but making one takes longer. */
const SMALL = 1024 * 1024

/** Reading and writing a file from the zip are each half of the work. */
const follow = (meter: FileMeter, from: number) => async (done: number, total: number) =>
  meter.at(from + (total ? done / total : 1) / 2)

/**
 * Copies a file from the zip without unpacking it. Returns false when it has to be packed again,
 * because its protection changes or it can't be read like this.
 */
async function copyOriginal(
  { writer, encryption, signal }: Build,
  entry: ZipFileEntry,
  path: string,
  meter: FileMeter,
): Promise<boolean> {
  const isProtectedAlike = entry.encrypted && encryption?.zipCrypto === entry.zipCrypto
  if (entry.encrypted && !isProtectedAlike) return false
  // A file without a password gets the one of the zip. That needs no unpacking either.
  const passThrough = encryption && !entry.encrypted ? 'compressed' : true
  const isSmall = entry.compressedSize <= SMALL
  let data: Uint8ArrayReader | BlobReader
  try {
    const options = { passThrough, signal } as const
    data = isSmall
      ? new Uint8ArrayReader(await readEntry<Uint8Array>(entry, new Uint8ArrayWriter(), options))
      : new BlobReader(await readEntry<Blob>(entry, new BlobWriter(), { ...options, onprogress: follow(meter, 0) }))
  } catch {
    signal?.throwIfAborted()
    return false
  }
  try {
    await writer.add(path, data, { entry, passThrough, onprogress: follow(meter, 0.5) })
  } catch (error) {
    signal?.throwIfAborted()
    throw new SourceError(path, error)
  }
  return true
}

/** The file, after a check that its contents can be read. */
export async function readable(entry: FileEntry, path = entry.name, signal?: AbortSignal): Promise<File> {
  try {
    const file = await entry.read(signal)
    const problem = await readProblem(file)
    if (problem) throw problem
    return file
  } catch (error) {
    signal?.throwIfAborted()
    throw error instanceof AccessLostError ? error : new SourceError(path, error)
  }
}

async function addFile(writer: ZipWriter<unknown>, file: File, path: string, meter: FileMeter, signal?: AbortSignal) {
  try {
    await writer.add(path, new BlobReader(file), {
      lastModDate: new Date(file.lastModified),
      onprogress: async (done, total) => meter.at(done / total),
    })
  } catch (error) {
    signal?.throwIfAborted()
    const problem = await sourceProblem(file, error)
    throw problem ? new SourceError(path, problem) : error
  }
}
