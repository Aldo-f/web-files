import {
  BlobReader,
  BlobWriter,
  configure,
  ERR_AMBIGUOUS_ARCHIVE,
  ERR_INVALID_PASSWORD,
  WARNING_MISMATCHED_LOCAL_FILE_HEADER_BIT_FLAG as DIFFERENT_FLAGS,
  ZipReader,
  ZipWriter,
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
import { passwordForms } from './passwords'
import type { FailedItem } from './sevenZip'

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
  target: BlobWriter | ByteSink,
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

/** An opened archive. Its contents can be edited; `toFile` describes the resulting zip. */
export class ZipArchive {
  /** Reactive, so warnings appear once the contents can be read. */
  readonly encryption = shallowRef<Encryption>()
  /** True when some files can't be read here, because of the way they are compressed. */
  hasUnknownMethod = false
  private readonly encrypted: ZipFileEntry[] = []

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
    const reader = new ZipReader(new BlobReader(file), { filenameValidation: 'tolerant' })
    const entries = await reader.getEntries()
    const unknown = new Set(entries.filter((entry) => !entry.directory && !METHODS.has(entry.compressionMethod)))
    const failed = leaveOutUnknown
      ? [...unknown].map(({ filename }): FailedItem => ({ path: filename, problem: 'unsupported' }))
      : []
    const archive = new ZipArchive(new MemoryFolder(name), !failed.length, false, 0, failed)
    archive.hasUnknownMethod = unknown.size > 0
    for (const entry of entries) {
      if (leaveOutUnknown && unknown.has(entry)) continue
      const path = zipPath(entry.filename)
      if (entry.directory) archive.root.descend(path)
      else if (path.length) archive.add(path, entry)
    }
    return archive
  }

  get locked(): boolean {
    return this.encrypted.length > 0 && !this.encryption.value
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
        this.encryption.value = { rawPassword, zipCrypto: this.encrypted.every((entry) => entry.zipCrypto) }
        return 'open'
      }
      results.push(result)
    }
    return results.includes('unsure') ? 'unsure' : 'wrong'
  }

  private async check(
    rawPassword: Uint8Array,
    { signal, onProgress }: UnlockOptions,
  ): Promise<UnlockResult> {
    const checked = this.encrypted.find((entry) => !entry.zipCrypto) ?? this.smallestToCheck()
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
  }

  /** The zip with all edits, and with the password of `source` if that has one. */
  async toFile(name = this.name, source: ZipArchive | null = this): Promise<FileEntry> {
    return zipFile(name, await this.root.list(), source)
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
    this.root.add(path.slice(0, -1), {
      kind: 'file',
      name,
      size: entry.uncompressedSize,
      modified: entry.lastModDate,
      read: async (signal) =>
        new File([await readEntry<Blob>(entry, new BlobWriter(), options(signal))], name, {
          lastModified: entry.lastModDate.getTime(),
        }),
      writeTo: async (target, signal) => {
        await readEntry(entry, target, { ...options(signal), preventClose: true })
      },
    })
  }
}

/** Describes a zip of these entries, with the password of `source` if that has one. It is built when it is read or written. */
export function zipFile(
  name: string,
  entries: Entry[],
  source?: ZipArchive | null,
  /** Called for each file that can't be read, which is then left out. Without it, the zip fails. */
  onSkip?: (error: SourceError) => void,
): FileEntry {
  const encryption = source?.encryption.value
  const build = async (target: ByteSink | BlobWriter, signal?: AbortSignal) => {
    const writer = new ZipWriter(target, { ...encryption, preventClose: true, signal })
    await addAll(writer, entries, '', signal, onSkip)
    return writer.close()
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

async function addAll(
  writer: ZipWriter<unknown>,
  entries: Entry[],
  path: string,
  signal?: AbortSignal,
  onSkip?: (error: SourceError) => void,
) {
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (entry.kind === 'directory') {
      await writer.add(`${path}${entry.name}/`, undefined, { directory: true })
      await addAll(writer, await (await entry.open()).list(), `${path}${entry.name}/`, signal, onSkip)
    } else {
      const file = await readable(entry, path + entry.name, signal).catch((error: unknown) => {
        if (!onSkip || !(error instanceof SourceError)) throw error
        onSkip(error)
      })
      if (file) await addFile(writer, file, path + entry.name, signal)
    }
  }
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

async function addFile(writer: ZipWriter<unknown>, file: File, path: string, signal?: AbortSignal) {
  try {
    await writer.add(path, new BlobReader(file), { lastModDate: new Date(file.lastModified) })
  } catch (error) {
    signal?.throwIfAborted()
    const problem = await sourceProblem(file, error)
    throw problem ? new SourceError(path, problem) : error
  }
}
