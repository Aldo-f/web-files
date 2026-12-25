import type { Entry, FolderEntry } from './folders'

/** How much there is to do. */
export interface Total {
  files: number
  /** Null when the size of a file is unknown. */
  bytes: number | null
}

/**
 * Counts files while something is already done with them, so the start doesn't have to wait. Of what
 * moves away in the meantime, it has to be told first what was in the folder.
 */
export class Counter {
  private readonly known = new Map<string, Entry[]>()
  private readonly paths = new WeakMap<Entry, string>()
  private isStopped = false

  know(folder: FolderEntry, inside: Entry[]) {
    const path = this.paths.get(folder) ?? folder.name
    this.known.set(path, inside)
    for (const item of inside) if (item.kind === 'directory') this.paths.set(item, `${path}/${item.name}`)
  }

  stop() {
    this.isStopped = true
    this.known.clear()
  }

  /** Null when it was stopped. */
  async count(entries: Entry[]): Promise<Total | null> {
    const total: Total = { files: 0, bytes: 0 }
    const add = async (entry: Entry, path: string) => {
      if (this.isStopped) return
      if (entry.kind === 'directory') {
        for (const item of await this.inside(entry, path)) await add(item, `${path}/${item.name}`)
        return
      }
      if (entry.size === null) await entry.load?.().catch(() => {})
      total.files++
      total.bytes = entry.size === null || total.bytes === null ? null : total.bytes + entry.size
    }
    for (const entry of entries) await add(entry, entry.name)
    return this.isStopped ? null : total
  }

  /** A folder that can't be read counts as empty, because then nothing in it can be done either. */
  private async inside(folder: FolderEntry, path: string): Promise<Entry[]> {
    const list = async () => (await folder.open()).list()
    const own = this.known.has(path) ? [] : await list().catch(() => [])
    return this.known.get(path) ?? own
  }
}

/** Tells how far one file is. Never more than its size, because writing can start again with another name. */
export class FileMeter {
  private seen = 0
  private told = 0

  constructor(
    private readonly size: number,
    private readonly onBytes?: (count: number) => void,
  ) {}

  restart() {
    this.seen = 0
  }

  add(count: number) {
    this.seen += count
    this.tell(Math.min(this.seen, this.size))
  }

  /** `part` goes from 0 to 1. */
  at(part: number) {
    this.tell(Math.min(part, 1) * this.size)
  }

  /** Also for a file that failed, because it is not waiting any more. */
  finish() {
    this.tell(this.size)
  }

  private tell(amount: number) {
    if (amount <= this.told) return
    this.onBytes?.(amount - this.told)
    this.told = amount
  }
}
