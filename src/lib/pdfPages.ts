import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { PdfError } from './pdf'
import { PdfParts } from './pdfParts'

export interface PdfPages {
  count: number
  /** The size of a page as it is shown, in points. `turn` is in quarter turns clockwise. */
  size(index: number, turn: number): Promise<{ width: number; height: number }>
  /** Draws a page with this width in pixels. Tells whether all pictures on it could be read. */
  draw(index: number, turn: number, canvas: HTMLCanvasElement, width: number): Promise<boolean>
  close(): void
}

/** Loaded only when needed, because PDF.js is large. */
export async function openDocument(file: Blob): Promise<{ doc: PDFDocumentProxy; close(): void }> {
  const [{ getDocument, PDFWorker }, { default: Worker }] = await Promise.all([
    import('pdfjs-dist'),
    // Inline, because then the worker follows the rule that this page can't send requests.
    import('pdfjs-dist/build/pdf.worker.min.mjs?worker&inline'),
  ])
  const data = await file.arrayBuffer()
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
    return { doc: await task.promise, close }
  } catch (error) {
    close()
    const isLocked = error instanceof Error && error.name === 'PasswordException'
    throw new PdfError(isLocked ? 'password' : 'damaged')
  }
}

/** Opens a PDF to draw its pages. */
export async function openPages(file: Blob): Promise<PdfPages> {
  const { doc, close } = await openDocument(file)
  return { ...pagesOf(doc), close }
}

/** PDF.js gives no error for a picture that it can't read, but keeps nothing for it. */
export const hasAllPictures = ({ objs, commonObjs }: PDFPageProxy) =>
  ![...(objs as Iterable<[string, unknown]>), ...(commonObjs as Iterable<[string, unknown]>)].some(([, object]) => object === null)

function pagesOf(doc: PDFDocumentProxy): Omit<PdfPages, 'close'> {
  const open = async (index: number, turn: number) => {
    const page = await doc.getPage(index + 1)
    const rotation = page.rotate + turn * 90
    return { page, rotation, viewport: page.getViewport({ scale: 1, rotation }) }
  }
  return {
    count: doc.numPages,
    size: async (index, turn) => {
      const { width, height } = (await open(index, turn)).viewport
      return { width, height }
    },
    draw: async (index, turn, canvas, width) => {
      const { page, rotation, viewport } = await open(index, turn)
      const scaled = page.getViewport({ scale: width / viewport.width, rotation })
      canvas.width = Math.max(1, Math.round(scaled.width))
      canvas.height = Math.max(1, Math.round(scaled.height))
      await page.render({ canvas, viewport: scaled }).promise
      return hasAllPictures(page)
    },
  }
}
