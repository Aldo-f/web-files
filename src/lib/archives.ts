import { ERR_SPLIT_ZIP_FILE } from '@zip.js/zip.js'
import { type ArchivePart, type ArchiveStart, partInName, readArchiveStart } from './archiveType'
import { fileEntry, MemoryFolder, type Entry } from './folders'
import { extensionOf, safeName } from './names'
import { attachmentFolder, isMail, readMail } from './mail'
import { OfficeTooLargeError } from './office'
import type { UnpackRequest, UnpackResult } from './sevenZip'
import { ZipArchive } from './zip'

const ZIPS = new Set(['zip', 'zipx', 'cbz', 'jar'])
/** These are zips as well, but have a use of their own. */
const ZIPS_INSIDE = new Set('epub docx docm dotx xlsx xlsm xltx pptx pptm potx odt ods odp'.split(' '))
/** Besides zip. These are unpacked into memory as a whole. */
const OTHERS = new Set((
  '7z cb7 rar cbr tar gz tgz tpz bz2 tbz tbz2 xz txz zst tzst lzma tlz z ' +
  'iso cab wim lzh lha arj cpio deb rpm').split(' '))
/** Contents that only 7-Zip can read, whatever the name says. */
const OTHER_TYPES = new Set<ArchiveStart['type']>(['rar', '7z', 'gz'])
export const MEMORY_LIMIT = 500 * 1024 * 1024

export const isArchive = (entry: Entry) =>
  entry.kind === 'file' &&
  (ZIPS.has(extensionOf(entry.name)) || OTHERS.has(extensionOf(entry.name)) || !!partInName(entry.name))

/** A file that opens in another way, and is an archive for whoever wants to look inside. */
export const hasArchiveInside = (entry: Entry) => entry.kind === 'file' && ZIPS_INSIDE.has(extensionOf(entry.name))

export type ArchiveProblem = 'password' | 'large' | 'damaged' | 'unsupported' | 'unavailable' | 'split' | 'webPage'

export class ArchiveError extends Error {
  constructor(
    readonly problem: ArchiveProblem,
    /** True when the archive needs the password before it can show the names of its files. */
    readonly hidesNames = false,
    /** For `split`. */
    readonly part: ArchivePart = { number: null },
  ) {
    super(problem)
  }
}

export interface OpenOptions {
  /** Only when the archive can't be opened without it. */
  password?: string
  /** From the error that asked for the password. */
  hidesNames?: boolean
  signal?: AbortSignal
}

export async function openArchive(file: File, name: string, options: OpenOptions = {}): Promise<ZipArchive> {
  if (isMail(name)) return openMail(file, name)
  const { type, part } = await readArchiveStart(file, name)
  if (part) throw new ArchiveError('split', false, part)
  if (type === 'html') throw new ArchiveError('webPage')
  // The name can be wrong, so that only counts when the contents don't tell.
  const isZip = type === 'zip' || (!OTHER_TYPES.has(type) && ZIPS.has(extensionOf(name)))
  if (!isZip) return openWith7Zip(file, name, options)
  try {
    const zip = await ZipArchive.open(file, name)
    if (!zip.hasUnknownMethod) return zip
  } catch (error) {
    if (error instanceof DOMException) throw error
    throw new ArchiveError((error as Error).message === ERR_SPLIT_ZIP_FILE ? 'split' : 'damaged')
  }
  // 7-Zip knows more methods, such as LZMA, but needs memory for the whole contents.
  try {
    return await openWith7Zip(file, name, options, true)
  } catch (error) {
    if (!(error instanceof ArchiveError) || error.problem === 'password') throw error
    const rest = await ZipArchive.open(file, name, { leaveOutUnknown: true })
    if ((await rest.root.names()).length) return rest
    // Ordinary zips do open without WebAssembly.
    throw error.problem === 'unavailable' ? new ArchiveError('unsupported') : error
  }
}

/** The attachments of an email, as the files in an archive. */
async function openMail(file: File, name: string): Promise<ZipArchive> {
  try {
    return ZipArchive.fromFolder(attachmentFolder(await readMail(file, name), name))
  } catch (error) {
    if (error instanceof OfficeTooLargeError) throw new ArchiveError('large')
    throw error instanceof DOMException ? error : new ArchiveError('damaged')
  }
}

async function openWith7Zip(
  file: File,
  name: string,
  { password = '', hidesNames, signal }: OpenOptions,
  isZipFile = false,
): Promise<ZipArchive> {
  if (typeof WebAssembly === 'undefined') throw new ArchiveError('unavailable')
  if (file.size > MEMORY_LIMIT) throw new ArchiveError('large')
  const result = await unpack({ file, name, password, limit: MEMORY_LIMIT }, signal)
  if (result.status !== 'done') throw new ArchiveError(result.status, result.hidesNames)

  const root = new MemoryFolder(name)
  for (const path of result.folders) root.descend(path.map(safeName))
  for (const { path, file: item } of result.files) {
    root.add(path.slice(0, -1).map(safeName), fileEntry(item, safeName(item.name)))
  }
  const { links, failed } = result
  // Saving replaces a zip, so then everything has to be there.
  const isZip = isZipFile && !links && !failed.length
  return ZipArchive.fromFolder(root, { password, isZip, hidesNames, links, failed })
}

async function unpack(request: UnpackRequest, signal?: AbortSignal): Promise<UnpackResult> {
  // Loaded only when needed, because it is large.
  const { default: Worker } = await import('./sevenZip.worker?worker&inline')
  signal?.throwIfAborted()
  const worker = new Worker()
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<UnpackResult>) => resolve(data)
      worker.onerror = () => reject(new ArchiveError('damaged'))
      signal?.addEventListener('abort', () => reject(signal.reason))
      worker.postMessage(request)
    })
  } finally {
    worker.terminate()
  }
}
