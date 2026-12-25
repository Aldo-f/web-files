import { hasFrames } from './animated'
import { pictureTypeOf, removePictureDetails } from './pictureDetails'
import { isJpgName } from './preview'

export type PictureType = 'image/jpeg' | 'image/png' | 'image/webp'

export const ENDINGS: Record<PictureType, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }

export interface ConvertChoices {
  type: PictureType
  /** The longest side in pixels, or null to keep the size. A picture never gets larger. */
  maxSide: number | null
  /** From 0 to 1. A PNG always keeps its quality. */
  quality: number
  /** How large the file may be, or null when only the quality counts. */
  maxBytes: number | null
}

export interface ConvertRequest extends ConvertChoices {
  file: Blob
}

export type ConvertProblem = 'damaged' | 'large' | 'animated' | 'impossible'
export type ConvertAnswer = { status: 'done'; blob: Blob; width: number; height: number } | { status: ConvertProblem }
export type Converted = Extract<ConvertAnswer, { status: 'done' }>

export class ConvertError extends Error {
  constructor(readonly problem: ConvertProblem) {
    super(problem)
  }
}

/** By the name, to know whether to offer it. The browser has to be able to show it. */
export const canConvert = (name: string) => isJpgName(name) || /\.(png|webp|bmp|gif|avif)$/i.test(name)

/** Safari can show WebP, but gives a PNG when it has to write one. */
export const canWrite = (mime: string) =>
  mime !== 'image/webp' || document.createElement('canvas').toDataURL(mime).startsWith(`data:${mime}`)

/** What a browser can draw on. */
const MAX_SIDE = 16_384
/** From good to just acceptable. After that, a smaller picture looks better than a lower quality. */
const QUALITIES = [0.92, 0.85, 0.75, 0.65]
const MAX_TRIES = 12

/** Finds the best picture that isn't larger than a number of bytes. */
export async function fitInside(
  maxBytes: number,
  type: PictureType,
  encode: (scale: number, quality: number) => Promise<Blob>,
): Promise<Blob | null> {
  const qualities = type === 'image/png' ? [1] : QUALITIES
  let blob: Blob | null = null
  for (const quality of qualities) {
    blob = await encode(1, quality)
    if (blob.size <= maxBytes) return blob
  }
  let scale = 1
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    // The size follows the number of pixels, more or less.
    scale *= Math.min(0.9, Math.max(0.2, Math.sqrt(maxBytes / blob!.size) * 0.95))
    blob = await encode(scale, qualities.at(-1)!)
    if (blob.size <= maxBytes) return blob
  }
  return null
}

/** Reads a picture and writes it in another format or size. Runs in a worker. */
export async function convert({ file, type, maxSide, quality, maxBytes }: ConvertRequest): Promise<ConvertAnswer> {
  if (await hasFrames(file)) return { status: 'animated' }
  let bitmap: ImageBitmap
  try {
    // This also turns a photo that lies on its side.
    bitmap = await createImageBitmap(file)
  } catch {
    return { status: 'damaged' }
  }
  const { width, height } = bitmap
  const longest = Math.max(width, height)
  const smaller = maxSide === null ? 1 : Math.min(1, maxSide / longest)
  try {
    if (maxBytes !== null && smaller === 1) {
      // It is small enough already, so it doesn't have to lose quality.
      const bytes = new Uint8Array(await file.arrayBuffer())
      const clean = pictureTypeOf(bytes) === type ? removePictureDetails(bytes) : null
      if (clean && clean.length <= maxBytes) return { status: 'done', blob: new Blob([clean], { type }), width, height }
    }
    if (longest * smaller > MAX_SIDE) return { status: 'large' }
    let size = { width, height }
    const encode = async (scale: number, wanted: number) => {
      const side = (length: number) => Math.max(1, Math.round(length * smaller * scale))
      size = { width: side(width), height: side(height) }
      const canvas = new OffscreenCanvas(size.width, size.height)
      const context = canvas.getContext('2d')!
      if (type === 'image/jpeg') {
        // A JPG has no transparent parts, and they would become black.
        context.fillStyle = '#fff'
        context.fillRect(0, 0, size.width, size.height)
      }
      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, 0, 0, size.width, size.height)
      const blob = await canvas.convertToBlob({ type, quality: wanted })
      if (blob.type !== type) throw new Error('This browser can not write this format')
      return blob
    }
    const blob = maxBytes === null ? await encode(1, quality) : await fitInside(maxBytes, type, encode)
    return blob ? { status: 'done', blob, ...size } : { status: 'impossible' }
  } catch {
    return { status: 'large' }
  } finally {
    bitmap.close()
  }
}

/** Converts a picture without holding up the page. */
export async function convertPicture(request: ConvertRequest, signal?: AbortSignal): Promise<Converted> {
  const { default: ConvertWorker } = await import('./convert.worker?worker&inline')
  signal?.throwIfAborted()
  const worker = new ConvertWorker()
  try {
    const answer = await new Promise<ConvertAnswer>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      worker.onmessage = ({ data }: MessageEvent<ConvertAnswer>) => resolve(data)
      worker.onerror = () => resolve({ status: 'large' })
      worker.postMessage(request)
    })
    if (answer.status !== 'done') throw new ConvertError(answer.status)
    return answer
  } finally {
    // Also gives back the memory of a large photo.
    worker.terminate()
  }
}

