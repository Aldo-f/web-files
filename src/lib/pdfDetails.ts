import type { PDFDict, PDFDocument, PDFObject } from 'pdf-lib'
import type { Library } from './pdf'
import { attachmentsIn } from './pdfAttachments'
import { itemsOf, reachable, replaceItems } from './pdfCleanup'
import { isNamedList, isScript, removePrivate } from './pdfPrivate'

export type DetailKind = 'author' | 'title' | 'path' | 'program' | 'scripts'

/** What a PDF tells besides its pages. */
export interface PdfDetails {
  kinds: DetailKind[]
  attachments: number
}

/** Such as C:\Users, file:// or /home/. */
const PATH = /\b[a-z]:\\[^\\]|file:\/\/|\/(?:users|home)\/[^/]/i

/** Every dictionary that is in use, also the ones inside others. */
function dictsIn(lib: Library, { context }: PDFDocument): PDFDict[] {
  const found: PDFDict[] = []
  const visit = (object: PDFObject | undefined) => {
    if (object instanceof lib.PDFStream) visit(object.dict)
    if (object instanceof lib.PDFArray) object.asArray().forEach(visit)
    if (!(object instanceof lib.PDFDict)) return
    found.push(object)
    object.values().forEach(visit)
  }
  const roots = Object.values(context.trailerInfo)
  roots.forEach(visit)
  for (const ref of reachable(lib, context, roots)) visit(context.lookup(ref))
  return found
}

function infoOf(lib: Library, { context }: PDFDocument) {
  const info = context.lookup(context.trailerInfo.Info)
  const texts = new Map<string, string>()
  if (!(info instanceof lib.PDFDict)) return texts
  for (const [key, value] of info.entries()) {
    const text = context.lookup(value)
    if (!(text instanceof lib.PDFString || text instanceof lib.PDFHexString)) continue
    if (text.decodeText().trim()) texts.set(key.decodeText(), text.decodeText())
  }
  return texts
}

function readXml(lib: Library, stream: PDFObject | undefined) {
  if (!(stream instanceof lib.PDFRawStream)) return ''
  try {
    return new TextDecoder().decode(lib.decodePDFRawStream(stream).decode())
  } catch {
    // Can't be read, but it is still removed.
    return ''
  }
}

/** Files that belong to the document, to a part of it, or that are pinned on a page. */
function filesIn(lib: Library, doc: PDFDocument, dicts: PDFDict[]): Set<PDFDict> {
  const pinned = dicts.filter((dict) => isPin(lib, dict)).flatMap((dict) => itemsOf(lib, dict, 'FS'))
  const parts = dicts.filter((dict) => !isNamedList(lib, dict)).flatMap((dict) => itemsOf(lib, dict, 'AF'))
  const files = [...attachmentsIn(lib, doc).map(({ file }) => file), ...parts, ...pinned]
  return new Set(files.map((file) => doc.context.lookup(file)).filter((file) => file instanceof lib.PDFDict))
}

const isPin = (lib: Library, dict: PDFDict) =>
  dict.lookup(lib.PDFName.of('Subtype')) === lib.PDFName.of('FileAttachment')

export function detailsOf(lib: Library, doc: PDFDocument): PdfDetails {
  const dicts = dictsIn(lib, doc)
  const info = infoOf(lib, doc)
  const own = dicts.filter((dict) => !isNamedList(lib, dict))
  const descriptions = own.flatMap((dict) => itemsOf(lib, dict, 'Metadata'))
  const xml = descriptions.map((description) => readXml(lib, doc.context.lookup(description)))
  const isIn = (name: string) =>
    xml.some((text) => {
      const [, contents] = text.split(new RegExp(`</?${name}\\b[^>]*>`))
      // Text that is not inside a tag.
      return !!contents && /(?:^|>)\s*[^<\s]/.test(contents)
    })
  const has: Record<DetailKind, boolean> = {
    author: info.has('Author') || isIn('dc:creator'),
    title: info.has('Title') || isIn('dc:title'),
    path: [...info.values(), ...xml].some((text) => PATH.test(text)),
    program:
      [...info.keys()].some((key) => key !== 'Author' && key !== 'Title') ||
      descriptions.length > 0 ||
      own.some((dict) => dict.has(lib.PDFName.of('PieceInfo'))),
    scripts: dicts.some((dict) => isScript(lib, dict)),
  }
  const kinds = (Object.keys(has) as DetailKind[]).filter((kind) => has[kind])
  return { kinds, attachments: filesIn(lib, doc, dicts).size }
}

/** The pages themselves stay as they are. What nothing refers to any more still has to be dropped. */
export function removeDetails(lib: Library, doc: PDFDocument) {
  const { catalog, context } = doc
  const dicts = dictsIn(lib, doc)
  // Something else can still refer to a file or its pin, so those are emptied too.
  for (const file of filesIn(lib, doc, dicts)) for (const key of file.keys()) file.delete(key)
  for (const pin of dicts.filter((dict) => isPin(lib, dict))) pin.delete(lib.PDFName.of('FS'))
  for (const { node } of doc.getPages()) {
    const notes = node.Annots()
    const isKept = (note: PDFObject) => {
      const dict = context.lookup(note)
      return !(dict instanceof lib.PDFDict && isPin(lib, dict))
    }
    if (notes) replaceItems(notes, notes.asArray().filter(isKept))
  }
  const names = catalog.lookup(lib.PDFName.of('Names'))
  if (names instanceof lib.PDFDict) {
    for (const key of ['EmbeddedFiles', 'JavaScript']) names.delete(lib.PDFName.of(key))
  }
  catalog.delete(lib.PDFName.of('OpenAction'))
  removePrivate(lib, doc)
  context.trailerInfo.Info = undefined
}
