import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { PdfError } from './pdf'
import { PdfParts } from './pdfParts'

/** Where a piece of text is on the page as it is shown, along the middle of the letters, in fractions. */
export interface PageText {
  text: string
  start: { x: number; y: number }
  end: { x: number; y: number }
}

export interface PdfPages {
  count: number
  /** The size of a page as it is shown, in points. `turn` is in quarter turns clockwise. */
  size(index: number, turn: number): Promise<{ width: number; height: number }>
  /**
   * Draws a page with this width in pixels, after the pages that were asked for earlier. Fails when
   * the signal stops it. Tells whether all pictures on the page could be read.
   */
  draw(index: number, turn: number, canvas: HTMLCanvasElement, width: number, signal: AbortSignal): Promise<boolean>
  /** All text on a page without added turns, also what is outside the part that is shown. */
  texts(index: number): Promise<PageText[]>
  close(): void
}

/** The builds for older browsers. The normal ones only work in browsers of the last months. */
const loadPdfJs = () =>
  Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    // Inline, because then the worker follows the rule that this page can't send requests.
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker&inline'),
  ])

/** Loaded only when needed, because PDF.js is large. */
export async function openDocument(file: Blob): Promise<{ doc: PDFDocumentProxy; close(): void }> {
  const data = await file.arrayBuffer()
  const [{ getDocument, PDFWorker }, { default: Worker }] = await loadPdfJs()
  const port = new Worker()
  const worker = PDFWorker.create({ port })
  const task = getDocument({ data, worker, BinaryDataFactory: PdfParts, useWorkerFetch: false })
  const close = () => {
    task
      .destroy()
      .catch(() => {})
      .finally(() => {
        worker.destroy()
        port.terminate()
      })
  }
  try {
    // Otherwise it would wait forever for a worker that can't even start.
    const failed = new Promise<never>((_, reject) => port.addEventListener('error', reject, { once: true }))
    return { doc: await Promise.race([task.promise, failed]), close }
  } catch (error) {
    close()
    throw problemOf(error)
  }
}

/** Everything that PDF.js doesn't call a problem of the file itself can also be caused by the browser. */
function problemOf(error: unknown) {
  const { name } = error instanceof Error ? error : { name: '' }
  if (name === 'PasswordException') return new PdfError('password')
  if (name === 'InvalidPDFException') return new PdfError('damaged')
  console.warn(error)
  return new PdfError('browser')
}

/** Opens a PDF to draw its pages. */
export async function openPages(file: Blob): Promise<PdfPages> {
  const { doc, close } = await openDocument(file)
  return { ...pagesOf(doc), close }
}

/** PDF.js gives no error for a picture that it can't read, but keeps nothing for it. */
export const hasAllPictures = ({ objs, commonObjs }: PDFPageProxy) =>
  ![...(objs as Iterable<[string, unknown]>), ...(commonObjs as Iterable<[string, unknown]>)].some(([, object]) => object === null)

/** Runs one job at a time, because the pictures of one scanned page can already take 100 MB. */
function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(job: () => Promise<T>, signal: AbortSignal): Promise<T> => {
    const result = last.then(() => {
      signal.throwIfAborted()
      return job()
    })
    last = result.catch(() => {})
    return result
  }
}

/** The height of a letter such as x is about this part of the font size. */
const MIDDLE = 0.3

async function textsOn(page: PDFPageProxy): Promise<PageText[]> {
  const { width, height, transform: view } = page.getViewport({ scale: 1 })
  const { items } = await page.getTextContent()
  return items.flatMap((item) => {
    if (!('str' in item) || !item.str) return []
    const [a, b, c, d, e, f] = item.transform as [number, number, number, number, number, number]
    const long = Math.hypot(a, b) || 1
    const at = (right: number, up: number) => {
      const [x, y] = [e + (a / long) * right + c * up, f + (b / long) * right + d * up]
      return { x: (view[0]! * x + view[2]! * y + view[4]!) / width, y: (view[1]! * x + view[3]! * y + view[5]!) / height }
    }
    return [{ text: item.str, start: at(0, MIDDLE), end: at(item.width, MIDDLE) }]
  })
}

function pagesOf(doc: PDFDocumentProxy): Omit<PdfPages, 'close'> {
  const open = async (index: number, turn: number) => {
    const page = await doc.getPage(index + 1)
    const rotation = page.rotate + turn * 90
    return { page, rotation, viewport: page.getViewport({ scale: 1, rotation }) }
  }
  const inTurn = oneAtATime()
  return {
    count: doc.numPages,
    size: async (index, turn) => {
      const { width, height } = (await open(index, turn)).viewport
      return { width, height }
    },
    texts: async (index) => textsOn(await doc.getPage(index + 1)),
    draw: (index, turn, canvas, width, signal) =>
      inTurn(async () => {
        const { page, rotation, viewport } = await open(index, turn)
        signal.throwIfAborted()
        const scaled = page.getViewport({ scale: width / viewport.width, rotation })
        canvas.width = Math.max(1, Math.round(scaled.width))
        canvas.height = Math.max(1, Math.round(scaled.height))
        const task = page.render({ canvas, viewport: scaled })
        const stop = () => task.cancel()
        signal.addEventListener('abort', stop)
        try {
          await task.promise
          return hasAllPictures(page)
        } catch (error) {
          // PDF.js has an error of its own for this, which looks like a problem.
          signal.throwIfAborted()
          throw error
        } finally {
          signal.removeEventListener('abort', stop)
          // Otherwise PDF.js keeps the pictures of every page.
          page.cleanup()
        }
      }, signal),
  }
}
