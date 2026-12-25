import { checksum } from './checksum'
import type { CompareOptions } from './compare'
import { DiskFolder, fileEntry, type FileEntry, type Folder } from './folders'
import { isTrashName } from './trash'

export interface FoundCopy {
  entry: FileEntry
  /** The folder that holds it, to delete it from. */
  folder: Folder
  /** From the folder where the search started, with a slash between the names. */
  path: string
}

/** Files with the same contents, the oldest first. */
export interface CopyGroup {
  size: number
  copies: FoundCopy[]
}

export interface Duplicates {
  groups: CopyGroup[]
  /** Files and folders that couldn't be read. */
  skipped: number
}

/** Files that start differently don't have to be read any further. */
const HEAD = 64 * 1024

async function* filesBelow(top: Folder, onSkipped: () => void, signal?: AbortSignal): AsyncGenerator<FoundCopy> {
  const queue: { open(): Promise<Folder>; path: string }[] = [{ open: async () => top, path: '' }]
  for (const { open, path } of queue) {
    signal?.throwIfAborted()
    try {
      const folder = await open()
      for (const entry of await folder.list()) {
        // What was deleted before is there on purpose.
        if (entry.kind === 'file') yield { entry, folder, path: path + entry.name }
        else if (!isTrashName(entry.name)) queue.push({ open: () => entry.open(), path: `${path}${entry.name}/` })
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (!path) throw error
      onSkipped()
    }
  }
}

const several = <K>(groups: Map<K, FoundCopy[]>) => [...groups.values()].filter((copies) => copies.length > 1)

function groupInto<K>(groups: Map<K, FoundCopy[]>, key: K, copy: FoundCopy) {
  const group = groups.get(key)
  if (group) group.push(copy)
  else groups.set(key, [copy])
}

const timeOf = ({ entry }: FoundCopy) => entry.modified?.getTime() ?? Infinity
const oldestFirst = (a: FoundCopy, b: FoundCopy) => timeOf(a) - timeOf(b) || a.path.length - b.path.length || a.path.localeCompare(b.path)

/** Only the start of the file. Unpacking a file from a zip takes as long as reading all of it. */
async function headOf({ entry }: FoundCopy, signal?: AbortSignal) {
  const file = await entry.read(signal)
  return checksum(fileEntry(new File([file.slice(0, HEAD)], entry.name)), 'SHA-256', { signal })
}

/** Finds files with exactly the same contents. Sizes rule out almost everything, so few files are read. */
export async function findDuplicates(top: Folder, { signal, onProgress }: CompareOptions = {}): Promise<Duplicates> {
  let skipped = 0
  const bySize = new Map<number, FoundCopy[]>()
  let files = 0
  for await (const copy of filesBelow(top, () => skipped++, signal)) {
    const { size, name } = copy.entry
    onProgress?.({ files: ++files, total: null, name })
    if (size === null) skipped++
    // Empty files are all the same, which says nothing.
    else if (size) groupInto(bySize, size, copy)
  }
  const candidates = several(bySize)
  const total = candidates.reduce((sum, copies) => sum + copies.length, 0)
  let done = 0

  /** Splits a group by what `read` tells about each file. */
  const splitBy = async (copies: FoundCopy[], read: (copy: FoundCopy) => Promise<string>, isLast: boolean) => {
    const found = new Map<string, FoundCopy[]>()
    for (const copy of copies) {
      signal?.throwIfAborted()
      onProgress?.({ files: done, total, name: copy.entry.name })
      try {
        groupInto(found, await read(copy), copy)
      } catch {
        signal?.throwIfAborted()
        skipped++
      }
      if (isLast) done++
    }
    return several(found)
  }

  const groups: CopyGroup[] = []
  for (const copies of candidates) {
    const before = done
    const size = copies[0]!.entry.size!
    const hasHeads = size > HEAD && copies.every(({ folder }) => folder instanceof DiskFolder)
    const likely = hasHeads ? await splitBy(copies, (copy) => headOf(copy, signal), false) : [copies]
    for (const some of likely) {
      const equal = await splitBy(some, ({ entry }) => checksum(entry, 'SHA-256', { signal }), true)
      groups.push(...equal.map((same) => ({ size, copies: same.sort(oldestFirst) })))
    }
    done = before + copies.length
  }
  const wasted = ({ size, copies }: CopyGroup) => size * (copies.length - 1)
  return { groups: groups.sort((a, b) => wasted(b) - wasted(a)), skipped }
}

/** Leaves at least one file of every group, whatever was chosen. */
export const deletable = (groups: CopyGroup[], chosen: ReadonlySet<FoundCopy>) =>
  groups.flatMap(({ copies }) => {
    const picked = copies.filter((copy) => chosen.has(copy))
    return picked.length < copies.length ? picked : picked.slice(1)
  })
