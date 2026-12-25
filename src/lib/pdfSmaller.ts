import type { PDFContext, PDFDict, PDFDocument, PDFObject, PDFRawStream, PDFRef } from 'pdf-lib'
import { isJpg, jpgColours, withoutDetails } from './imageHead'
import { dropUnused, isSigned, loadLibrary, openComplete, PdfError, shownBox, toFile, unitOf, type Library } from './pdf'
import { itemsOf, reachable } from './pdfCleanup'

export interface Strength {
  /** For a picture that fills the page. */
  dotsPerInch: number
  /** Of the JPG, from 0 to 1. */
  quality: number
}

export const STRENGTHS = {
  reading: { dotsPerInch: 150, quality: 0.6 },
  printing: { dotsPerInch: 200, quality: 0.75 },
} satisfies Record<string, Strength>

export interface SmallerPdf {
  file: File
  /** The new file has the same signature, but it is no longer valid. */
  signed: boolean
}

export interface SmallerOptions extends Strength {
  signal: AbortSignal
  onProgress?(done: number, total: number): void
}

/** A picture that shrinks less than this stays as it is, because it would only lose quality. */
const WORTHWHILE = 0.9
const POINTS_PER_INCH = 72

/** For every picture, the longest side in inches of the largest page that shows it. */
function picturesIn(lib: Library, doc: PDFDocument): Map<PDFRef, number> {
  const { context } = doc
  const key = (name: string) => lib.PDFName.of(name)
  const found = new Map<PDFRef, number>()
  // Pages often share one list of pictures.
  const known = new Map<PDFObject | undefined, Set<PDFRef>>()
  const drawnFrom = (object: PDFObject | undefined) => {
    const refs = known.get(object) ?? reachable(lib, context, [object])
    known.set(object, refs)
    return refs
  }
  for (const page of doc.getPages()) {
    const { width, height } = shownBox(page)
    const side = (Math.max(width, height) * unitOf(lib, page)) / POINTS_PER_INCH
    const looks = itemsOf(lib, page.node, 'Annots').map((item) => {
      const note = context.lookup(item)
      return note instanceof lib.PDFDict ? note.get(key('AP')) : undefined
    })
    for (const object of [page.node.Resources(), ...looks]) {
      for (const ref of drawnFrom(object)) found.set(ref, Math.max(side, found.get(ref) ?? 0))
    }
  }
  const masks = new Set<PDFObject | undefined>()
  for (const ref of found.keys()) {
    const object = context.lookup(ref)
    if (!(object instanceof lib.PDFRawStream) || object.dict.lookup(key('Subtype')) !== key('Image')) found.delete(ref)
    else for (const name of ['SMask', 'Mask']) masks.add(object.dict.get(key(name)))
  }
  // A JPG from the browser has three colours, and a mask needs one.
  for (const ref of found.keys()) if (masks.has(ref)) found.delete(ref)
  return found
}

/** How many colours each pixel has, or null when this can't be a JPG with the same colours. */
function coloursOf(lib: Library, dict: PDFDict): 1 | 3 | null {
  const space = dict.lookup(lib.PDFName.of('ColorSpace'))
  if (space === lib.PDFName.of('DeviceRGB')) return 3
  if (space === lib.PDFName.of('DeviceGray')) return 1
  if (!(space instanceof lib.PDFArray) || space.lookup(0) !== lib.PDFName.of('ICCBased')) return null
  const profile = space.lookup(1)
  const count = profile instanceof lib.PDFStream && profile.dict.lookup(lib.PDFName.of('N'))
  const colours = count instanceof lib.PDFNumber ? count.asNumber() : 0
  return colours === 1 || colours === 3 ? colours : null
}

