import type { PDFDocument } from 'pdf-lib'
import {
  appendImage, appendPages, frameOf, loadLibrary, openComplete, openPdf, PdfError, toFile, unitOf, type Library,
  type PageChoice, type TextStamp,
} from './pdf'
import { drawAnswers } from './pdfAnswers'

/** What to add to a document: a PDF or picture, or an empty page as large as one of its pages. */
export type Addition = File | { sameAs: PageChoice }

/** The copied pages would otherwise point to the texts for screen readers of the other document. */
function forgetStructure(lib: Library, { context }: PDFDocument, isOld: (number: number) => boolean) {
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (isOld(ref.objectNumber)) continue
    const dict = object instanceof lib.PDFStream ? object.dict : object
    if (!(dict instanceof lib.PDFDict)) continue
    for (const key of ['StructParents', 'StructParent']) dict.delete(lib.PDFName.of(key))
  }
}

/**
 * Puts pages after the last page. The pages that were there keep their place, so everything that
 * knows them by number still works.
 */
export async function addToEnd(base: Blob, name: string, addition: Addition): Promise<File> {
  const lib = await loadLibrary()
  const doc = await openPdf(lib, base)
  if (!(addition instanceof File)) {
    const page = doc.getPages()[addition.sameAs.index]!
    const { width, height } = frameOf(page, addition.sameAs.turn)
    const unit = unitOf(lib, page)
    doc.addPage([width * unit, height * unit])
    return toFile(doc, name)
  }
  try {
    const start = new Uint8Array(await addition.slice(0, 1024).arrayBuffer())
    // The contents decide, because names are sometimes wrong.
    if (!new TextDecoder('latin1').decode(start).includes('%PDF-')) await appendImage(lib, doc, addition, 'a4')
    else {
      const source = await openComplete(lib, addition, addition.name, {})
      await drawAnswers(lib, source)
      // Writes what was drawn, so it is copied too.
      await source.flush()
      const old = doc.context.largestObjectNumber
      appendPages(lib, doc, source)
      forgetStructure(lib, doc, (number) => number <= old)
    }
  } catch (error) {
    throw error instanceof PdfError ? new PdfError(error.problem, addition.name) : error
  }
  return toFile(doc, name)
}

// --- Page numbers --------------------------------------------------------

export type NumberPlace = 'bottom' | 'bottomRight' | 'topRight'

export interface Numbering {
  /** Null for only the text. */
  place: NumberPlace | null
  first: number
  /** Also tells how many pages there are, such as "1 / 12". */
  withTotal: boolean
  /** On every page at the bottom left. */
  text: string
}

const SIZE = 10
/** From the edge of the page, in points. */
const MARGIN = 28

/** How wide a text is in points, at this size. */
export type Measure = (text: string, size: number) => number

export interface SizedPage extends PageChoice {
  /** As it is shown, in points. */
  width: number
  height: number
}

/** Page numbers and the text, as texts on the pages. They stand upright, and follow this order. */
export function numberStamps(pages: SizedPage[], numbering: Numbering, measure: Measure): TextStamp[] {
  const last = numbering.first + pages.length - 1
  return pages.flatMap(({ index, turn, width, height }, position) => {
    const at = (text: string, left: number, top: number): TextStamp => ({
      kind: 'text', id: -1 - index * 2 - (left === MARGIN ? 1 : 0), page: index, turn, text, size: SIZE, x: left / width, y: top / height,
    })
    const low = height - MARGIN - SIZE
    const number = numbering.first + position
    const label = numbering.withTotal ? `${number} / ${last}` : String(number)
    const free = width - measure(label, SIZE)
    const left = numbering.place === 'bottom' ? free / 2 : free - MARGIN
    const text = numbering.text.trim()
    return [
      ...(numbering.place ? [at(label, left, numbering.place === 'topRight' ? MARGIN : low)] : []),
      ...(text ? [at(text, MARGIN, low)] : []),
    ]
  })
}
