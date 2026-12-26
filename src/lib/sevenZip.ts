import type { SevenZipModule } from '../../vendor/7-zip/7zz.js'
import { blamesPassword, itemErrors, listedItems, type ItemError, type ListedItem } from './sevenZipLog'

export interface UnpackRequest {
  file: File
  name: string
  password: string
  limit: number
}

export interface FailedItem {
  path: string
  problem: 'damaged' | 'unsupported'
}

interface UnpackedFile {
  path: string[]
  file: File
}

export type UnpackResult =
  | {
      status: 'done'
      files: UnpackedFile[]
      folders: string[][]
      /** The number of links that can't be shown. */
      links: number
      /** Files that are left out, because their contents can't be trusted. */
      failed: FailedItem[]
    }
  | { status: 'password' | 'large' | 'damaged' | 'unsupported' | 'unavailable'; hidesNames?: boolean }

const OUTPUT = '/out'
/** A .tar in one of these is just a file. */
const HOLDS_FILES = /\.(zipx?|iso|cab|wim|lzh|lha|arj|cpio|cb[r7z]|jar)$/i
const FATAL = 2

/** Stops 7-Zip in the middle of its work. */
class TooLargeError extends Error {}

/** Unpacks an archive in memory. `start` gives a new 7-Zip that writes its messages to `print`. */
export async function unpack(
  { file, name, password, limit }: UnpackRequest,
  start: (print: (line: string) => void) => Promise<SevenZipModule>,
): Promise<UnpackResult> {
  let log: string[] = []
  const program = await start((line) => log.push(line))
  const run = (command: string, archive: string, ...options: string[]) => {
    log = []
    const all = [command, ...options, `-p${password}`, '-y', '-bd', '--', archive]
    try {
      return { code: program.callMain(all), text: log.join('\n') }
    } catch (error) {
      // An uncaught error inside 7-Zip arrives as a number. That happens when file names are
      // encrypted and the password is missing or wrong.
      if (typeof error !== 'number') throw error
      return { code: FATAL, text: 'ERROR: Wrong password' }
    }
  }
  const { FS } = program

  // Unpacking "a.tar.gz" gives "a.tar", so the name matters.
  let input = `/${name.replace(/\//g, '_')}`
  FS.writeFile(input, new Uint8Array(await file.arrayBuffer()))

  for (let layer = 0; ; layer++) {
    const output = `${OUTPUT}${layer}`
    const listing = run('l', input, '-slt')
    if (blamesPassword(listing.text, input) && listing.code) return { status: 'password', hidesNames: true }
    if (listing.code > 1) return { status: 'damaged' }
    const items = listedItems(listing.text)
    const size = items.reduce((sum, item) => sum + item.size, 0)
    // A .gz has no real size: its last 4 bytes can also be from a damaged or longer file.
    const hasSize = !/^Type = gzip$/m.test(listing.text)
    if (hasSize && size > limit) return { status: 'large' }

    // Stays empty when there is nothing in the archive.
    FS.mkdir(output)
    for (const path of sharedNames(items.map(({ path }) => path))) makeFolders(program, output, path)
    // `-snl-` never makes or follows a symbolic link, which can point anywhere.
    // `-aou` numbers files with the same name. Otherwise the last one replaces the others.
    const result = withLimit(program, limit, () => run('x', input, `-o${output}`, '-aou', '-snl-'))
    if (!result) return { status: 'large' }
    if (blamesPassword(result.text, input)) return { status: 'password' }
    const failed = result.code > 1 ? failedItems(result.text, items, output) : []
    if (!failed) return { status: 'damaged' }
    FS.unlink(input)

    const names = list(program, output)
    const isWrapper = layer === 0 && !HOLDS_FILES.test(name)
    if (!failed.length && isWrapper && names.length === 1 && isInnerArchive(program, `${output}/${names[0]}`)) {
      input = `${output}/${names[0]}`
      continue
    }
    const { files: found, folders } = collect(program, output)
    const files = failed.length ? onlyGood(found, items, failed) : found
    const { linked, missing, refused } = readLinks(items, files)
    const isLinkOnly = ({ path, file }: UnpackedFile) => {
      const name = path.join('/')
      // 7-Zip leaves an empty file for a link that points outside.
      return linked.has(name) || (refused.has(name) && !file.size)
    }
    const all = [...files.filter((file) => !isLinkOnly(file)), ...linked.values()]
    if (all.reduce((sum, { file }) => sum + file.size, 0) > limit) return { status: 'large' }
    if (failed.length && !all.length) {
      return { status: failed.every(({ problem }) => problem === 'unsupported') ? 'unsupported' : 'damaged' }
    }
    return { status: 'done', files: all, folders, links: missing, failed }
  }
}

const cleanPath = (path: string) => path.split('/').filter((part) => part && part !== '.').join('/')

function countPaths(items: ListedItem[]): Map<string, number> {
  const times = new Map<string, number>()
  for (const path of items.map((item) => cleanPath(item.path))) times.set(path, (times.get(path) ?? 0) + 1)
  return times
}

/**
 * The files that could not be unpacked well. Links don't count, because those are read from the
 * listing. Null when it isn't sure which files have a problem.
 */
