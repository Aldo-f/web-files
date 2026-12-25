import { extractPages, isBox, PdfError, type PageChoice, type Placed, type Stamp } from './pdf'
import { shownArea } from './pdfBlackOut'
import { openPages, type PdfPages } from './pdfPages'

/** A part of a page as it is shown, in fractions. */
export interface Area {
  x: number
  y: number
  width: number
  height: number
}

export type PictureType = 'image/jpeg' | 'image/png'

export interface PictureOptions {
  /** Black boxes on the page. */
  areas?: Area[]
  dotsPerInch: number
  type: PictureType
  signal?: AbortSignal
}

/** Some browsers can't make a larger picture. */
const MAX_PIXELS = 16_000_000
const QUALITY = 0.9

/** Draws a page. The size is in points. */
export async function takePicture(
  pages: PdfPages,
  index: number,
  { areas = [], dotsPerInch, type, signal = new AbortController().signal }: PictureOptions,
) {
  const { width, height } = await pages.size(index, 0)
  const scale = Math.min(dotsPerInch / 72, Math.sqrt(MAX_PIXELS / (width * height)))
  const canvas = document.createElement('canvas')
  try {
    const isComplete = await pages.draw(index, 0, canvas, Math.max(1, Math.floor(width * scale)), signal)
    const context = canvas.getContext('2d')!
    context.resetTransform()
    context.fillStyle = '#000'
    for (const area of areas) {
      // Whole pixels, so nothing shines through at the edges.
      const [left, top] = [Math.floor(area.x * canvas.width) - 1, Math.floor(area.y * canvas.height) - 1]
      const [right, bottom] = [Math.ceil((area.x + area.width) * canvas.width) + 1, Math.ceil((area.y + area.height) * canvas.height) + 1]
      context.fillRect(left, top, right - left, bottom - top)
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY))
    if (blob?.type !== type) throw new PdfError('browser')
    return { blob, width, height, isComplete }
  } finally {
    // Frees the memory right away.
    canvas.width = 0
  }
}

/** With as many digits as the last number, so every program sorts them in the right order. */
export const numbered = (number: number, count: number) =>
  String(number).padStart(Math.max(2, String(count).length), '0')

export interface SavedPicture {
  file: File
  isComplete: boolean
}

/** A page of the editor. `number` is its place there, starting at 1. */
export interface NumberedPage extends PageChoice {
  number: number
}

export interface PicturesOptions extends Omit<PictureOptions, 'areas'> {
  /** How many pages the document has. */
  count: number
}

/** Makes a picture of each of these pages, with everything that was added to them. */
export async function* picturesOf(
  file: Blob,
  /** The name without the number and the ending. */
  name: string,
  choices: NumberedPage[],
  placed: Placed[],
  { dotsPerInch, type, signal, count }: PicturesOptions,
): AsyncGenerator<SavedPicture> {
  const stamps = placed.filter((item): item is Stamp => !isBox(item))
  const pages = await openPages(await extractPages(file, name, choices, stamps))
  const ending = type === 'image/png' ? 'png' : 'jpg'
  try {
    for (const [position, { index, turn, number }] of choices.entries()) {
      signal?.throwIfAborted()
      const areas = placed.filter(isBox).filter(({ page }) => page === index).map((box) => shownArea(box, turn))
      const { blob, isComplete } = await takePicture(pages, position, { areas, dotsPerInch, type, signal })
      const suffix = count > 1 ? ` ${numbered(number, count)}` : ''
      yield { file: new File([blob], `${name}${suffix}.${ending}`, { type }), isComplete }
    }
  } finally {
    pages.close()
  }
}
