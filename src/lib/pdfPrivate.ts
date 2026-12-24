import type { PDFDict, PDFDocument, PDFObject } from 'pdf-lib'
import type { Library } from './pdf'
import { replaceItems, topOfField } from './pdfCleanup'
import { removeUnusedLayers } from './pdfLayers'

/** Everything else, such as bookmarks, attachments, scripts and earlier programs' data, is left out. */
const KEPT_IN_CATALOG = new Set([
  'Type', 'Version', 'Extensions', 'Pages', 'PageLabels', 'PageLayout', 'Names', 'Dests', 'ViewerPreferences',
  'AcroForm', 'OCProperties', 'OutputIntents', 'StructTreeRoot', 'MarkInfo', 'Lang', 'URI',
])
/** Descriptions, data of the program that made something, actions that start by themselves, and attached files. */
const PRIVATE = ['Metadata', 'PieceInfo', 'AA', 'AF']

function keepOnly(dict: PDFDict, isKept: (key: string) => boolean) {
  for (const key of dict.keys()) if (!isKept(key.decodeText())) dict.delete(key)
}

export function isScript(lib: Library, object: PDFObject | undefined) {
  return object instanceof lib.PDFDict && object.lookup(lib.PDFName.of('S')) === lib.PDFName.of('JavaScript')
}

/** A list of fonts or pictures can use any name, also one of the private ones. */
export const isNamedList = (lib: Library, dict: PDFDict) =>
  !['Type', 'Subtype', 'FT', 'S'].some((key) => dict.lookup(lib.PDFName.of(key)) instanceof lib.PDFName)

export function removePrivate(lib: Library, { context }: PDFDocument) {
  const visit = (object: PDFObject) => {
    if (object instanceof lib.PDFStream) visit(object.dict)
    if (object instanceof lib.PDFArray) {
      const items = object.asArray()
      const left = items.filter((item) => !isScript(lib, context.lookup(item)))
      if (left.length < items.length) replaceItems(object, left)
      left.forEach(visit)
    }
    if (!(object instanceof lib.PDFDict)) return
    if (!isNamedList(lib, object)) for (const key of PRIVATE) object.delete(lib.PDFName.of(key))
    for (const [key, value] of object.entries()) {
      if (isScript(lib, context.lookup(value))) object.delete(key)
      else visit(value)
    }
  }
  for (const [, object] of context.enumerateIndirectObjects()) visit(object)
}

/** Keeps the fields that are on a page. A signature is only valid for the original file. */
function cleanForm(lib: Library, doc: PDFDocument) {
  const form = doc.catalog.AcroForm()
  if (!form) return
  for (const key of ['XFA', 'CO', 'SigFlags']) form.delete(lib.PDFName.of(key))
  const notes = doc.getPages().flatMap(({ node }) => node.Annots()?.asArray() ?? [])
  const onPages = new Set(notes.map((note) => topOfField(lib, doc, note)))
  const fields = form.lookup(lib.PDFName.of('Fields'))
  if (fields instanceof lib.PDFArray) replaceItems(fields, fields.asArray().filter((field) => onPages.has(field)))
  for (const [, field] of doc.context.enumerateIndirectObjects()) {
    if (!(field instanceof lib.PDFDict)) continue
    if (field.lookup(lib.PDFName.of('FT')) === lib.PDFName.of('Sig')) field.delete(lib.PDFName.of('V'))
  }
}

export function titleOf(lib: Library, doc: PDFDocument): string {
  const info = doc.context.lookup(doc.context.trailerInfo.Info)
  const title = info instanceof lib.PDFDict ? info.lookup(lib.PDFName.of('Title')) : undefined
  return title instanceof lib.PDFString || title instanceof lib.PDFHexString ? title.decodeText().trim() : ''
}

/** Leaves only the pages, with what is needed to read, hear and fill them in, and the title. */
export function keepOnlyPages(lib: Library, doc: PDFDocument, fallbackTitle: string) {
  const { catalog, context } = doc
  const title = titleOf(lib, doc) || fallbackTitle
  keepOnly(catalog, (key) => KEPT_IN_CATALOG.has(key))
  const names = catalog.lookup(lib.PDFName.of('Names'))
  if (names instanceof lib.PDFDict) keepOnly(names, (key) => key === 'Dests')
  // A small picture of the page as it was.
  for (const { node } of doc.getPages()) node.delete(lib.PDFName.of('Thumb'))
  cleanForm(lib, doc)
  removeUnusedLayers(lib, doc)
  removePrivate(lib, doc)
  context.trailerInfo.Info = context.register(context.obj({ Title: lib.PDFHexString.fromText(title) }))
  delete context.trailerInfo.ID
}
