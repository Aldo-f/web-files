import { t } from '@/i18n'
import type { Entry, Folder } from './folders'
import { endingOf } from './names'
import { Job, StoppedError, type Failure, type JobOptions } from './operations'

export interface NewName {
  entry: Entry
  name: string
}

export type NameChange =
  | { way: 'number'; name: string; start: number }
  | { way: 'replace'; find: string; replacement: string }

/** The new names in the order of `entries`. What comes after the last dot of a file stays. */
export function newNamesFor(entries: Entry[], change: NameChange): string[] {
  const width = change.way === 'number' ? String(change.start + entries.length - 1).length : 0
  return entries.map(({ name, kind }, index) => {
    const ending = endingOf(name, kind === 'directory')
    if (change.way === 'number') {
      const base = change.name.trim()
      return base && `${base} ${String(change.start + index).padStart(width, '0')}${ending}`
    }
    if (!change.find) return name
    const base = name.slice(0, name.length - ending.length).replaceAll(change.find, () => change.replacement)
    // Only an ending is left, which would be a hidden file on some systems.
    return base && base + ending
  })
}

/** Why each new name can't be used, or null when it can. `others` are the names that stay in the folder. */
export function problemsWith(entries: Entry[], names: string[], folder: Folder, others: string[]): (string | null)[] {
  const taken = folder.nameSet(others)
  const seen = folder.nameSet()
  const double = folder.nameSet()
  for (const name of names) {
    if (seen.has(name)) double.add(name)
    seen.add(name)
  }
  return names.map((name, index) => {
    const isUnchanged = name === entries[index]!.name
    return (isUnchanged ? null : taken.problem(name)) ?? (double.has(name) ? t.value.nameTaken : null)
  })
}

async function find(folder: Folder, name: string): Promise<Entry> {
  const entry = (await folder.list()).find((item) => item.name === name)
  if (!entry) throw new DOMException('', 'NotFoundError')
  return entry
}

/**
 * Files that want each other's names, where each one wants the name of the next. One gets a
 * temporary name to make room. All of them get their new name, or all go back to their old one.
 */
async function renameCircle(circle: NewName[], folder: Folder, temporary: string, job: Job): Promise<boolean> {
  const [first, ...others] = circle as [NewName, ...NewName[]]
  const steps = [
    { from: first.entry.name, to: temporary },
    ...others.toReversed().map(({ entry, name }) => ({ from: entry.name, to: name })),
    { from: temporary, to: first.name },
  ]
  const done: typeof steps = []
  let problem: unknown
  try {
    for (const step of steps) {
      if ((await job.move(await find(folder, step.from), folder, folder, step.to)) !== 'done') break
      done.push(step)
    }
  } catch (error) {
    problem = error
  }
  if (done.length === steps.length) return true

  const back = new Job({})
  for (const { from, to } of done.reverse()) {
    const isBack = await find(folder, to)
      .then((entry) => back.move(entry, folder, folder, from))
      .then((outcome) => outcome === 'done', () => false)
    if (!isBack && to === temporary) job.report(temporary, t.value.renamedHalfway(first.entry.name))
  }
  if (problem) throw problem
  return false
}

/**
 * Renames items without replacing anything, also when they take over each other's names. After Stop
 * or an error each item has its old or its new name.
 */
export async function renameEntries(changes: NewName[], folder: Folder, options: JobOptions = {}): Promise<Failure[]> {
  const { signal, onProgress, onDone } = options
  const job = new Job({ signal, onProgress })
  const waiting = new Set(changes.filter(({ entry, name }) => entry.name !== name))
  const names = await folder.names()
  /** For a free temporary name. */
  const used = folder.nameSet(names)
  for (const { name } of waiting) used.add(name)

  const holders = new Map<string, Set<string>>()
  for (const name of names) {
    const key = used.key(name)
    holders.set(key, (holders.get(key) ?? new Set()).add(name))
  }
  const wanted = new Map([...waiting].map((change) => [used.key(change.name), change]))
  const byName = new Map([...waiting].map((change) => [change.entry.name, change]))
  const holderOf = ({ name }: NewName) => holders.get(used.key(name))?.values().next().value
  const isReady = (change: NewName) => waiting.has(change) && holderOf(change) === undefined

  const finish = (change: NewName) => {
    waiting.delete(change)
    holders.get(used.key(change.entry.name))?.delete(change.entry.name)
    holders.set(used.key(change.name), new Set([change.name]))
    onDone?.({ from: change.entry.name, to: change.name, isMoved: true })
  }

  /** From this item, by who has the name it wants. Null when that doesn't lead back to it. */
  const circleFrom = (start: NewName): NewName[] | null => {
    const circle = [start]
    for (;;) {
      const next = byName.get(holderOf(circle.at(-1)!) ?? '')
      if (next === start) return circle
      if (!next || !waiting.has(next) || circle.includes(next)) return null
      circle.push(next)
    }
  }

  const skip = (change: NewName) => {
    waiting.delete(change)
    job.skip([change.entry])
  }

  try {
    const ready = [...waiting].filter(isReady)
    for (let change = ready.shift(); change; change = ready.shift()) {
      const { entry, name } = change
      if ((await job.move(entry, folder, folder, name)) !== 'done') {
        waiting.delete(change)
        continue
      }
      finish(change)
      const next = wanted.get(used.key(entry.name))
      if (next && isReady(next)) ready.unshift(next)
    }
    for (const start of [...waiting]) {
      if (!waiting.has(start)) continue
      const circle = circleFrom(start)
      if (!circle) {
        skip(start)
        continue
      }
      signal?.throwIfAborted()
      const temporary = used.claim(start.entry.name, start.entry.kind === 'directory')
      // Stop waits for the whole circle, because halfway a file has a temporary name.
      const own = new Job({ onProgress: ({ name, files }) => onProgress?.({ name, files: files + job.files }) })
      const isDone = await renameCircle(circle, folder, temporary, own).finally(() => job.failures.push(...own.failures))
      job.files += isDone ? circle.length : 0
      if (isDone) circle.forEach(finish)
      else circle.filter(({ entry }) => !own.failures.some(({ item }) => item === entry.name)).forEach(skip)
      circle.forEach((change) => waiting.delete(change))
    }
    return job.failures
  } catch (error) {
    if (signal?.aborted) throw error
    const failed = new Set(job.failures.map(({ item }) => item))
    job.skip([...waiting].map(({ entry }) => entry).filter(({ name }) => !failed.has(name)))
    throw job.stopped(error instanceof StoppedError ? error.cause : error)
  }
}
