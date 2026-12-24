import type { PDFArray, PDFContext, PDFDict, PDFDocument, PDFName, PDFInvalidObject, PDFObject, PDFRef } from 'pdf-lib'
import type { Library } from './pdf'

/** The pages that are deleted, and the notes, links and form fields that were only on those pages. */
export interface Removed {
  pages: Set<PDFObject>
  /** Where those pages were in the original file. */
  positions: Set<number>
  notes: Set<PDFObject>
}

/** The items of something that can be a single item or a list. */
export function itemsOf(lib: Library, dict: PDFDict, key: string): PDFObject[] {
  const name = lib.PDFName.of(key)
  const value = dict.lookup(name)
  if (value instanceof lib.PDFArray) return value.asArray()
  return value ? [dict.get(name)!] : []
}

/** What an object that can't be read seems to refer to. */
export function namedIn(lib: Library, object: PDFInvalidObject): PDFRef[] {
  const bytes = new Uint8Array(object.sizeInBytes())
  object.copyBytesInto(bytes, 0)
  const found = new TextDecoder('latin1').decode(bytes).matchAll(/(\d+)\s+(\d+)\s+R\b/g)
  return [...found].map(([, number, generation]) => lib.PDFRef.of(Number(number), Number(generation)))
}

/** Everything that these objects lead to. */
export function reachable(lib: Library, context: PDFContext, from: (PDFObject | undefined)[]): Set<PDFRef> {
  const found = new Set<PDFRef>()
  const waiting = [...from]
  while (waiting.length) {
    const object = waiting.pop()
    if (object instanceof lib.PDFRef) {
      if (found.has(object)) continue
      found.add(object)
      waiting.push(context.lookup(object))
    } else if (object instanceof lib.PDFDict) waiting.push(...object.values())
    else if (object instanceof lib.PDFArray) waiting.push(...object.asArray())
    else if (object instanceof lib.PDFStream) waiting.push(object.dict)
    else if (object instanceof lib.PDFInvalidObject) waiting.push(...namedIn(lib, object))
  }
  return found
}

/** Deletes the object itself too, because lists elsewhere in the file can still point to it. */
export function discard(lib: Library, doc: PDFDocument, object: PDFObject) {
  if (object instanceof lib.PDFRef) doc.context.delete(object)
}

export function replaceItems(array: PDFArray, items: PDFObject[]) {
  while (array.size()) array.remove(array.size() - 1)
  for (const item of items) array.push(item)
}

// --- Form fields ---------------------------------------------------------

/** Also finds fields that the form doesn't list, but that a field on a page belongs to. */
export function topOfField(lib: Library, doc: PDFDocument, field: PDFObject): PDFObject {
  const parent = lib.PDFName.of('Parent')
  const passed = new Set<PDFObject>()
  let top = field
  while (!passed.has(top)) {
    passed.add(top)
    const dict = doc.context.lookup(top)
    top = (dict instanceof lib.PDFDict && dict.get(parent)) || top
  }
  return top
}

/** Deletes the fields that were only on deleted pages, with their names and values. */
export function removeFields(lib: Library, doc: PDFDocument, removed: Removed, staying: Set<PDFObject>) {
  const form = doc.catalog.AcroForm()
  const page = lib.PDFName.of('P')
  const seen = new Map<PDFObject, boolean>()

  const isGone = (field: PDFObject): boolean => {
    const known = seen.get(field)
    if (known !== undefined) return known
    seen.set(field, false)
    const dict = doc.context.lookup(field)
    if (!(dict instanceof lib.PDFDict)) return false
    const parts = itemsOf(lib, dict, 'Kids')
    const left = parts.filter((part) => !isGone(part))
    const gone = parts.length
      ? !left.length
      : removed.notes.has(field) || (removed.pages.has(dict.get(page)!) && !staying.has(field))
    if (gone) discard(lib, doc, field)
    else if (left.length < parts.length) dict.set(lib.PDFName.of('Kids'), doc.context.obj(left))
    seen.set(field, gone)
    return gone
  }

  for (const note of [...removed.notes, ...staying]) isGone(topOfField(lib, doc, note))
  if (!form) return
  for (const key of ['Fields', 'CO']) {
    const listed = form.lookup(lib.PDFName.of(key))
    if (listed instanceof lib.PDFArray) replaceItems(listed, listed.asArray().filter((field) => !isGone(field)))
  }
  // Holds everything that was typed a second time.
  form.delete(lib.PDFName.of('XFA'))
}

// --- Text for screen readers ---------------------------------------------

/** Deletes the parts of deleted pages from the description of a tagged PDF. */
export function removeStructure(lib: Library, doc: PDFDocument, removed: Removed) {
  const root = doc.catalog.lookup(lib.PDFName.of('StructTreeRoot'))
  if (!(root instanceof lib.PDFDict)) return
  const [parts, pageKey, target] = ['K', 'Pg', 'Obj'].map((key) => lib.PDFName.of(key)) as [PDFName, PDFName, PDFName]
  const seen = new Set<PDFObject>()

  /** Keeps the parts that are not on a deleted page, and tells whether something was deleted. */
  const prune = (dict: PDFDict, page?: PDFObject) => {
    const before = itemsOf(lib, dict, 'K')
    let changed = false
    const left = before.filter((part) => {
      const result = check(part, page)
      changed ||= result !== 'same'
      return result !== 'gone'
    })
    if (left.length < before.length) {
      if (left.length) dict.set(parts, doc.context.obj(left))
      else dict.delete(parts)
    }
    return { isEmpty: !left.length, wasEmpty: !before.length, changed }
  }

  const check = (part: PDFObject, inherited?: PDFObject): 'gone' | 'changed' | 'same' => {
    if (seen.has(part) && part instanceof lib.PDFRef) return 'same'
    seen.add(part)
    const dict = doc.context.lookup(part)
    const page = (dict instanceof lib.PDFDict && dict.get(pageKey)) || inherited
    const isOnRemovedPage = !!page && removed.pages.has(page)
    if (!(dict instanceof lib.PDFDict)) return isOnRemovedPage ? 'gone' : 'same'
    // A link or field on a page decides for itself, because the page of its parent can be another one.
    const object = dict.get(target)
    if (object) return removed.notes.has(object) || removed.pages.has(dict.get(pageKey)!) ? 'gone' : 'same'
    const { isEmpty, wasEmpty, changed } = prune(dict, page)
    if (wasEmpty ? isOnRemovedPage : isEmpty) {
      discard(lib, doc, part)
      return 'gone'
    }
    if (isOnRemovedPage) for (const name of [pageKey, lib.PDFName.of('T')]) dict.delete(name)
    // These describe all parts together, so also the deleted ones.
    if (changed) for (const key of ['ActualText', 'Alt', 'E']) dict.delete(lib.PDFName.of(key))
    return changed ? 'changed' : 'same'
  }

  prune(root)
  root.delete(lib.PDFName.of('IDTree'))
}
