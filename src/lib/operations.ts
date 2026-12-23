import { t } from '@/i18n'
import { NameTakenError, removeMade, UnfinishedFileError, type Entry, type Folder } from './folders'
import { NameSet, sameName } from './names'
import { PdfError } from './pdf'

export interface Progress {
  name: string
  files: number
}

export interface Failure {
  name: string
  reason: string
}

export interface JobOptions {
  signal?: AbortSignal
  onProgress?(progress: Progress): void
}

/** The user pressed Stop. The failures say what is not as it was before. */
export class StoppedError extends Error {
  constructor(readonly failures: Failure[]) {
    super('Stopped')
  }
}

/** What an error leaves behind, to show below its message. */
export function leftBehind(error: unknown): Failure[] | undefined {
  if (error instanceof StoppedError && error.failures.length) return error.failures
  if (error instanceof UnfinishedFileError) return [{ name: error.file, reason: t.value.unfinishedStays }]
}

export function explainError(error: unknown): string {
  if (error instanceof UnfinishedFileError) return explainError(error.cause)
  if (!(error instanceof Error)) return t.value.errors.unknown
  if (error instanceof NameTakenError) return t.value.nameTaken
  if (error instanceof PdfError) return t.value.pdfProblems[error.problem]
  switch (error.name) {
    case 'NotAllowedError':
      return t.value.errors.notAllowed
    case 'NotFoundError':
      return t.value.errors.notFound
    case 'NotReadableError':
      return t.value.errors.notReadable
    case 'NoModificationAllowedError':
      return t.value.errors.inUse
    case 'QuotaExceededError':
      return t.value.errors.noSpace
    case 'TypeError':
      return t.value.errors.badName
    case 'AbortError':
      return t.value.errors.unsafe
    default:
      // Other messages are technical and always in English, so they are only logged.
      console.error(error)
      return t.value.errors.unknown
  }
}

/** Makes a new item, with the next free number when the name is taken. Returns its name. */
export async function makeNew(
  name: string,
  taken: NameSet,
  make: (name: string) => Promise<unknown>,
): Promise<string> {
  for (;;) {
    const free = taken.claim(name)
    try {
      await make(free)
      return free
    } catch (error) {
      // Another program or tab took it after `taken` was made.
      if (!(error instanceof NameTakenError)) throw error
    }
  }
}

/** What was copied, so that a move removes exactly that and nothing else. */
interface Copied {
  name: string
  folder?: { source: Folder; children: Copied[] }
}

/** Something the job made in the target. */
interface Made {
  folder: Folder
  name: string
  path: string
}

class Job {
  files = 0
  readonly failures: Failure[] = []
  /** For the item that is being copied, in the order in which it was made. */
  private made: Made[] = []
  private unfinished: Made[] = []

  constructor(private readonly options: JobOptions) {}

  report(name: string, reason: string) {
    const known = this.failures.find((failure) => failure.name === name)
    if (known) known.reason += ` ${reason}`
    else this.failures.push({ name, reason })
  }

  /**
   * Copies one item. After Stop it leaves no part of the copy behind. When some files fail the
   * rest stays, unless `whole` is set.
   */
  async copy(entry: Entry, target: Folder, name: string, taken?: NameSet, whole = false): Promise<Copied | null> {
    this.made = []
    this.unfinished = []
    const failuresBefore = this.failures.length
    try {
      const copied = await this.copyParts(entry, target, name, taken)
      const isWhole = copied && this.failures.length === failuresBefore
      if (isWhole) return copied
    } catch (error) {
      if (!this.options.signal?.aborted) throw error
      await this.discard()
      throw new StoppedError(this.failures)
    }
    if (whole) await this.discard()
    else for (const { path } of await removeAll(this.unfinished)) this.report(path, t.value.unfinishedStays)
    return null
  }

  /** Only for while the original is still complete. */
  private async discard() {
    const top = this.made[0]
    const left = await removeAll(this.made)
    if (top && left.length) this.report(top.path, t.value.unfinishedStays)
  }

