import { ref } from 'vue'
import { extensionOf } from './names'
import { workerQueue } from './workerQueue'

/** Photos of phones are up to about 10 MB. */
export const HEIC_LIMIT = 100 * 1024 * 1024

export interface HeicRequest {
  file: Blob
  /** Makes the picture smaller, for a thumbnail. */
  maxSide?: number
  /** In the ordinary colors, for what doesn't know the colors of an iPhone. */
  isPlain?: boolean
}

export type HeicAnswer = { status: 'done'; blob: Blob } | { status: 'damaged' | 'large' | 'slow' }

export class HeicError extends Error {
  constructor(readonly problem: 'damaged' | 'large' | 'slow') {
    super(problem)
  }
}

export const isHeic = (name: string) => ['heic', 'heif'].includes(extensionOf(name))

// --- Colors --------------------------------------------------------------

const encode = (text: string) => Array.from(text, (character) => character.charCodeAt(0))
/** The name in the profile of an iPhone, with two bytes per letter. */
const P3_NAME = encode([...'Display P3'].map((character) => `\0${character}`).join(''))
/** How a file says without a profile that it has these colors. */
const P3_NUMBER = [...encode('colrnclx'), 0, 12]
/** Longer than the part of a photo that describes it. */
const DESCRIPTION_LENGTH = 200_000

const includes = (bytes: Uint8Array, wanted: number[]) => {
  for (let at = bytes.indexOf(wanted[0]!); at >= 0; at = bytes.indexOf(wanted[0]!, at + 1)) {
    if (wanted.every((byte, index) => bytes[at + index] === byte)) return true
  }
  return false
}

/** Whether the photo has the colors of an iPhone, which look faded when they are taken for ordinary ones. */
export function isWideColor(bytes: Uint8Array): boolean {
  const description = bytes.subarray(0, DESCRIPTION_LENGTH)
  return includes(description, P3_NAME) || includes(description, P3_NUMBER)
}

// --- The worker ----------------------------------------------------------

const KEY = 'web-files-heic'

const wasUsed = () => {
  try {
    return localStorage.getItem(KEY) === 'true'
  } catch {
    return false
  }
}

/** The program for these photos is large, so thumbnails don't load it before someone opened one. */
export const showsHeicThumbnails = ref(wasUsed())

function remember() {
  showsHeicThumbnails.value = true
  try {
    localStorage.setItem(KEY, 'true')
  } catch {
    // Then the thumbnails come back after opening a photo once more.
  }
}

const ask = workerQueue<HeicRequest, HeicAnswer>(() => import('./heic.worker?worker&inline'))

/** Turns a photo into a JPG. An opened photo goes before the thumbnails. */
export async function heicToJpeg(request: HeicRequest): Promise<Blob> {
  if (request.file.size > HEIC_LIMIT) throw new HeicError('large')
  const answer = await ask(request, !request.maxSide)
  if (answer.status !== 'done') throw new HeicError(answer.status)
  if (!request.maxSide) remember()
  return answer.blob
}
