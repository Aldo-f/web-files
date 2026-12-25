import type { FileEntry } from './folders'
import type { Level } from './search'
import { isTrashName } from './trash'

export interface FolderSize {
  size: number
  /** False while it is counted, and when something in it couldn't be read. */
  isComplete: boolean
}

export interface LargeFile {
  entry: FileEntry
  size: number
  levels: Level[]
}

export interface Measured {
  files: number
  size: number
  /** Every folder below, by its names from the start with a slash between them. */
  sizes: Map<string, FolderSize>
  /** The largest first, without files that are deleted already. */
  largest: LargeFile[]
  /** Folders and files whose size isn't known. */
  skipped: number
}

export interface MeasureOptions {
  signal?: AbortSignal
  /** Gets what is known so far. */
  onUpdate?: (measured: Measured) => void
}

export const MAX_LARGEST = 50
const UPDATE_EVERY = 200

/** Counts one folder after the other, so more and more sizes are final while it goes on. Stopping keeps what is known. */
export async function measureFolder(start: Level[], { signal, onUpdate }: MeasureOptions = {}): Promise<Measured> {
  const sizes = new Map<string, FolderSize>()
  let largest: LargeFile[] = []
  let [files, size, skipped] = [0, 0, 0]
  const soFar = (): Measured => ({ files, size, skipped, sizes: new Map(sizes), largest: [...largest] })

  // A drive can stop answering, and then stopping may not wait for it.
  const stopped = new Promise<never>((_, reject) => {
    if (signal?.aborted) reject(signal.reason)
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  stopped.catch(() => {})

  const keepLarge = (file: LargeFile) => {
    if (largest.length === MAX_LARGEST && file.size <= largest.at(-1)!.size) return
    const place = largest.findIndex((other) => other.size < file.size)
    largest.splice(place < 0 ? largest.length : place, 0, file)
    largest = largest.slice(0, MAX_LARGEST)
  }

  /** Returns whether everything in it is counted. */
  const visit = async (levels: Level[], names: string[], isDeleted: boolean): Promise<boolean> => {
    const paths = names.map((_, index) => names.slice(0, index + 1).join('/'))
    const entries = await Promise.race([levels.at(-1)!.folder.list(), stopped])
    let isComplete = true
    for (const entry of entries) {
      if (entry.kind !== 'file') continue
      files++
      if (entry.size === null) {
        skipped++
        isComplete = false
        continue
      }
      size += entry.size
      for (const path of paths) sizes.get(path)!.size += entry.size
      if (!isDeleted) keepLarge({ entry, size: entry.size, levels })
    }
    for (const entry of entries) {
      if (entry.kind !== 'directory') continue
      if (signal?.aborted) return false
      const inner = [...names, entry.name]
      const own: FolderSize = { size: 0, isComplete: false }
      sizes.set(inner.join('/'), own)
      try {
        own.isComplete = await visit([...levels, { folder: await Promise.race([entry.open(), stopped]) }], inner, isDeleted || isTrashName(entry.name))
      } catch {
        if (!signal?.aborted) skipped++
      }
      isComplete &&= own.isComplete
    }
    return isComplete
  }

  const updates = setInterval(() => onUpdate?.(soFar()), UPDATE_EVERY)
  try {
    await visit(start, [], start.some(({ folder }) => isTrashName(folder.name)))
  } catch (error) {
    if (!signal?.aborted) throw error
  } finally {
    clearInterval(updates)
  }
  return soFar()
}
