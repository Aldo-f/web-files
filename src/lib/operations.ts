import type { Entry, Folder } from './folders'
import { NameSet, sameName } from './names'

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
  if (!(error instanceof Error)) return 'Something went wrong.'
  switch (error.name) {
    case 'NotAllowedError':
      return 'The browser has no permission for this. Reconnect the folder and allow access.'
    case 'NotFoundError':
      return 'It no longer exists. Refresh the list.'
    case 'NotReadableError':
      return 'It can’t be read. It may have changed, or another program is using it.'
    case 'NoModificationAllowedError':
      return 'Another program is using it. Close that program and try again.'
    case 'QuotaExceededError':
      return 'There is not enough free space.'
    case 'TypeError':
      return 'The browser doesn’t allow this file name or file type.'
    case 'AbortError':
      return 'The browser blocked this file as unsafe.'
    default:
      return error.message
  }
}

class Job {
  files = 0
  readonly failures: Failure[] = []

  constructor(private readonly options: JobOptions) {}

  async copy(entry: Entry, target: Folder, name: string, path = name): Promise<void> {
    this.options.signal?.throwIfAborted()
    this.options.onProgress?.({ name: path, files: this.files })
    try {
      if (entry.kind === 'file') {
        await target.put(name, entry, this.options.signal)
        this.files++
        return
      }
      const children = await (await entry.open()).list()
      const folder = await target.createFolder(name)
      const taken = new NameSet()
      for (const child of children) {
        // A zip can hold two names that Windows sees as one.
        const childName = taken.claim(child.name)
        await this.copy(child, folder, childName, `${path}/${childName}`)
      }
    } catch (error) {
      this.options.signal?.throwIfAborted()
      this.failures.push({ name: path, reason: explainError(error) })
    }
  }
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
      job.failures.push({ name: entry.name, reason: 'A folder can’t go inside itself.' })
      continue
    }
    const name = taken.claim(entry.name)
    const failuresBefore = job.failures.length
    await job.copy(entry, target, name)
    if (source && job.failures.length === failuresBefore) {
      try {
        await source.remove(entry.name)
      } catch (error) {
        job.failures.push({
          name: entry.name,
          reason: `Copied, but the original is still there. ${explainError(error)}`,
        })
      }
    }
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
  const onlyCaseChanges = sameName(entry.name, newName)
  if (!onlyCaseChanges && taken.has(newName)) {
    return [{ name: newName, reason: 'This name is already used here.' }]
  }

  // "a.txt" and "A.txt" are one file on Windows, so go through a temporary name.
  const steps = onlyCaseChanges ? [taken.claim(newName), newName] : [newName]
  let current = entry
  for (const name of steps) {
    const job = new Job(options)
    await job.copy(current, folder, name)
    if (job.failures.length) return job.failures
    await folder.remove(current.name)
    current = (await folder.list()).find((item) => item.name === name) ?? current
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
