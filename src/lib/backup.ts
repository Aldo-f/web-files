import { fileEntry } from './folders'
import { claim, withLock } from './locks'

/** What to keep. `key` is one version of a file, or a zip that can still change. */
export interface Unsaved {
  key: object
  name: string
  /** Changes with the contents. */
  version: unknown[]
  /** Why it may not be kept. */
  refused?: 'large' | 'secret'
  read(): Promise<File>
}

export interface Backup {
  name: string
  time: number
  file: File
  place: Place
}

interface Place {
  tab: string
  id: string
}

interface Kept extends Place {
  name: string
  version: unknown[]
}

export type BackupProblem = { name: string; reason: 'full' | 'large' | 'secret' | 'failed' }

/** Something from an archive with a password got in while the backup was made. */
export class SecretError extends Error {}

const CHOICE = 'web-files-backup'
/** Other pages of this address can have their own files in the private storage. */
const FOLDER = 'web-files-backup'
const INFO = '.json'
const DAY = 24 * 60 * 60 * 1000
export const MAX_DAYS = 7

/** After this time, what is still in use is offered later. */
const PATIENCE = 1000
/** After this time, the tab counts as open. Waiting longer would take the backup of a tab that is reloaded. */
const MAX_WAIT = 15_000

const inUse = (tab: string) => `backup ${tab}`
/** Writing in one tab and clearing in another never happen at the same time. */
const alone = <T>(action: () => Promise<T>) => withLock('backups', action)
const hasError = (error: unknown, name: string) => error instanceof DOMException && error.name === name

/** Whether the person wants backups. Null when they have not chosen yet. */
export function backupChoice(): 'yes' | 'no' | null {
  try {
    const choice = localStorage.getItem(CHOICE)
    return choice === 'yes' || choice === 'no' ? choice : null
  } catch {
    return 'no'
  }
}

/** Returns false when the browser doesn't remember it. Without that, nothing is kept. */
export function chooseBackup(choice: 'yes' | 'no'): boolean {
  try {
    localStorage.setItem(CHOICE, choice)
    return true
  } catch {
    return false
  }
}

/** Older versions of Safari can't write here, and a private window can refuse it. */
export async function supportsBackup(): Promise<boolean> {
  if (!globalThis.FileSystemFileHandle?.prototype.createWritable || !navigator.locks) return false
  return navigator.storage.getDirectory().then(
    () => true,
    () => false,
  )
}

const missingAsNull = (error: unknown) => {
  if (hasError(error, 'NotFoundError')) return null
  throw error
}

const storage = () => navigator.storage.getDirectory()
const allBackups = async () => (await storage()).getDirectoryHandle(FOLDER).catch(missingAsNull)
const folderOf = async (tab: string) => (await allBackups())?.getDirectoryHandle(tab).catch(missingAsNull) ?? null

async function write(folder: FileSystemDirectoryHandle, name: string, contents: Blob) {
  const target = await (await folder.getFileHandle(name, { create: true })).createWritable()
  await contents.stream().pipeTo(target)
}

/** The information goes first, because without it the contents are never offered. */
async function remove({ tab, id }: Place) {
  const folder = await folderOf(tab)
  if (!folder) return
  for (const name of [id + INFO, id]) await folder.removeEntry(name).catch(missingAsNull)
  await tidy(tab)
}

/** Removes the folders that are empty. The browser refuses when something is left in them. */
async function tidy(tab: string) {
  await (await allBackups())?.removeEntry(tab).catch(() => {})
  await (await storage()).removeEntry(FOLDER).catch(() => {})
}

async function exists({ tab, id }: Place) {
  const file = await (await folderOf(tab))?.getFileHandle(id + INFO).catch(missingAsNull)
  return !!file
}

/** Copies what is not downloaded to the private storage of the browser. Each tab has its own folder. */
export class Backups {
  private readonly tab = crypto.randomUUID()
  private readonly kept = new Map<object, Kept>()
  private readonly failed = new WeakMap<object, unknown[]>()
  /** Tabs whose backups can only be used here. */
  private readonly claims = new Map<string, () => void>()

  /** Makes the backups the same as this list, and tells what could not be kept. */
  async keep(items: Unsaved[]): Promise<BackupProblem[]> {
    if (backupChoice() !== 'yes') return []
    await this.claimTab(this.tab)
    const problems: BackupProblem[] = []
    for (const item of items) {
      const problem = await this.keepOne(item)
      if (problem) problems.push({ name: item.name, reason: problem })
    }
    const keys = new Set(items.map(({ key }) => key))
    for (const [key, place] of this.kept) {
      if (keys.has(key)) continue
      await alone(() => remove(place))
      this.kept.delete(key)
    }
    return problems
  }