/** Undoes what PNG and TIFF do to rows of bytes to pack them better. Changes `data` for TIFF. */
export function undoPredictor(data: Uint8Array, predictor: number, colours: number, columns: number): Uint8Array {
  const width = columns * colours
  if (predictor === 2) {
    for (let index = 0; index < data.length; index++) {
      if (index % width >= colours) data[index] = data[index]! + data[index - colours]!
    }
    return data
  }
  if (predictor < 10) return data
  const rows = Math.floor(data.length / (width + 1))
  const result = new Uint8Array(rows * width)
  for (let row = 0; row < rows; row++) {
    const from = row * (width + 1)
    const kind = data[from]
    const to = row * width
    for (let place = 0; place < width; place++) {
      const left = place >= colours ? result[to + place - colours]! : 0
      const up = row ? result[to + place - width]! : 0
      const corner = row && place >= colours ? result[to + place - width - colours]! : 0
      let guess = 0
      if (kind === 1) guess = left
      else if (kind === 2) guess = up
      else if (kind === 3) guess = (left + up) >> 1
      else if (kind === 4) {
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)]
        guess = a <= b && a <= c ? left : b <= c ? up : corner
      }
      result[to + place] = data[from + 1 + place]! + guess
    }
  }
  return result
}

function toImageData(bytes: Uint8Array, colours: number, width: number, height: number) {
  const { data } = new ImageData(width, height)
  for (let pixel = 0; pixel < width * height; pixel++) {
    const from = pixel * colours
    data[pixel * 4] = bytes[from]!
    data[pixel * 4 + 1] = bytes[colours === 3 ? from + 1 : from]!
    data[pixel * 4 + 2] = bytes[colours === 3 ? from + 2 : from]!
    data[pixel * 4 + 3] = 255
  }
  return new ImageData(data, width, height)
}

interface Picture {
  source: Blob | ImageData
  colours: 1 | 3
}

/** The picture in a form that the browser can draw, or null when it has to stay as it is. */
function readPicture(lib: Library, context: PDFContext, { dict, contents }: PDFRawStream): Picture | null {
  const key = (name: string) => lib.PDFName.of(name)
  const look = (name: string) => dict.lookup(key(name))
  const mask = look('SMask')
  // Such a mask needs a picture of the same size.
  if (mask instanceof lib.PDFStream && mask.dict.has(key('Matte'))) return null
  if (dict.has(key('Decode')) || look('Mask') instanceof lib.PDFArray || look('ImageMask') === lib.PDFBool.True) return null
  const colours = coloursOf(lib, dict)
  if (!colours) return null

  const filters = itemsOf(lib, dict, 'Filter').map((item) => context.lookup(item))
  const options = itemsOf(lib, dict, 'DecodeParms').map((item) => context.lookup(item))
  const optionOf = (index: number, name: string, fallback: number) => {
    const list = options[index]
    const value = list instanceof lib.PDFDict ? list.lookup(key(name)) : undefined
    return value instanceof lib.PDFNumber ? value.asNumber() : fallback
  }
  const last = filters.length - 1
  const isPhoto = filters[last] === key('DCTDecode')
  if (filters.some((_, index) => optionOf(index, 'Predictor', 1) > 1 && (isPhoto || index < last))) return null
  // The browser can't be told that the colours are stored in another way.
  if (isPhoto && optionOf(last, 'ColorTransform', 1) !== 1) return null

  const packed = isPhoto ? filters.slice(0, -1) : filters
  const outer = dict.clone(context)
  outer.set(key('Filter'), context.obj(packed as PDFObject[]))
  outer.set(key('DecodeParms'), context.obj(packed.map((_, index) => options[index] ?? null)))
  const bytes = packed.length ? lib.decodePDFRawStream(lib.PDFRawStream.of(outer, contents)).decode() : contents
  if (isPhoto) {
    if (!isJpg(bytes) || jpgColours(bytes) !== colours) return null
    return { source: new Blob([withoutDetails(bytes, false) as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), colours }
  }
  const [width, height, bits] = ['Width', 'Height', 'BitsPerComponent'].map((name) => {
    const value = look(name)
    return value instanceof lib.PDFNumber ? value.asNumber() : 0
  }) as [number, number, number]
  if (bits !== 8 || !(width > 0 && height > 0)) return null
  const predictor = optionOf(last, 'Predictor', 1)
  if (predictor > 1 && (optionOf(last, 'Colors', 1) !== colours || optionOf(last, 'Columns', 1) !== width)) return null
  const pixels = undoPredictor(bytes, predictor, colours, width)
  return pixels.length < width * height * colours ? null : { source: toImageData(pixels, colours, width, height), colours }
}

/** Browsers that hide what kind of computer this is give other pixels back, which would ruin every page. */
function assertHonestCanvas() {
  const context = new OffscreenCanvas(16, 16).getContext('2d')!
  context.fillStyle = 'rgb(200 100 50)'
  context.fillRect(0, 0, 16, 16)
  const { data } = context.getImageData(0, 0, 16, 16)
  const wanted = [200, 100, 50, 255]
  if (data.some((value, index) => Math.abs(value - wanted[index % 4]!) > 8)) throw new PdfError('browser')
}

/** Returns null when the browser can't read the picture. */
async function draw(source: Blob | ImageData, longest: number, quality: number) {
  // The numbers stay the same, because the PDF tells which colours they are.
  const bitmap = await createImageBitmap(source, { colorSpaceConversion: 'none' }).catch(() => null)
  if (!bitmap) return null
  const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height))
  const size = (side: number) => Math.max(1, Math.round(side * scale))
  const [width, height] = [size(bitmap.width), size(bitmap.height)]
  let from: ImageBitmap | OffscreenCanvas = bitmap
  try {
    for (;;) {
      // In steps, because a browser that skips pixels makes thin letters fall apart.
      const next: OffscreenCanvas = new OffscreenCanvas(Math.max(width, Math.ceil(from.width / 2)), Math.max(height, Math.ceil(from.height / 2)))
      const context = next.getContext('2d', { alpha: false })!
      context.imageSmoothingQuality = 'high'
      context.drawImage(from, 0, 0, next.width, next.height)
      from = next
      if (next.width === width && next.height === height) break
    }
    const blob = await from.convertToBlob({ type: 'image/jpeg', quality })
    if (blob.type !== 'image/jpeg') throw new PdfError('browser')
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height }
  } finally {
    bitmap.close()
  }
}

