import { t } from '@/i18n'
import { DiskFolder, versionOf, writing, type Entry } from './folders'
import { whenUnused } from './locks'
import { explainError, type Failure } from './operations'

/** Chromium writes to this file first, and puts it in place of the real one at the end. */
const SWAP = '.crswap'

/** An empty file whose contents never arrived, such as when a USB stick was pulled out. */
export interface Leftover {
  name: string
  /** Changes when a program writes to the file or to its temporary file. */
  version: string
}

/** An empty file alone can be meant to be empty, so only its own temporary file proves this. */
export async function findLeftovers(folder: DiskFolder, entries: Entry[]): Promise<Leftover[]> {
  const names = new Set(entries.map(({ name }) => name))
  const isSuspect = (entry: Entry) => entry.kind === 'file' && entry.size === 0 && names.has(entry.name + SWAP)
  const checks = entries
    .filter(isSuspect)
    .map(({ name }) => whenUnused(writing(name), () => inspect(folder, name)).catch(() => null))
  return (await Promise.all(checks)).filter((leftover) => leftover !== null)
}

/** Checks each file again first, because it can have been used since it was found. */
export async function removeLeftovers(folder: DiskFolder, leftovers: Leftover[]): Promise<Failure[]> {
  const failures: Failure[] = []
  for (const { name, version } of leftovers) {
    const remove = async () => {
      if ((await inspect(folder, name))?.version !== version) return t.value.errors.changed
      // In this order, because without its temporary file nothing shows that the file is incomplete.
      await folder.removeSingle(name)
      await folder.removeSingle(name + SWAP)
      return ''
    }
    const reason = await whenUnused(writing(name), remove).catch(explainError)
    if (reason !== '') failures.push({ name, reason: reason ?? t.value.errors.inUse })
  }
  return failures
}

async function inspect(folder: DiskFolder, name: string): Promise<Leftover | null> {
  const [file, swap] = await Promise.all([name, name + SWAP].map((item) => folder.fileNamed(item)))
  if (!file || !swap || file.size) return null
  return { name, version: `${versionOf(file)} ${versionOf(swap)}` }
}
