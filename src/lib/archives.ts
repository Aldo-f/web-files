import { fileEntry, MemoryFolder, type Entry } from './folders'
import { extensionOf, safeName } from './names'
import { attachmentFolder, isMail, readMail } from './mail'
import { OfficeTooLargeError } from './office'
import type { UnpackRequest, UnpackResult } from './sevenZip'
import { ZipArchive } from './zip'

/** Besides zip. These are unpacked into memory as a whole. */
const OTHERS = new Set('7z rar tar gz tgz bz2 tbz2 xz txz'.split(' '))
export const MEMORY_LIMIT = 500 * 1024 * 1024

export const isArchive = (entry: Entry) =>
  entry.kind === 'file' &&
  (extensionOf(entry.name) === 'zip' || OTHERS.has(extensionOf(entry.name)))

export type ArchiveProblem = 'password' | 'large' | 'damaged' | 'unsupported' | 'unavailable'

export class ArchiveError extends Error {
  constructor(
    readonly problem: ArchiveProblem,
    /** True when the archive needs the password before it can show the names of its files. */
    readonly hidesNames = false,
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
  if (extensionOf(name) !== 'zip') return openWith7Zip(file, name, options)
  try {
    const zip = await ZipArchive.open(file, name)
    if (!zip.hasUnknownMethod) return zip
  } catch (error) {
    throw error instanceof DOMException ? error : new ArchiveError('damaged')
  }
  // 7-Zip knows more methods, such as LZMA, but needs memory for the whole contents.
  try {
    return await openWith7Zip(file, name, options)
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
  const isZip = extensionOf(name) === 'zip' && !links && !failed.length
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
