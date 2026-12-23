import {
  BlobReader,
  BlobWriter,
  configure,
  ERR_INVALID_PASSWORD,
  ZipReader,
  ZipWriter,
  type DirectoryEntry as ZipFolderEntry,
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

// The browser already decompresses off the main thread, and the content security
// policy of this app blocks workers.
configure({ useWebWorkers: false, useCompressionStream: true })

interface Encryption {
  /** The form of the password that the original used, so the same programs open the saved zip. */
  rawPassword: Uint8Array
  /** The older zip encryption. Kept when every file used it, so the same programs open it. */
  zipCrypto: boolean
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
  private readonly encryption = shallowRef<Encryption>()
  private readonly encrypted: ZipFileEntry[] = []
  /** Files and folders as they are in the zip itself. Anything that is added or edited isn't here. */
  private readonly files = new WeakMap<FileEntry['read'], ZipFileEntry>()
  private readonly folders = new WeakMap<object, ZipFolderEntry>()
  private comment = new Uint8Array()

  private constructor(
    readonly root: MemoryFolder,
    /** False for other kinds of archives, which can only be saved as a new zip. */
    readonly isZip: boolean,
  ) {}

  /** For the contents of an archive that is not a zip. */
  static fromFolder(root: MemoryFolder): ZipArchive {
    return new ZipArchive(root, false)
  }

  get name(): string {
    return this.root.name
  }

  get baseName(): string {
    return this.name.replace(/\.(tar\.\w+|\w+)$/i, '') || this.name
  }

  /** `name` can differ from the name of the file, for example after renaming it. */
  static async open(file: File, name = file.name): Promise<ZipArchive> {
    const archive = new ZipArchive(new MemoryFolder(name), true)
    // `zipPath` makes every path safe, so one odd name doesn't have to block the whole zip.
    const reader = new ZipReader(new BlobReader(file), { filenameValidation: 'tolerant' })
    for (const entry of await reader.getEntries()) {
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
      await checked.getData(new WritableStream(), {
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

  /**
   * The zip with all edits. A zip that had a password keeps it. What was not edited is copied as it
   * is, with its date, permissions and comment, so a damaged file doesn't get in the way either.
   */
  async toFile(name = this.name): Promise<FileEntry> {
    const { files, folders, comment } = this
    return zipFile(name, await this.root.list(), this.encryption.value, undefined, { files, folders, comment })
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
      new File([await entry.getData(new BlobWriter(), options(signal))], name, {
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
        await entry.getData(target, { ...options(signal), preventClose: true })
      },
    })
  }
}

/** What can be copied from the zip that is saved again. */
interface Originals {
  files: WeakMap<FileEntry['read'], ZipFileEntry>
  folders: WeakMap<object, ZipFolderEntry>
  comment: Uint8Array
}

/** Describes a zip of these entries. It is built when it is read or written. */
export function zipFile(
  name: string,
  entries: Entry[],
  encryption?: Encryption,
  /** Called for each file that can't be read, which is then left out. Without it, the zip fails. */
  onSkip?: (error: SourceError) => void,
  originals?: Originals,
): FileEntry {
  const build = async (target: ByteSink | BlobWriter, signal?: AbortSignal) => {
    const writer = new ZipWriter(target, { ...encryption, preventClose: true, signal })
    await addAll({ writer, encryption, signal, onSkip, originals }, entries, '')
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

interface Build {
  writer: ZipWriter<unknown>
  encryption?: Encryption
  signal?: AbortSignal
  onSkip?: (error: SourceError) => void
  originals?: Originals
}

async function addAll(build: Build, entries: Entry[], path: string) {
  const { writer, signal, onSkip, originals } = build
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (entry.kind === 'directory') {
      const folder = await entry.open()
      const original = originals?.folders.get(folder)
      await writer.add(`${path}${entry.name}/`, undefined, { directory: true, ...(original && { entry: original }) })
      await addAll(build, await folder.list(), `${path}${entry.name}/`)
    } else {
      const original = originals?.files.get(entry.read)
      if (original && (await copyOriginal(build, original, path + entry.name))) continue
      const file = await readable(entry, path + entry.name, signal).catch((error: unknown) => {
        if (!onSkip || !(error instanceof SourceError)) throw error
        onSkip(error)
      })
      if (file) await addFile(writer, file, path + entry.name, signal)
    }
  }
}

/**
 * Copies a file from the zip without unpacking it. Returns false when it has to be packed again,
 * because its protection changes or it can't be read like this.
 */
async function copyOriginal(
  { writer, encryption, signal }: Build,
  entry: ZipFileEntry,
  path: string,
): Promise<boolean> {
  const isProtectedAlike = entry.encrypted && encryption?.zipCrypto === entry.zipCrypto
  if (entry.encrypted && !isProtectedAlike) return false
  // A file without a password gets the one of the zip. That needs no unpacking either.
  const passThrough = encryption && !entry.encrypted ? 'compressed' : true
  let data: Blob
  try {
    data = await entry.getData(new BlobWriter(), { passThrough, signal })
  } catch {
    signal?.throwIfAborted()
    return false
  }
  try {
    await writer.add(path, new BlobReader(data), { entry, passThrough })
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

async function addFile(writer: ZipWriter<unknown>, file: File, path: string, signal?: AbortSignal) {
  try {
    await writer.add(path, new BlobReader(file), { lastModDate: new Date(file.lastModified) })
  } catch (error) {
    signal?.throwIfAborted()
    const problem = await sourceProblem(file, error)
    throw problem ? new SourceError(path, problem) : error
  }
}
