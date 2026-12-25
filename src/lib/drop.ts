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

export type Pasted =
  | { kind: 'picture'; file: File }
  | { kind: 'text'; text: string }
  | { kind: 'files'; read: (options?: JobOptions) => Promise<Dropped> }

/** A picture that isn't a file, such as a screenshot. Browsers name it image.png, and made it just now. */
const JUST_NOW = 10_000
const isScreenshot = (file: File) =>
  file.type.startsWith('image/') && /^image\.\w+$/.test(file.name) && Date.now() - file.lastModified < JUST_NOW

/** Must be called while the event is handled. Returns null when there is nothing to add. */
export function takePasted(data: DataTransfer): Pasted | null {
  const files = [...data.files]
  const text = data.getData('text/plain')
  const [file] = files
  if (file && !(files.length === 1 && isScreenshot(file))) {
    const read = takeDropped(data)
    return {
      kind: 'files',
      read: async (options) => {
        const pasted = await read(options)
        // Not every browser tells more about a pasted file than its contents.
        return pasted.entries.length || pasted.failures.length ? pasted : { entries: files.map((one) => fileEntry(one)), failures: [] }
      },
    }
  }
  // Cells from a spreadsheet come with a picture of them.
  if (text.trim()) return { kind: 'text', text }
  return file ? { kind: 'picture', file } : null
}
