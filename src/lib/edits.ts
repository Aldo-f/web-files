import type { Entry, FileEntry } from './folders'

/** A version of a file that only exists in this tab, until it is kept somewhere else. */
export interface Edit {
  kept: boolean
}

/**
 * A file in a working copy. The mark is on the file itself, and `MemoryFolder` takes it along,
 * so it stays right after moving, renaming, copying, deleting and undo. Copies share the mark:
 * when one of them is downloaded, the edit is safe.
 */
export interface TrackedFile extends FileEntry {
  edited?: Edit
}

export const asEdited = (entry: FileEntry): TrackedFile => ({ ...entry, edited: { kept: false } })

export const editsOf = ({ edited }: TrackedFile): Edit[] => (edited && !edited.kept ? [edited] : [])

/** All files in these items and in their folders. */
export async function filesIn(items: Entry[]): Promise<TrackedFile[]> {
  const found: TrackedFile[] = []
  for (const item of items) {
    if (item.kind === 'file') found.push(item)
    else found.push(...(await filesIn(await (await item.open()).list())))
  }
  return found
}
