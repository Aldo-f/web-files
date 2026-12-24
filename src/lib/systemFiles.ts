import { filesIn } from './edits'
import { type Entry, MemoryFolder } from './folders'

/** What Windows and macOS put in folders for themselves. */
const SYSTEM_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])
/** Holds a hidden `._name` for each file in a zip from a Mac. */
const MAC_FOLDER = '__MACOSX'

const isMacFolder = ({ kind, name }: Entry) => kind === 'directory' && name === MAC_FOLDER

/** A name that starts with "._" is only a system file when what it belongs to stands next to it. */
const isSystemFile = ({ kind, name }: Entry, names: Set<string>) =>
  kind === 'file' && (SYSTEM_NAMES.has(name.toLowerCase()) || (name.startsWith('._') && names.has(name.slice(2))))

interface Kept {
  items: Entry[]
  /** The paths of what was left out. */
  leftOut: string[]
}

/** Leaves out the system files of other computers, unless there is nothing else. */
export async function withoutSystemFiles(items: Entry[], signal?: AbortSignal): Promise<Kept> {
  const leftOut: string[] = []
  let kept = 0
  const copy = async (entries: Entry[], target: MemoryFolder, path: string) => {
    signal?.throwIfAborted()
    const names = new Set(entries.map(({ name }) => name))
    for (const entry of entries) {
      if (isSystemFile(entry, names)) leftOut.push(path + entry.name)
      else if (entry.kind === 'file') {
        kept++
        await target.put(entry.name, entry)
      } else if (isMacFolder(entry)) {
        const files = await filesIn(await (await entry.open()).list(), [entry.name])
        leftOut.push(...files.map((found) => path + [...found.path, found.file.name].join('/')))
      } else {
        const source = await entry.open()
        const folder = await target.createFolder(entry.name)
        await copy(await source.list(), folder, `${path}${entry.name}/`)
        folder.unnamed = source.unnamed ?? 0
      }
    }
  }
  const root = new MemoryFolder('')
  await copy(items, root, '')
  return leftOut.length && kept ? { items: await root.list(), leftOut } : { items, leftOut: [] }
}
