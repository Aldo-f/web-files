import type { SevenZipModule } from '7z-wasm'
import { blamesPassword, itemErrors } from './sevenZipLog'

export interface UnpackRequest {
  file: File
  name: string
  password: string
  limit: number
}

export type UnpackResult =
  | { status: 'done'; files: { path: string[]; file: File }[]; folders: string[][] }
  | { status: 'password' | 'large' | 'damaged'; hidesNames?: boolean }

const OUTPUT = '/out'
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
      // It returns an exit code, although its types say otherwise.
      const code = program.callMain(all) as unknown as number
      return { code, text: log.join('\n') }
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
    const details = listing.text.split('\n----------\n')[1] ?? ''
    const size = [...details.matchAll(/^Size = (\d+)/gm)].reduce((sum, m) => sum + Number(m[1]), 0)
    // A .gz has no real size: its last 4 bytes can also be from a damaged or longer file.
    const hasSize = !/^Type = gzip$/m.test(listing.text)
    if (hasSize && size > limit) return { status: 'large' }

    // Stays empty when there is nothing in the archive.
    FS.mkdir(output)
    const paths = [...details.matchAll(/^Path = (.+)$/gm)].map((match) => match[1]!)
    for (const path of sharedNames(paths)) makeFolders(program, output, path)
    // `-aou` numbers files with the same name. Otherwise the last one replaces the others.
    const result = withLimit(program, limit, () => run('x', input, `-o${output}`, '-aou'))
    if (!result) return { status: 'large' }
    if (blamesPassword(result.text, input)) return { status: 'password' }
    if (result.code > 1 && !isComplete(result.text)) return { status: 'damaged' }
    FS.unlink(input)

    const names = list(program, output)
    if (layer === 0 && names.length === 1 && isTar(program, `${output}/${names[0]}`)) {
      input = `${output}/${names[0]}`
      continue
    }
    return { status: 'done', ...collect(program, output) }
  }
}

/** Extra bytes after a .gz don't change what was in it. */
const isComplete = (log: string) =>
  itemErrors(log)?.every(({ reason }) => reason === 'There are some data after the end of the payload data')

/**
 * The paths that are both a file and a folder. When the file comes first, 7-Zip can't make the
 * folder and gives up. When the folder is there already, it numbers the file.
 */
function sharedNames(paths: string[]): string[] {
  const parents = new Set(paths.map((path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))))
  return paths.filter((path) => parents.has(path) && !path.split('/').includes('..'))
}

/** Also by its contents, because a copy can be called "a.tar (2)". Very old ones have no mark. */
function isTar({ FS }: SevenZipModule, path: string): boolean {
  if (!FS.isFile(FS.lstat(path).mode)) return false
  if (/\.tar$/i.test(path)) return true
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
  const files: { path: string[]; file: File }[] = []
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
