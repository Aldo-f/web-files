import { DiskFolder, MemoryFolder, type Entry, type Folder } from './folders'
import { NameSet } from './names'
import { moveEntries, type Failure, type JobOptions } from './operations'

/** Holds deleted files, at the top of an added folder. The name is the same in every language. */
export const TRASH = 'Web Files - Deleted'

/** Keeps the items of one deletion together, so their names stay the same. */
export interface Trash {
  take(items: Entry[], from: Folder, options: JobOptions): Promise<Failure[]>
  restore(to: Folder, options: JobOptions): Promise<Failure[]>
}

export class MemoryTrash implements Trash {
  private readonly folder = new MemoryFolder(TRASH)

  take(items: Entry[], from: Folder, options: JobOptions) {
    return moveEntries(items, from, this.folder, options)
  }

  async restore(to: Folder, options: JobOptions) {
    return moveEntries(await this.folder.list(), this.folder, to, options)
  }
}

export class DiskTrash implements Trash {
  /** Such as "2026-12-12 15.04.05", in local time. */
  private name = new Date().toLocaleString('sv').replace(/:/g, '.')

  constructor(private readonly root: FileSystemDirectoryHandle) {}

  async take(items: Entry[], from: Folder, options: JobOptions) {
    // Two deletions in the same second must not end up together.
    const trash = await new DiskFolder(this.root).createFolder(TRASH)
    this.name = new NameSet(await trash.names()).claim(this.name)
    const folder = await this.open()
    try {
      return await moveEntries(items, from, folder, options)
    } finally {
      await this.tidy(folder)
    }
  }

  async restore(to: Folder, options: JobOptions) {
    const folder = await this.open()
    try {
      return await moveEntries(await folder.list(), folder, to, options)
    } finally {
      await this.tidy(folder)
    }
  }

  private async open() {
    const trash = await new DiskFolder(this.root).createFolder(TRASH)
    return trash.createFolder(this.name)
  }

  /** Removes the folders again when nothing is left in them. */
  private async tidy(folder: DiskFolder) {
    const root = new DiskFolder(this.root)
    const trash = await root.createFolder(TRASH)
    if (!(await folder.names()).length) await trash.remove(this.name)
    if (!(await trash.names()).length) await root.remove(TRASH)
  }
}
