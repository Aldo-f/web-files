import { t } from '@/i18n'
import { AccessLostError, DiskFolder, NameTakenError, type Entry, type Folder } from './folders'
import { withLock } from './locks'
import { explainError, forParts, moveEntries, StoppedError, type Failure, type JobOptions } from './operations'
import { ORIGIN, originOf, tidyTrash, type TrashPlace, usingDeletion } from './trash'

/** The name that the app gives to the folder of a deletion, with a number for the second one in a second. */
const DELETION = /^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d( \(\d+\))?$/

/** Items that go back together. */
interface Group {
  /** The folder of the deletion and the opened folders below it. Empty for something the app didn't put there. */
  inside: DiskFolder[]
  /** Null for everything. */
  names: string[] | null
}

const folderOf = async (entry: Entry) => {
  const folder = entry.kind === 'directory' ? await entry.open() : null
  return folder instanceof DiskFolder ? folder : null
}

/** Older deletions don't tell where they came from. */
export async function splitByOrigin(items: Entry[], { base, inside }: TrashPlace) {
  const known: Entry[] = []
  const unknown: Entry[] = []
  for (const item of items) {
    const deletion = inside[0] ?? (await folderOf(item))
    const isKnown = base && deletion && (await originOf(deletion))
    const list = isKnown ? known : unknown
    list.push(item)
  }
  return { known, unknown }
}

/** Puts items back where they came from, or in `target`. Never replaces a file. */
export async function restoreItems(
  items: Entry[],
  place: TrashPlace,
  options: JobOptions,
  target?: Folder,
): Promise<Failure[]> {
  const failures: Failure[] = []
  const groups = await groupsOf(items, place)
  const each = forParts(options, groups.length)
  for (const [index, group] of groups.entries()) {
    try {
      options.signal?.throwIfAborted()
      failures.push(...(await restoreGroup(group, place, each, target)))
    } catch (error) {
      const isAborted = options.signal?.aborted
      const later = isAborted ? [] : notDone(groups.slice(index + 1), place)
      if (error instanceof StoppedError) {
        // The number of finished files doesn't include those of earlier groups.
        throw new StoppedError([...failures, ...error.failures, ...later], error.cause, index ? '' : error.finished)
      }
      const loss = isAborted || error instanceof AccessLostError ? error : await (place.base ?? place.trash).whyLost()
      if (loss) throw new StoppedError([...failures, ...(isAborted ? [] : notDone([group], place)), ...later], loss)
      const name = error instanceof NameTakenError ? error.message : nameOf(group, place)
      failures.push({ name, reason: explainError(error) })
    }
  }
  return failures
}

const nameOf = ({ inside, names }: Group, { trash }: TrashPlace) => inside[0]?.name ?? names?.[0] ?? trash.name

const notDone = (groups: Group[], place: TrashPlace): Failure[] =>
  groups.map((group) => ({ name: nameOf(group, place), reason: t.value.notDone }))

async function groupsOf(items: Entry[], { inside }: TrashPlace): Promise<Group[]> {
  if (inside.length) return [{ inside, names: items.map(({ name }) => name) }]
  return Promise.all(
    items.map(async (item) => {
      const folder = await folderOf(item)
      const isDeletion = folder && (DELETION.test(item.name) || (await originOf(folder)))
      return isDeletion ? { inside: [folder], names: null } : { inside: [], names: [item.name] }
    }),
  )
}

async function restoreGroup(
  { inside, names }: Group,
  { base, trash }: TrashPlace,
  options: JobOptions,
  target?: Folder,
): Promise<Failure[]> {
  const [deletion, ...below] = inside
  const source = inside.at(-1) ?? trash
  let isPlaced = false
  const onDone: JobOptions['onDone'] = (placed) => {
    isPlaced = true
    options.onDone?.(placed)
  }

  const move = async () => {
    const origin = deletion ? await originOf(deletion) : null
    const present = await source.list()
    const isOwn = ({ name }: Entry) => !!origin && source === deletion && name === ORIGIN
    const items = present.filter((item) => (names ? names.includes(item.name) : !isOwn(item)))
    const missing = (names ?? []).filter((name) => !items.some((item) => item.name === name))
    const gone = missing.map((name) => ({ name, reason: t.value.errors.notInTrash }))
    if (!items.length) return gone
    const made = new MadeFolders()
    try {
      const to = target ?? (await made.open(base, origin, below))
      return [...gone, ...(await moveEntries(items, source, to, { ...options, onDone }))]
    } finally {
      if (isPlaced) await removeEmptied(inside)
      else await made.remove()
    }
  }

  // Another tab can still be moving files in or out.
  if (!deletion) return move()
  try {
    return await withLock(usingDeletion(deletion.name), move, options.signal)
  } finally {
    await tidyTrash(base, trash, deletion.name).catch(() => {})
  }
}

/** Opens the folder that files came from, and makes what is missing. */
class MadeFolders {
  private readonly made: { parent: DiskFolder; name: string }[] = []

  async open(base: DiskFolder | null, origin: string[] | null, below: DiskFolder[]): Promise<DiskFolder> {
    // Another program removed the file that tells the place.
    if (!base || !origin) throw new DOMException('No origin', 'NotFoundError')
    let folder = base
    for (const name of [...origin, ...below.map((level) => level.name)]) folder = await this.step(folder, name)
    return folder
  }

  /** For when nothing came back. Leaves a folder that has something in it by now. */
  async remove() {
    for (const { parent, name } of this.made.reverse()) await parent.removeSingle(name).catch(() => {})
  }

  private async step(parent: DiskFolder, name: string): Promise<DiskFolder> {
    try {
      const known = await parent.findFolder(name)
      if (known) return known
      const folder = await parent.createFolder(name).catch((error: unknown) => {
        if (error instanceof NameTakenError) return null
        throw error
      })
      if (folder) this.made.push({ parent, name })
      // The disk can write the same name in another way.
      return folder ?? (await parent.openFolder(name))
    } catch (error) {
      const isFile = error instanceof DOMException && error.name === 'TypeMismatchError'
      throw isFile ? new NameTakenError(name) : error
    }
  }
}

/** Folders in the deleted files from which everything was put back. The disk refuses when something is left. */
async function removeEmptied(inside: DiskFolder[]) {
  for (let index = inside.length - 1; index > 0; index--) {
    await inside[index - 1]!.removeSingle(inside[index]!.name).catch(() => {})
  }
}
