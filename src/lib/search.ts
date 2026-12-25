import { isArchive, openArchive } from './archives'
import type { Entry, Folder } from './folders'
import { extensionOf, searchable } from './names'
import { withoutOrigin } from './trash'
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
  /** Called for each folder or zip that is left out. */
  onSkipped?: () => void,
): AsyncGenerator<SearchResult> {
  const wanted = searchable(text.trim())
  // Level by level, so the closest results come first.
  const queue: (() => Promise<Level[]>)[] = [async () => levels]
  for (const next of queue) {
    if (signal.aborted) return
    // A folder or zip that can't be read should not stop the search.
    const found = await next()
      .then(async (inner) => {
        const folders = inner.map(({ folder }) => folder)
        return { inner, entries: await withoutOrigin(folders, await folders.at(-1)!.list({ onlyNames: true })) }
      })
      .catch(() => null)
    if (!found) {
      if (!signal.aborted) onSkipped?.()
      continue
    }
    const { inner, entries } = found
    const isInZip = inner.some((level) => level.archive)
    for (const entry of entries) {
      if (signal.aborted) return
      if (searchable(entry.name).includes(wanted)) yield { entry, levels: inner }
      if (entry.kind === 'directory') {
        queue.push(async () => [...inner, { folder: await entry.open() }])
      } else if (isArchive(entry) && extensionOf(entry.name) === 'zip') {
        if (isInZip && (entry.size ?? 0) > NESTED_LIMIT) {
          onSkipped?.()
          continue
        }
        queue.push(async () => {
          const archive = await openArchive(await entry.read(signal), entry.name)
          return [...inner, { folder: archive.root, archive }]
        })
      }
    }
  }
}
