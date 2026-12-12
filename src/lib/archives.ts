import { fileEntry, MemoryFolder, type Entry } from './folders'
import { extensionOf, safeName } from './names'
import type { UnpackRequest, UnpackResult } from './sevenZip.worker'
import { ZipArchive } from './zip'

/** Besides zip. These are unpacked into memory as a whole. */
const OTHERS = new Set('7z rar tar gz tgz bz2 tbz2 xz txz'.split(' '))
const MEMORY_LIMIT = 500 * 1024 * 1024

export const isArchive = (entry: Entry) =>
  entry.kind === 'file' &&
  (extensionOf(entry.name) === 'zip' || OTHERS.has(extensionOf(entry.name)))

export type ArchiveProblem = 'password' | 'large' | 'damaged'

export class ArchiveError extends Error {
  constructor(readonly problem: ArchiveProblem) {
    super(problem)
  }
}

export async function openArchive(file: File, name: string, password = ''): Promise<ZipArchive> {
  if (extensionOf(name) === 'zip') {
    return ZipArchive.open(file, name).catch((error: unknown) => {
      throw error instanceof DOMException ? error : new ArchiveError('damaged')
    })
  }
  if (file.size > MEMORY_LIMIT) throw new ArchiveError('large')
  const result = await unpack({ file, name, password, limit: MEMORY_LIMIT })
  if (result.status !== 'done') throw new ArchiveError(result.status)

  const root = new MemoryFolder(name)
  for (const path of result.folders) root.descend(path.map(safeName))
  for (const { path, file: item } of result.files) {
    root.add(path.slice(0, -1).map(safeName), fileEntry(item, safeName(item.name)))
  }
  return ZipArchive.fromFolder(root)
}

async function unpack(request: UnpackRequest): Promise<UnpackResult> {
  // Loaded only when needed, because it is large.
  const { default: Worker } = await import('./sevenZip.worker?worker&inline')
  const worker = new Worker()
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<UnpackResult>) => resolve(data)
      worker.onerror = () => reject(new ArchiveError('damaged'))
      worker.postMessage(request)
    })
  } finally {
    worker.terminate()
  }
}
