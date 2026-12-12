import {
  BlobReader,
  BlobWriter,
  configure,
  ERR_INVALID_PASSWORD,
  ZipReader,
  ZipWriter,
  type FileEntry as ZipFileEntry,
} from '@zip.js/zip.js'
import { MemoryFolder, type ByteSink, type Entry, type FileEntry } from './folders'
import { extensionOf, safeName } from './names'

// The browser already decompresses off the main thread, and the content security
// policy of this app blocks workers.
configure({ useWebWorkers: false, useCompressionStream: true })

interface Encryption {
  password: string
  /** The older zip encryption. Kept when the original used it, so the same programs open it. */
  zipCrypto: boolean
}

export const isZip = (entry: Entry) =>
  entry.kind === 'file' && extensionOf(entry.name) === 'zip'

/** Archive paths are untrusted: drop anything that could climb out of the folder. */
export function zipPath(filename: string): string[] {
  return filename
    .split(/[/\\]/)
    .filter((part) => part && part !== '.' && part !== '..')
    .map(safeName)
}

/** An opened zip. Its contents can be edited; `toFile` describes the resulting zip. */
export class ZipArchive {
  readonly root: MemoryFolder
  private encryption: Encryption | undefined
  private readonly encrypted: ZipFileEntry[] = []

  private constructor(readonly name: string) {
    this.root = new MemoryFolder(name)
  }

  static async open(file: File): Promise<ZipArchive> {
    const archive = new ZipArchive(file.name)
    for (const entry of await new ZipReader(new BlobReader(file)).getEntries()) {
      const path = zipPath(entry.filename)
      if (entry.directory) archive.root.descend(path)
      else if (path.length) archive.add(path, entry)
    }
    return archive
  }

  get locked(): boolean {
    return this.encrypted.length > 0 && !this.encryption
  }

  /** Returns false when the password is wrong. */
  async unlock(password: string): Promise<boolean> {
    const smallest = this.encrypted.reduce((a, b) => (a.compressedSize <= b.compressedSize ? a : b))
    try {
      // Reading a whole entry also verifies its checksum. The quick password check
      // of the older zip encryption accepts 1 in 256 wrong passwords.
      await smallest.getData(new BlobWriter(), { password, checkSignature: true })
    } catch (error) {
      if (error instanceof Error && error.message === ERR_INVALID_PASSWORD) return false
      throw error
    }
    this.encryption = { password, zipCrypto: smallest.zipCrypto }
    return true
  }

  /** Takes over the password of an earlier version of this zip, after saving it. */
  unlockLike(other: ZipArchive) {
    this.encryption = other.encryption
  }

  /** The zip with all edits. A zip that had a password keeps it. */
  async toFile(): Promise<FileEntry> {
    return zipFile(this.name, await this.root.list(), this.encryption)
  }

  private add(path: string[], entry: ZipFileEntry) {
    const name = path[path.length - 1]!
    const options = (signal?: AbortSignal) => ({
      password: this.encryption?.password,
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
        new File([await entry.getData(new BlobWriter(), options(signal))], name, {
          lastModified: entry.lastModDate.getTime(),
        }),
      writeTo: async (target, signal) => {
        await entry.getData(target, { ...options(signal), preventClose: true })
      },
    })
  }
}

/** Describes a zip of these entries. It is built when it is read or written. */
export function zipFile(name: string, entries: Entry[], encryption?: Encryption): FileEntry {
  const build = async (target: ByteSink | BlobWriter, signal?: AbortSignal) => {
    const writer = new ZipWriter(target, { ...encryption, preventClose: true, signal })
    await addAll(writer, entries, '', signal)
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
) {
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (entry.kind === 'directory') {
      await writer.add(`${path}${entry.name}/`, undefined, { directory: true })
      await addAll(writer, await (await entry.open()).list(), `${path}${entry.name}/`, signal)
    } else {
      const file = await entry.read(signal)
      await writer.add(path + entry.name, new BlobReader(file), {
        lastModDate: new Date(file.lastModified),
      })
    }
  }
}