/** Makes the pictures in a PDF smaller. Text, drawings, links and everything else stay as they are. */
export async function makeSmaller(file: File, { dotsPerInch, quality, signal, onProgress }: SmallerOptions): Promise<SmallerPdf> {
  const lib = await loadLibrary()
  const doc = await openComplete(lib, file, file.name, {})
  assertHonestCanvas()
  const { context } = doc
  const key = (name: string) => lib.PDFName.of(name)
  const pictures = [...picturesIn(lib, doc)]
  for (const [index, [ref, side]] of pictures.entries()) {
    signal.throwIfAborted()
    onProgress?.(index, pictures.length)
    const stream = context.lookup(ref) as PDFRawStream
    let picture: Picture | null = null
    try {
      picture = readPicture(lib, context, stream)
    } catch {
      // Something in it can't be unpacked here, so it stays as it was.
    }
    const drawn = picture && (await draw(picture.source, side * dotsPerInch, quality))
    if (!drawn || drawn.bytes.length > stream.contents.length * WORTHWHILE) continue
    const dict = stream.dict.clone(context)
    // Another version of the picture, and what only counted for the old bytes.
    for (const name of ['DecodeParms', 'Alternates', 'DL']) dict.delete(key(name))
    dict.set(key('Width'), lib.PDFNumber.of(drawn.width))
    dict.set(key('Height'), lib.PDFNumber.of(drawn.height))
    dict.set(key('BitsPerComponent'), lib.PDFNumber.of(8))
    dict.set(key('Filter'), key('DCTDecode'))
    if (picture!.colours === 1) dict.set(key('ColorSpace'), key('DeviceRGB'))
    context.assign(ref, lib.PDFRawStream.of(dict, drawn.bytes))
  }
  signal.throwIfAborted()
  dropUnused(lib, context, false)
  return { file: await toFile(doc, file.name), signed: isSigned(lib, doc) }
}

/** Whether the new file is small enough to be of use. */
export const isWorthwhile = (before: number, after: number) => after <= before * WORTHWHILE
