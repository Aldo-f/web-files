import type { Density } from './imageHead'
import { extensionOf } from './names'
import { workerQueue } from './workerQueue'

/** The whole file has to fit in memory, next to the page. */
export const TIFF_LIMIT = 300 * 1024 * 1024

export interface TiffRequest {
  file: Blob
  /** From 0. */
  page: number
  /** Makes the picture smaller, for a thumbnail. */
  maxSide?: number
  /** Also for a page in black and white, which is a PNG otherwise. */
  isJpg?: boolean
}

export interface TiffPage {
  blob: Blob
  /** How many pages the file has. */
  count: number
  /** Null when the file doesn't tell how large the page is on paper. */
  density: Density | null
}

export type TiffProblem = 'damaged' | 'large' | 'slow' | 'unsupported'
export type TiffAnswer = ({ status: 'done' } & TiffPage) | { status: TiffProblem }

export class TiffError extends Error {
  constructor(readonly problem: TiffProblem) {
    super(problem)
  }
}

export const isTiff = (name: string) => ['tif', 'tiff'].includes(extensionOf(name))

const ask = workerQueue<TiffRequest, TiffAnswer>(() => import('./tiff.worker?worker&inline'))

/** Turns one page of a scan into a picture that every browser shows. An opened page goes before the thumbnails. */
export async function readTiff(request: TiffRequest): Promise<TiffPage> {
  if (request.file.size > TIFF_LIMIT) throw new TiffError('large')
  const answer = await ask(request, !request.maxSide)
  if (answer.status !== 'done') throw new TiffError(answer.status)
  return answer
}
