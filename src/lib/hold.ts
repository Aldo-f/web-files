import { fileEntry, type FileEntry } from './folders'

const MAX_IN_MEMORY = 500 * 1024 * 1024

export const fitsInMemory = (size: number) => size <= MAX_IN_MEMORY

/** Ways to read contents that no longer need the original. Copies of an entry share them. */
const held = new WeakSet<FileEntry['read']>()

/** Keeps the contents when the original on this PC is replaced. */
export const holdFile = async (file: File): Promise<File> =>
  new File([await file.arrayBuffer()], file.name, { type: file.type, lastModified: file.lastModified })

/** Marks files that were made from contents in memory, so `hold` doesn't read them again. */
export function markHeld(files: FileEntry[]) {
  for (const file of files) held.add(file.read)
}

/** Keeps the contents of these files in memory. Returns false when not all of them can be kept. */
export async function hold(files: FileEntry[], signal?: AbortSignal): Promise<boolean> {
  const loose = files.filter((file) => !held.has(file.read))
  if (!fitsInMemory(loose.reduce((total, { size }) => total + (size ?? 0), 0))) return false
  for (const file of loose) {
    signal?.throwIfAborted()
    try {
      const { read, writeTo } = fileEntry(await holdFile(await file.read(signal)))
      Object.assign(file, { read, writeTo })
    } catch {
      signal?.throwIfAborted()
      return false
    }
    markHeld([file])
  }
  return true
}