  /**
   * Offers what tabs left behind that are gone. No other tab offers these while this one is open.
   * The browser can free the locks of a tab some seconds after a crash. What is in that tab is
   * offered then.
   */
  async findLeft(offer: (left: Backup[]) => void): Promise<void> {
    const folder = await allBackups()
    if (!folder) return
    const tabs: string[] = []
    for await (const tab of folder.keys()) if (!this.claims.has(tab)) tabs.push(tab)
    const giveUp = AbortSignal.timeout(MAX_WAIT)
    let isLate = false
    const found: Backup[] = []
    const checks = tabs.map(async (tab) => {
      await this.claimTab(tab, giveUp)
      const backups = await this.readTab(tab)
      if (!backups.length) await alone(() => this.removeTab(tab))
      else if (isLate) offer(backups)
      else found.push(...backups)
    })
    const all = Promise.allSettled(checks)
    await Promise.race([all, new Promise((resolve) => setTimeout(resolve, PATIENCE))])
    isLate = true
    if (found.length) offer(found.sort((a, b) => b.time - a.time))
  }

  /** From now on this backup belongs to `key`, so it stays until that is downloaded. */
  adopt(key: object, { place, name }: Backup, version: unknown[]) {
    this.kept.set(key, { ...place, name, version })
  }

  async forget(backups: Backup[]) {
    for (const { place } of backups) await alone(() => remove(place))
  }

  /** For when the person closes everything in this tab on purpose. */
  async forgetAll() {
    for (const place of this.kept.values()) await alone(() => remove(place))
    this.kept.clear()
  }

  private async claimTab(tab: string, signal?: AbortSignal) {
    if (!this.claims.has(tab)) this.claims.set(tab, await claim(inUse(tab), signal))
  }

  private async keepOne(item: Unsaved): Promise<BackupProblem['reason'] | null> {
    const { key, name, version, refused, read } = item
    const isSame = (other?: unknown[]) =>
      other?.length === version.length && other.every((part, index) => part === version[index])
    const old = this.kept.get(key)
    if (refused === 'secret' && old) {
      await alone(() => remove(old))
      this.kept.delete(key)
    }
    // It can be cleared in another tab.
    if (!refused && old && isSame(old.version) && (await exists(old))) return null
    if (isSame(this.failed.get(key))) return null
    const fail = async (reason: BackupProblem['reason']) => {
      this.failed.set(key, version)
      return reason
    }
    if (refused) return fail(refused)
    const place = { tab: this.tab, id: crypto.randomUUID() }
    try {
      const file = await read()
      const isWritten = await alone(() => this.write(place, name, file))
      if (!isWritten) return null
    } catch (error) {
      await alone(() => remove(place)).catch(() => {})
      if (error instanceof SecretError) return this.keepOne({ ...item, refused: 'secret' })
      return fail(hasError(error, 'QuotaExceededError') ? 'full' : 'failed')
    }
    this.kept.set(key, { ...place, name, version })
    if (old) await alone(() => remove(old))
    return null
  }

  private async write({ tab, id }: Place, name: string, file: File): Promise<boolean> {
    // The answer can have changed in another tab.
    if (backupChoice() !== 'yes') return false
    const all = await (await storage()).getDirectoryHandle(FOLDER, { create: true })
    const folder = await all.getDirectoryHandle(tab, { create: true })
    await write(folder, id, file)
    await write(folder, id + INFO, new Blob([JSON.stringify({ name, time: Date.now(), isChecked: true })]))
    return true
  }

  private async readTab(tab: string): Promise<Backup[]> {
    const folder = await folderOf(tab)
    if (!folder) return []
    const names: string[] = []
    for await (const name of folder.keys()) names.push(name)
    const found: Backup[] = []
    // The tab was gone before it was written completely.
    const isLoose = (name: string) => !name.endsWith(INFO) && !names.includes(name + INFO)
    for (const name of names.filter(isLoose)) await alone(() => folder.removeEntry(name).catch(missingAsNull))
    for (const id of names.filter((name) => names.includes(name + INFO))) {
      const place = { tab, id }
      const { name, time, isChecked } = await readInfo(folder, id)
      if (!isChecked || Date.now() - time > MAX_DAYS * DAY) await alone(() => remove(place))
      else found.push({ name, time, file: await (await folder.getFileHandle(id)).getFile(), place })
    }
    return found
  }

  private async removeTab(tab: string) {
    await (await allBackups())?.removeEntry(tab, { recursive: true }).catch(missingAsNull)
    await tidy(tab)
    this.claims.get(tab)?.()
    this.claims.delete(tab)
  }
}

interface Info {
  name: string
  time: number
  /** False for backups from before the app left out what came from an archive with a password. */
  isChecked: boolean
}

/** Without a date it counts as too old. */
async function readInfo(folder: FileSystemDirectoryHandle, id: string): Promise<Info> {
  const text = await (await (await folder.getFileHandle(id + INFO)).getFile()).text()
  try {
    const { name, time, isChecked } = JSON.parse(text)
    return { name: String(name), time: Number(time) || 0, isChecked: isChecked === true }
  } catch {
    return { name: id, time: 0, isChecked: false }
  }
}

/** Removes all backups, also those of other tabs. `action` runs before a tab can write again. */
export const clearBackups = (action: () => Promise<void> = async () => {}) =>
  alone(async () => {
    await action()
    if (await supportsBackup()) await (await storage()).removeEntry(FOLDER, { recursive: true }).catch(missingAsNull)
  })

/** A backup as a file that is still only in this tab. */
export const entryOf = ({ name, file }: Backup, contents: File) => ({
  ...fileEntry(new File([contents], name, { lastModified: file.lastModified })),
  edited: { kept: false },
})