  /** Uses exactly this name when there is no `taken`. */
  private async copyParts(
    entry: Entry,
    target: Folder,
    name: string,
    taken?: NameSet,
    parentPath = '',
  ): Promise<Copied | null> {
    let path = parentPath + name
    const place = async (make: (name: string) => Promise<unknown>) => {
      const makeAs = async (free: string) => {
        path = parentPath + free
        const item = { folder: target, name: free, path }
        try {
          await make(free)
        } catch (error) {
          if (error instanceof UnfinishedFileError) {
            this.made.push(item)
            this.unfinished.push(item)
          }
          throw error
        }
        this.made.push(item)
      }
      await (taken ? makeNew(name, taken, makeAs) : makeAs(name))
    }
    this.options.signal?.throwIfAborted()
    this.options.onProgress?.({ name: path, files: this.files })
    try {
      if (entry.kind === 'file') {
        await place((free) => target.createFile(free, entry, this.options.signal))
        this.files++
        return { name: entry.name }
      }
      const source = await entry.open()
      const entries = await source.list()
      let folder!: Folder
      await place(async (free) => (folder = await target.createFolder(free)))
      // A zip can hold two names that Windows sees as one.
      const names = new NameSet()
      const children: Copied[] = []
      for (const child of entries) {
        const copied = await this.copyParts(child, folder, child.name, names, `${path}/`)
        if (copied) children.push(copied)
      }
      return { name: entry.name, folder: { source, children } }
    } catch (error) {
      this.options.signal?.throwIfAborted()
      this.failures.push({ name: path, reason: explainError(error) })
      return null
    }
  }

  /** Copies an entry, and removes the original only when everything in it was copied. */
  async move(
    entry: Entry,
    source: Folder,
    target: Folder,
    name: string,
    taken?: NameSet,
  ): Promise<boolean> {
    const copied = await this.copy(entry, target, name, taken, true)
    if (!copied) return false
    // From here on the copy may be the only one, so it always stays.
    try {
      await removeCopied(copied, source)
      return true
    } catch (error) {
      const isNotEmpty = error instanceof DOMException && error.name === 'InvalidModificationError'
      this.failures.push({
        name: entry.name,
        reason: isNotEmpty ? t.value.hiddenFilesStay : t.value.originalStays(explainError(error)),
      })
      return false
    }
  }
}

/** Newest first, so a folder is empty when it is its turn. Returns what could not be removed. */
async function removeAll(made: Made[]): Promise<Made[]> {
  const left: Made[] = []
  for (const item of [...made].reverse()) {
    if (!(await removeMade(item.folder, item.name))) left.push(item)
  }
  return left
}

async function removeCopied({ name, folder }: Copied, parent: Folder): Promise<void> {
  for (const child of folder?.children ?? []) await removeCopied(child, folder!.source)
  await parent.removeSingle(name)
}

const isInside = async (entry: Entry, target: Folder) =>
  entry.kind === 'directory' && (await entry.open()).contains(target)

/** Copies entries without ever replacing an existing file. */
export async function copyEntries(
  entries: Entry[],
  target: Folder,
  options: JobOptions = {},
): Promise<Failure[]> {
  return transfer(entries, target, options)
}

/** Copies first, and deletes the original only when everything in it was copied. */
export async function moveEntries(
  entries: Entry[],
  source: Folder,
  target: Folder,
  options: JobOptions = {},
): Promise<Failure[]> {
  if ((await source.contains(target)) && (await target.contains(source))) return []
  return transfer(entries, target, options, source)
}

async function transfer(
  entries: Entry[],
  target: Folder,
  options: JobOptions,
  source?: Folder,
): Promise<Failure[]> {
  const job = new Job(options)
  const taken = new NameSet(await target.names())
  for (const entry of entries) {
    if (await isInside(entry, target)) {
      job.failures.push({ name: entry.name, reason: t.value.insideItself })
      continue
    }
    if (source) await job.move(entry, source, target, entry.name, taken)
    else await job.copy(entry, target, entry.name, taken)
  }
  return job.failures
}

export async function renameEntry(
  entry: Entry,
  newName: string,
  folder: Folder,
  options: JobOptions = {},
): Promise<Failure[]> {
  if (entry.name === newName) return []
  const taken = new NameSet(await folder.names())
  const isSameFile = sameName(entry.name, newName)
  if (!isSameFile && taken.has(newName)) {
    return [{ name: newName, reason: t.value.nameTaken }]
  }

  // "a.txt" and "A.txt" are one file on Windows, so go through a temporary name.
  // On macOS that also goes for the two ways to write "é".
  const steps = isSameFile ? [taken.claim(newName), newName] : [newName]
  let current = entry
  for (const [index, name] of steps.entries()) {
    const job = new Job(options)
    let done = false
    try {
      done = await job.move(current, folder, folder, name)
    } finally {
      if (!done && index) job.report(current.name, t.value.renamedHalfway(entry.name))
    }
    if (!done) return job.failures
    current = (await folder.list()).find((item) => sameName(item.name, name)) ?? current
  }
  return []
}

export async function deleteEntries(
  entries: Entry[],
  folder: Folder,
  { signal, onProgress }: JobOptions = {},
): Promise<Failure[]> {
  const failures: Failure[] = []
  for (const [files, entry] of entries.entries()) {
    signal?.throwIfAborted()
    onProgress?.({ name: entry.name, files })
    try {
      await folder.remove(entry.name)
    } catch (error) {
      failures.push({ name: entry.name, reason: explainError(error) })
    }
  }
  return failures
}
