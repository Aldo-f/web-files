import { fileEntry, MemoryFolder, readProblem, type Entry } from './folders'
import { explainError, type Failure, type JobOptions } from './operations'

export interface Dropped {
  entries: Entry[]
  /** What can't be read, with its folder. */
  failures: Failure[]
}

/** Tells what is being read. Throws after Stop. */
type Visit = (path: string[]) => void
/** Throws after Stop, because then the error says nothing about the file. */
type Report = (path: string[], error: unknown) => void

/** Null when it can't be read. An entry for it would only fail much later, when a zip is saved. */
async function readFile(entry: FileSystemFileEntry, path: string[], visit: Visit, report: Report): Promise<File | null> {
  visit(path)
  try {
    const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject))
    const problem = await readProblem(file)
    if (problem) throw problem
    return file
  } catch (error) {
    report(path, error)
    return null
  }
}

/** The browser hands out a folder in parts, and ends with an empty one. */
async function* childrenOf(entry: FileSystemDirectoryEntry): AsyncGenerator<FileSystemEntry> {
  const reader = entry.createReader()
  for (;;) {
    const part = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (!part.length) return
    yield* part
  }
}

async function fill(
  folder: MemoryFolder,
  entry: FileSystemDirectoryEntry,
  path: string[],
  visit: Visit,
  report: Report,
) {
  try {
    for await (const child of childrenOf(entry)) {
      const childPath = [...path, child.name]
      if (child.isDirectory) {
        await fill(folder.descend([child.name]), child as FileSystemDirectoryEntry, childPath, visit, report)
      } else {
        const file = await readFile(child as FileSystemFileEntry, childPath, visit, report)
        if (file) folder.add([], fileEntry(file))
      }
    }
  } catch (error) {
    report(path, error)
  }
}

/**
 * Takes the files and folders of a drop. Must be called while the event is handled, but reading
 * them can be done later.
 */
export function takeDropped(data: DataTransfer): (options?: JobOptions) => Promise<Dropped> {
  const dropped = [...data.items].flatMap((item) => item.webkitGetAsEntry() ?? [])
  return (options) => readAll(dropped, options)
}

async function readAll(dropped: FileSystemEntry[], { signal, onProgress }: JobOptions = {}): Promise<Dropped> {
  const failures: Failure[] = []
  const visit: Visit = (path) => {
    signal?.throwIfAborted()
    onProgress?.({ name: path.join('/'), files: 0 })
  }
  const report: Report = (path, error) => {
    signal?.throwIfAborted()
    failures.push({ name: path.join('/'), reason: explainError(error) })
  }
  const read = async (entry: FileSystemEntry): Promise<Entry | null> => {
    if (!entry.isDirectory) {
      const file = await readFile(entry as FileSystemFileEntry, [entry.name], visit, report)
      return file && fileEntry(file)
    }
    const folder = new MemoryFolder(entry.name)
    await fill(folder, entry as FileSystemDirectoryEntry, [entry.name], visit, report)
    return { kind: 'directory', name: entry.name, open: async () => folder }
  }
  const entries = (await Promise.all(dropped.map(read))).filter((entry) => entry !== null)
  return { entries, failures }
}
