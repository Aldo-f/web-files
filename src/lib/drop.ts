import { fileEntry, MemoryFolder, readProblem, type Entry } from './folders'
import { explainError, type Failure } from './operations'

export interface Dropped {
  entries: Entry[]
  /** What can't be read, with its folder. */
  failures: Failure[]
}

type Report = (path: string[], error: unknown) => void

/** Null when it can't be read. An entry for it would only fail much later, when a zip is saved. */
async function readFile(entry: FileSystemFileEntry, path: string[], report: Report): Promise<File | null> {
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

async function fill(folder: MemoryFolder, entry: FileSystemDirectoryEntry, path: string[], report: Report) {
  try {
    for await (const child of childrenOf(entry)) {
      const childPath = [...path, child.name]
      if (child.isDirectory) {
        await fill(folder.descend([child.name]), child as FileSystemDirectoryEntry, childPath, report)
      } else {
        const file = await readFile(child as FileSystemFileEntry, childPath, report)
        if (file) folder.add([], fileEntry(file))
      }
    }
  } catch (error) {
    report(path, error)
  }
}

/** Reads dropped files and folders. Must be called while the drop event is handled. */
export async function droppedEntries(data: DataTransfer): Promise<Dropped> {
  const dropped = [...data.items].flatMap((item) => item.webkitGetAsEntry() ?? [])
  const failures: Failure[] = []
  const report: Report = (path, error) => failures.push({ name: path.join('/'), reason: explainError(error) })
  const read = async (entry: FileSystemEntry): Promise<Entry | null> => {
    if (!entry.isDirectory) {
      const file = await readFile(entry as FileSystemFileEntry, [entry.name], report)
      return file && fileEntry(file)
    }
    const folder = new MemoryFolder(entry.name)
    await fill(folder, entry as FileSystemDirectoryEntry, [entry.name], report)
    return { kind: 'directory', name: entry.name, open: async () => folder }
  }
  const entries = (await Promise.all(dropped.map(read))).filter((entry) => entry !== null)
  return { entries, failures }
}
