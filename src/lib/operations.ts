import { t } from '@/i18n'
import { NameTakenError, type Entry, type Folder } from './folders'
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

export function explainError(error: unknown): string {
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

class Job {
  files = 0
  readonly failures: Failure[] = []

  constructor(private readonly options: JobOptions) {}

  /** Uses exactly this name when there is no `taken`. */
  async copy(
    entry: Entry,
    target: Folder,
    name: string,
    taken?: NameSet,
    parentPath = '',
  ): Promise<Copied | null> {
    let path = parentPath + name
    const place = async (make: (name: string) => Promise<unknown>) => {
      const makeAs = (free: string) => {
        path = parentPath + free
        return make(free)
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
        const copied = await this.copy(child, folder, child.name, names, `${path}/`)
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
    const failuresBefore = this.failures.length
    const copied = await this.copy(entry, target, name, taken)
    if (!copied || this.failures.length > failuresBefore) return false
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
  for (const name of steps) {
    const job = new Job(options)
    if (!(await job.move(current, folder, folder, name))) return job.failures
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
