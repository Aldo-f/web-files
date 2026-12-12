import { fileEntry, MemoryFolder, type Entry } from './folders'

const fileOf = (entry: FileSystemFileEntry) =>
  new Promise<File>((resolve, reject) => entry.file(resolve, reject))

async function childrenOf(entry: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = entry.createReader()
  const children: FileSystemEntry[] = []
  for (;;) {
    // The browser hands out a folder in parts, and ends with an empty one.
    const part = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    )
    if (!part.length) return children
    children.push(...part)
  }
}

async function fill(folder: MemoryFolder, entry: FileSystemDirectoryEntry) {
  for (const child of await childrenOf(entry)) {
    if (child.isDirectory) {
      await fill(folder.descend([child.name]), child as FileSystemDirectoryEntry)
    } else folder.add([], fileEntry(await fileOf(child as FileSystemFileEntry)))
  }
}

/** Reads dropped files and folders. Must be called while the drop event is handled. */
export function droppedEntries(data: DataTransfer): Promise<Entry[]> {
  const dropped = [...data.items].flatMap((item) => item.webkitGetAsEntry() ?? [])
  return Promise.all(
    dropped.map(async (entry): Promise<Entry> => {
      if (!entry.isDirectory) return fileEntry(await fileOf(entry as FileSystemFileEntry))
      const folder = new MemoryFolder(entry.name)
      await fill(folder, entry as FileSystemDirectoryEntry)
      return { kind: 'directory', name: entry.name, open: async () => folder }
    }),
  )
}
