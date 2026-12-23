import { DiskFolder, MemoryFolder, type Entry, type Folder } from './folders'
import { withLock } from './locks'
import { NameSet, sameName } from './names'
import { makeNew, moveEntries, type Failure, type JobOptions } from './operations'

/** Holds deleted files, at the top of an added folder. The name is the same in every language. */
export const TRASH = 'Web Files - Deleted'

/** Keeps the items of one deletion together, so their names stay the same. */
export interface Trash {
  take(items: Entry[], from: Folder, options: JobOptions): Promise<Failure[]>
  restore(to: Folder, options: JobOptions): Promise<Failure[]>
  readonly canRestore: boolean
}

/** Knows what was moved. A copy whose original could not be removed has nothing to undo. */
class Moved {
  private names: string[] = []

  get canRestore() {
    return this.names.length > 0
  }

  protected moveIn(items: Entry[], from: Folder, trash: Folder, options: JobOptions) {
    const onDone: JobOptions['onDone'] = (placed) => {
      if (placed.isMoved) this.names.push(placed.to)
      options.onDone?.(placed)
    }
    return moveEntries(items, from, trash, { ...options, onDone })
  }

  protected async moveBack(trash: Folder, to: Folder, options: JobOptions) {
    const items = (await trash.list()).filter((item) => this.names.some((name) => sameName(name, item.name)))
    // Trying again must not put back a second copy, so this also goes for one that stays here.
    const onDone: JobOptions['onDone'] = (placed) => {
      this.names = this.names.filter((name) => !sameName(name, placed.from))
      options.onDone?.(placed)
    }
    return moveEntries(items, trash, to, { ...options, onDone })
  }
}

export class MemoryTrash extends Moved implements Trash {
  private readonly folder = new MemoryFolder(TRASH)

  take(items: Entry[], from: Folder, options: JobOptions) {
    return this.moveIn(items, from, this.folder, options)
  }

  restore(to: Folder, options: JobOptions) {
    return this.moveBack(this.folder, to, options)
  }
}

export class DiskTrash extends Moved implements Trash {
  /** Such as "2026-12-12 15.04.05", in local time. */
  private name = new Date().toLocaleString('sv').replace(/:/g, '.')

  constructor(private readonly root: FileSystemDirectoryHandle) {
    super()
  }

  async take(items: Entry[], from: Folder, options: JobOptions) {
    const folder = await withLock(TRASH, () => this.create(), options.signal)
    try {
      return await this.moveIn(items, from, folder, options)
    } finally {
      await this.tidy()
    }
  }

  async restore(to: Folder, options: JobOptions) {
    const folder = await this.open()
    try {
      return await this.moveBack(folder, to, options)
    } finally {
      await this.tidy()
    }
  }

  private async create() {
    const trash = await new DiskFolder(this.root).openFolder(TRASH)
    const taken = new NameSet(await trash.names())
    // Two deletions in the same second must not end up together, also not from two tabs.
    this.name = await makeNew(this.name, taken, (name) => trash.createFolder(name))
    return trash.openFolder(this.name)
  }

  private async open() {
    const trash = await new DiskFolder(this.root).openFolder(TRASH)
    return trash.openFolder(this.name)
  }

  /**
   * Removes the folders again when nothing is left in them. Only the disk knows if they are
   * empty, because the browser hides some files.
   */
  private tidy() {
    // Otherwise another tab could just have made its own folder in here.
    return withLock(TRASH, async () => {
      const root = new DiskFolder(this.root)
      const trash = await root.openFolder(TRASH)
      await trash.removeSingle(this.name).catch(() => {})
      await root.removeSingle(TRASH).catch(() => {})
    })
  }
}
