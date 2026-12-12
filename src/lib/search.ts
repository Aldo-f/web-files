import { isArchive, openArchive } from './archives'
import type { Entry, Folder } from './folders'
import { extensionOf } from './names'
import type { ZipArchive } from './zip'

export interface Level {
  folder: Folder
  /** Set when this level is the top of an opened zip. */
  archive?: ZipArchive
}

export interface SearchResult {
  entry: Entry
  /** Where the entry is, starting at the location. */
  levels: Level[]
}

/** A zip inside another zip has to be unpacked into memory to look inside. */
const NESTED_LIMIT = 50 * 1024 * 1024

/** Finds names in a folder, its subfolders and the zips in them. */
export async function* searchBelow(
  levels: Level[],
  text: string,
  signal: AbortSignal,
): AsyncGenerator<SearchResult> {
  const wanted = text.trim().toLowerCase()
  // Level by level, so the closest results come first.
  const queue: (() => Promise<Level[]>)[] = [async () => levels]
  for (const next of queue) {
    if (signal.aborted) return
    // A folder or zip that can't be read should not stop the search.
    const found = await next()
      .then(async (inner) => ({ inner, entries: await inner.at(-1)!.folder.list() }))
      .catch(() => null)
    if (!found) continue
    const { inner, entries } = found
    const isInZip = inner.some((level) => level.archive)
    for (const entry of entries) {
      if (signal.aborted) return
      if (entry.name.toLowerCase().includes(wanted)) yield { entry, levels: inner }
      if (entry.kind === 'directory') {
        queue.push(async () => [...inner, { folder: await entry.open() }])
      } else if (
        isArchive(entry) &&
        extensionOf(entry.name) === 'zip' &&
        (!isInZip || (entry.size ?? 0) <= NESTED_LIMIT)
      ) {
        queue.push(async () => {
          const archive = await openArchive(await entry.read(signal), entry.name)
          return [...inner, { folder: archive.root, archive }]
        })
      }
    }
  }
}
