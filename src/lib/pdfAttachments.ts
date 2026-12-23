import type { PDFDict, PDFDocument, PDFObject } from 'pdf-lib'
import { NameSet } from './names'
import type { Library } from './pdf'
import { itemsOf } from './pdfCleanup'

/** A file inside a PDF, such as the invoice for a bookkeeping program. */
export interface Attachment {
  name: string
  file: PDFObject
  /** Belongs to the whole document, which programs use to find an electronic invoice. */
  associated: boolean
}

function textIn(lib: Library, object: PDFObject | undefined) {
  return object instanceof lib.PDFString || object instanceof lib.PDFHexString ? object.decodeText() : ''
}

function nameOf(lib: Library, file: PDFDict) {
  const names = ['UF', 'F'].map((key) => textIn(lib, file.lookup(lib.PDFName.of(key))))
  return names.find(Boolean) ?? ''
}

/** The files that belong to the document. Files that are pinned on a page as a note are part of that page. */
export function attachmentsIn(lib: Library, { catalog, context }: PDFDocument): Attachment[] {
  const associated = new Set(itemsOf(lib, catalog, 'AF'))
  const found = new Map<PDFObject, Attachment>()
  const add = (file: PDFObject, key = '') => {
    const dict = context.lookup(file)
    if (!(dict instanceof lib.PDFDict) || !dict.has(lib.PDFName.of('EF')) || found.has(file)) return
    found.set(file, { name: nameOf(lib, dict) || key || '_', file, associated: associated.has(file) })
  }
  const seen = new Set<PDFDict>()
  const visit = (node: PDFObject | undefined) => {
    if (!(node instanceof lib.PDFDict) || seen.has(node)) return
    seen.add(node)
    const pairs = itemsOf(lib, node, 'Names')
    for (let index = 0; index + 1 < pairs.length; index += 2) {
      add(pairs[index + 1]!, textIn(lib, context.lookup(pairs[index])))
    }
    for (const branch of itemsOf(lib, node, 'Kids')) visit(context.lookup(branch))
  }
  const names = catalog.lookup(lib.PDFName.of('Names'))
  if (names instanceof lib.PDFDict) visit(names.lookup(lib.PDFName.of('EmbeddedFiles')))
  for (const file of associated) add(file)
  return [...found.values()]
}

/** Puts files that are already copied in the lists of the document. Returns the names they get there. */
export function listAttachments(lib: Library, { catalog, context }: PDFDocument, files: Attachment[]): string[] {
  if (!files.length) return []
  const taken = new NameSet()
  const named = files.map((attachment) => {
    const name = taken.claim(attachment.name)
    return { ...attachment, name, key: lib.PDFHexString.fromText(name) }
  })
  // Readers search this list, so it has to be sorted.
  const sorted = named.toSorted((a, b) => (a.key.asString() < b.key.asString() ? -1 : 1))
  const list = context.obj({ Names: sorted.flatMap(({ key, file }) => [key, file]) })
  catalog.set(lib.PDFName.of('Names'), context.obj({ EmbeddedFiles: list }))
  const associated = named.filter((attachment) => attachment.associated).map(({ file }) => file)
  if (associated.length) catalog.set(lib.PDFName.of('AF'), context.obj(associated))
  return named.map(({ name }) => name)
}
