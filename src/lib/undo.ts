import { t } from '@/i18n'
import { markSecret } from './edits'
import { DiskFolder, isNotEmpty, type Folder } from './folders'
import { explainError, forParts, moveEntries, type Failure, type JobOptions, type Placed } from './operations'
import { renameEntries } from './renameSeveral'
import type { Level } from './search'
import type { Trash } from './trash'

/** A folder by its names, because renaming a folder and back makes a new one. */
export interface Spot {
  level: Level
  names: string[]
}

/** Names from the one folder to the other below it. */
async function namesTo(root: Folder, folder: Folder): Promise<string[] | null> {
  if (root instanceof DiskFolder && folder instanceof DiskFolder) return root.handle.resolve(folder.handle)
  if (root === folder) return []
  for (const entry of await root.list()) {
    if (entry.kind !== 'directory') continue
    const names = await namesTo(await entry.open(), folder)
    if (names) return [entry.name, ...names]
  }
  return null
}

export async function spotOf(folder: Folder, level: Level | null): Promise<Spot> {
  const names = level && (await namesTo(level.folder, folder).catch(() => null))
  return names ? { level, names } : { level: { folder }, names: [] }
}

/** Fails with a `NotFoundError` when the folder is gone. */
async function openSpot({ level, names }: Spot): Promise<Folder> {
  let folder = level.folder
  for (const name of names) {
    const entry = (await folder.list({ onlyNames: true })).find((item) => item.kind === 'directory' && item.name === name)
    if (entry?.kind !== 'directory') throw new DOMException(name, 'NotFoundError')
    folder = await entry.open()
  }
  return folder
}

/** How to take back one action. What is taken back is not done again when it is tried another time. */
export interface Undo {
  /** Where the items are now, and their names there. */
  at: Spot
  names(): string[]
  /** How many items are not back yet. */
  left(): number
  /** All folders that change. */
  spots: Spot[]
  run(options: JobOptions): Promise<Failure[]>
}

type Pair = Pick<Placed, 'from' | 'to'>

const gone = ({ from }: Pair): Failure => ({ name: from, reason: t.value.errors.notFound })

export function undoRename(at: Spot, renamed: Pair[]): Undo {
  let left = renamed
  return {
    at,
    names: () => left.map(({ to }) => to),
    left: () => left.length,
    spots: [at],
    async run({ onNewName, ...options }) {
      const folder = await openSpot(at)
      const entries = await folder.list()
      const found = left.flatMap((pair) => entries.find(({ name }) => name === pair.to) ?? [])
      const missing = left.filter(({ to }) => !found.some(({ name }) => name === to))
      left = left.filter((pair) => !missing.includes(pair))
      const own = new Set(left.map(({ to }) => to))
      const taken = folder.nameSet((await folder.names()).filter((name) => !own.has(name)))
      const changes = found.map((entry, index) => {
        const { from } = left[index]!
        const name = taken.claim(from, entry.kind === 'directory')
        if (name !== from) onNewName?.(name)
        return { entry, name }
      })
      const onDone = (placed: Placed) => {
        left = left.filter(({ to }) => to !== placed.from)
        options.onDone?.(placed)
      }
      const failures = await renameEntries(changes, folder, { ...options, onDone })
      return [...missing.map(gone), ...failures]
    },
  }
}

export function undoMove(source: Spot, target: Spot, moved: Pair[]): Undo {
  let left = moved
  return {
    at: target,
    names: () => left.map(({ to }) => to),
    left: () => left.length,
    spots: [source, target],
    async run(options) {
      const [from, to] = [await openSpot(target), await openSpot(source)]
      const entries = await from.list()
      const missing = left.filter((pair) => !entries.some(({ name }) => name === pair.to))
      left = left.filter((pair) => !missing.includes(pair))
      const oldNames = new Map(left.map((pair) => [pair.to, pair.from]))
      const found = entries.filter(({ name }) => oldNames.has(name))
      // Something else can have the name by now, such as a file that was already in the archive.
      if (target.level.archive?.isBehindPassword) await markSecret(found)
      const onDone = (placed: Placed) => {
        left = left.filter((pair) => pair.to !== placed.from)
        options.onDone?.(placed)
      }
      const nameOf = ({ name }: { name: string }) => oldNames.get(name)!
      const failures = await moveEntries(found, from, to, { ...options, onDone }, nameOf)
      return [...missing.map(gone), ...failures]
    },
  }
}

export function undoCreate(at: Spot, name: string): Undo {
  let left = [name]
  return {
    at,
    names: () => left,
    left: () => left.length,
    spots: [at],
    async run() {
      const folder = await openSpot(at)
      const isThere = (await folder.names()).includes(name)
      try {
        // Only when it is still empty, because nothing that was put in it since may be lost.
        if (isThere) await folder.removeSingle(name)
      } catch (error) {
        if (!isNotEmpty(error)) throw error
        return [{ name, reason: t.value.errors.notEmpty }]
      }
      left = []
      return isThere ? [] : [gone({ from: name, to: name })]
    },
  }
}

async function hasSameContents(some: Blob, other: Blob) {
  if (some.size !== other.size) return false
  const [bytes, others] = await Promise.all([some, other].map(async (blob) => new Uint8Array(await blob.arrayBuffer())))
  return bytes!.every((byte, index) => byte === others![index])
}

/** For a file that this app just made. What was changed in it since may not be lost. */
export function undoCreateFile(at: Spot, name: () => string, made: File): Undo {
  let isUndone = false
  return {
    at,
    names: () => [name()],
    left: () => (name() && !isUndone ? 1 : 0),
    spots: [at],
    async run({ signal }) {
      const folder = await openSpot(at)
      const entry = (await folder.list()).find((item) => item.kind === 'file' && item.name === name())
      if (entry?.kind === 'file') {
        if (!(await hasSameContents(await entry.read(signal), made))) return [{ name: name(), reason: t.value.errors.changedSince }]
        await folder.removeSingle(name())
      }
      isUndone = true
      return entry ? [] : [gone({ from: name(), to: name() })]
    },
  }
}

export function undoDelete(at: Spot, trash: Trash): Undo {
  return {
    at,
    // They are not in this folder, so nothing that is open can be one of them.
    names: () => [],
    left: () => (trash.canRestore ? 1 : 0),
    spots: [at],
    // Nothing moves when the folder is gone.
    run: async (options) => trash.restore(await openSpot(at), options),
  }
}

/** Takes back several actions as one. What can't go back doesn't stop the others. */
export function undoTogether(undos: [Undo, ...Undo[]]): Undo {
  return {
    at: undos[0].at,
    names: () => undos.flatMap((undo) => undo.names()),
    left: () => undos.reduce((sum, undo) => sum + undo.left(), 0),
    spots: undos.flatMap(({ spots }) => spots),
    run: async (options) => {
      const failures: Failure[] = []
      const each = forParts(options, undos.length)
      for (const undo of undos) {
        if (!undo.left()) continue
        try {
          failures.push(...(await undo.run(each)))
        } catch (error) {
          options.signal?.throwIfAborted()
          failures.push({ name: undo.at.names.at(-1) ?? undo.at.level.folder.name, reason: explainError(error) })
        }
      }
      return failures
    },
  }
}