function failedItems(log: string, items: ListedItem[], folder: string): FailedItem[] | null {
  const isHarmless = ({ reason, about }: ItemError, index: number, all: ItemError[]) => {
    switch (reason) {
      // Extra bytes after a .gz don't change what was in it.
      case 'There are some data after the end of the payload data':
      // The file system of this 7-Zip has no hard links.
      case 'Cannot create hard link':
      case 'Dangerous link path was ignored':
        return true
      case 'Cannot set file attribute':
        // Always follows on a hard link that couldn't be made.
        return (
          all[index - 1]?.reason === 'Cannot create hard link' &&
          all[index - 1]!.about.includes(` : ${about.slice(about.lastIndexOf(` : ${folder}/`) + 3)} : `)
        )
      case 'Unsupported Method':
        return items.some(({ path, sameAs }) => sameAs && path === about)
      default:
        return false
    }
  }
  const errors = itemErrors(log)?.filter((error, index, all) => !isHarmless(error, index, all))
  if (!errors) return null
  if (!errors.length) return []

  // Files with the same name get a number, and then the message can be about any of them.
  const times = countPaths(items)
  const isClear = [...times.values()].every((count) => count === 1) && errors.every(({ about }) => times.has(cleanPath(about)))
  if (!isClear) return null
  return errors.map(({ reason, about }) => ({
    path: cleanPath(about),
    problem: reason === 'Unsupported Method' ? 'unsupported' : 'damaged',
  }))
}

/** After an error, only files that are certainly fine. Others are added to `failed`. */
function onlyGood(files: UnpackedFile[], items: ListedItem[], failed: FailedItem[]): UnpackedFile[] {
  const bad = new Set(failed.map(({ path }) => path))
  const known = countPaths(items)
  return files.filter((file) => {
    const path = file.path.join('/')
    if (bad.has(path)) return false
    if (known.has(path)) return true
    failed.push({ path, problem: 'damaged' })
    return false
  })
}

/**
 * Hard links get the contents of the file they name. It is only looked up between the files that
 * were unpacked, so a link can't reach anything else.
 */
function readLinks(items: ListedItem[], files: UnpackedFile[]) {
  const isSafe = (path: string) => !path.split('/').includes('..')
  const known = new Map(files.map(({ path, file }) => [path.join('/'), file]))
  const times = countPaths(items)
  const linked = new Map<string, UnpackedFile>()
  const refused = new Set<string>()
  let missing = items.filter((item) => item.isSymbolicLink).length
  for (const item of items) {
    if (!item.sameAs) continue
    const path = cleanPath(item.path)
    const target = cleanPath(item.sameAs)
    // With two files of that name it isn't clear which one is meant.
    const original = times.get(target) === 1 ? known.get(target) : undefined
    if (!original || !isSafe(item.path) || !isSafe(item.sameAs)) {
      missing++
      if (times.get(path) === 1) refused.add(path)
      continue
    }
    const parts = path.split('/')
    const file = new File([original], parts.at(-1)!, { lastModified: original.lastModified })
    linked.set(path, { path: parts, file })
    known.set(path, file)
  }
  return { linked, missing, refused }
}

/**
 * The paths that are both a file and a folder. When the file comes first, 7-Zip can't make the
 * folder and gives up. When the folder is there already, it numbers the file.
 */
function sharedNames(paths: string[]): string[] {
  const parents = new Set(paths.map((path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))))
  return paths.filter((path) => parents.has(path) && !path.split('/').includes('..'))
}

/**
 * Whether it is the .tar in a .tar.gz or .deb, or the .cpio in a .rpm. Also by its contents, because
 * a copy can be called "a.tar (2)". Very old ones have no mark.
 */
function isInnerArchive({ FS }: SevenZipModule, path: string): boolean {
  if (!FS.isFile(FS.lstat(path).mode)) return false
  if (/\.(tar|cpio)$/i.test(path)) return true
  const mark = new Uint8Array(5)
  const file = FS.open(path, 'r')
  FS.read(file, mark, 0, mark.length, 257)
  FS.close(file)
  return new TextDecoder().decode(mark) === 'ustar'
}

function makeFolders(program: SevenZipModule, root: string, path: string) {
  let parent = root
  for (const name of path.split('/').filter(Boolean)) {
    const isKnown = list(program, parent).includes(name)
    parent += `/${name}`
    if (!isKnown) program.FS.mkdir(parent)
  }
}

/**
 * Stops an action that writes too much, and then returns null. The sizes in the listing can be
 * missing or wrong, so this counts what is really written.
 */
function withLimit<T>({ FS }: SevenZipModule, limit: number, action: () => T): T | null {
  const { write } = FS
  let written = 0
  FS.write = (stream, buffer, offset, length, ...rest) => {
    written += length
    if (written > limit) throw new TooLargeError()
    return write(stream, buffer, offset, length, ...rest)
  }
  try {
    return action()
  } catch (error) {
    if (error instanceof TooLargeError) return null
    throw error
  } finally {
    FS.write = write
  }
}

const list = ({ FS }: SevenZipModule, path: string) =>
  (FS.readdir(path) as string[]).filter((name) => name !== '.' && name !== '..')

function collect(program: SevenZipModule, root: string) {
  const { FS } = program
  const files: UnpackedFile[] = []
  const folders: string[][] = []
  const visit = (path: string[]) => {
    for (const name of list(program, [root, ...path].join('/'))) {
      const inner = [...path, name]
      const full = [root, ...inner].join('/')
      const { mode, mtime } = FS.lstat(full)
      if (FS.isDir(mode)) {
        folders.push(inner)
        visit(inner)
      } else if (FS.isFile(mode)) {
        const data = FS.readFile(full) as Uint8Array<ArrayBuffer>
        files.push({ path: inner, file: new File([data], name, { lastModified: +mtime }) })
        FS.unlink(full)
      }
    }
  }
  visit([])
  return { files, folders }
}
