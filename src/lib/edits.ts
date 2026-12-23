import type { Entry, FileEntry, Folder } from './folders'

/** A version or place of a file that only exists in this tab, until it is kept somewhere else. */
export interface Edit {
  kept: boolean
}

/**
 * A file in a working copy. The mark is on the file itself, and `MemoryFolder` takes it along,
 * so it stays right after moving, renaming, copying, deleting and undo. Copies share the mark:
 * when one of them is downloaded, the edit is safe.
 */
export interface TrackedFile extends FileEntry {
  /** The contents are nowhere else. */
  edited?: Edit
  /** Moved, renamed or copied: only the name or folder is new, the original has the contents. */
  moved?: Edit
}

export const asEdited = (entry: FileEntry): TrackedFile => ({ ...entry, edited: { kept: false } })

export const editsOf = ({ edited, moved }: TrackedFile): Edit[] =>
  [edited, moved].filter((edit) => edit !== undefined && !edit.kept) as Edit[]

export const isEdited = ({ edited }: TrackedFile) => !!edited && !edited.kept

export interface FoundFile {
  file: TrackedFile
  /** The names of the folders it is in. */
  path: string[]
}

/** All files in these items and in their folders. */
export async function filesIn(items: Entry[], path: string[] = []): Promise<FoundFile[]> {
  const found: FoundFile[] = []
  for (const item of items) {
    if (item.kind === 'file') found.push({ file: item, path })
    else found.push(...(await filesIn(await (await item.open()).list(), [...path, item.name])))
  }
  return found
}

/** Marks every file that the action puts in the folder, also when it fails or stops halfway. */
export async function markNew<T>(
  folder: Folder,
  mark: 'edited' | 'moved',
  action: () => Promise<T>,
): Promise<T> {
  // A folder in memory makes a new object for each file that is put in it.
  const before = new Set((await filesIn(await folder.list())).map(({ file }) => file))
  try {
    return await action()
  } finally {
    for (const { file } of await filesIn(await folder.list())) {
      if (!before.has(file)) file[mark] = { kept: false }
    }
  }
}
