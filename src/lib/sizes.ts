import type { FolderSize } from './folderSizes'
import type { Entry } from './folders'

export interface AddedSizes {
  size: number
  /** False when the size of a file is unknown, so it is more than this. */
  isComplete: boolean
  /** Folders that are not counted, or only in part. */
  uncounted: number
}

/** Adds up what is known. `folderSizes` has the folders that are counted already. */
export function addSizes(entries: Entry[], folderSizes: ReadonlyMap<string, FolderSize>): AddedSizes {
  const added: AddedSizes = { size: 0, isComplete: true, uncounted: 0 }
  for (const entry of entries) {
    const folder = entry.kind === 'directory' ? folderSizes.get(entry.name) : null
    if (entry.kind === 'file') {
      added.size += entry.size ?? 0
      if (entry.size === null) added.isComplete = false
    } else if (folder?.isComplete) added.size += folder.size
    else added.uncounted++
  }
  return added
}
