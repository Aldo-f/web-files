import type { PDFArray, PDFDict, PDFDocument, PDFObject, PDFPage, PDFRef } from 'pdf-lib'
import type { Library } from './pdf'
import { discard, itemsOf, replaceItems, type Removed } from './pdfCleanup'

/** Tells whether something leads to a deleted page. */
interface DeadEnds {
  /** For a place in the document, or the name of one. */
  isPlace(place: PDFObject | undefined): boolean
  isAction(action: PDFObject | undefined): boolean
}

/** A name can be written in several ways, and names and texts are separate lists. */
function keyOf(lib: Library, name: PDFObject | undefined): string | null {
  if (name instanceof lib.PDFName) return name.asString()
  if (name instanceof lib.PDFString || name instanceof lib.PDFHexString) return `(${name.asBytes().join()})`
  return null
}

function findDeadEnds(lib: Library, doc: PDFDocument, removed: Removed, names: Set<string>): DeadEnds {
  const { context } = doc
  const target = lib.PDFName.of('D')
  const isPlace = (place: PDFObject | undefined): boolean => {
    const found = context.lookup(place)
    const key = keyOf(lib, found)
    if (key !== null) return names.has(key)
    const list = found instanceof lib.PDFDict ? found.lookup(target) : found
    if (!(list instanceof lib.PDFArray)) return false
    const page = list.get(0)
    return page instanceof lib.PDFNumber ? removed.positions.has(page.asNumber()) : removed.pages.has(page)
  }
  const isAction = (action: PDFObject | undefined) => {
    const dict = context.lookup(action)
    if (!(dict instanceof lib.PDFDict) || dict.lookup(lib.PDFName.of('S')) !== lib.PDFName.of('GoTo')) return false
    return isPlace(dict.get(target))
  }
  return { isPlace, isAction }
}

/** Leads to a deleted page, for a bookmark or a link. */
const isDead = (lib: Library, dict: PDFDict, dead: DeadEnds) =>
  dead.isPlace(dict.get(lib.PDFName.of('Dest'))) || dead.isAction(dict.get(lib.PDFName.of('A')))

// --- Names of places -----------------------------------------------------

/** Removes names from a sorted tree. Returns the first and last name that are left, or null without any. */
function pruneNames(lib: Library, node: PDFDict, isGone: (name: PDFObject, place: PDFObject) => boolean) {
  const { context } = node
  const found: PDFObject[] = []
  const branches = itemsOf(lib, node, 'Kids')
  const kept = branches.filter((branch) => {
    const child = context.lookup(branch)
    const limits = child instanceof lib.PDFDict && child !== node ? pruneNames(lib, child, isGone) : null
    if (limits) (child as PDFDict).set(lib.PDFName.of('Limits'), context.obj(limits))
    if (limits) found.push(...limits)
    return limits
  })
  if (branches.length) node.set(lib.PDFName.of('Kids'), context.obj(kept))

  const pairs = itemsOf(lib, node, 'Names')
  const left: PDFObject[] = []
  for (let index = 0; index + 1 < pairs.length; index += 2) {
    const [name, place] = [pairs[index]!, pairs[index + 1]!]
    if (!isGone(name, place)) left.push(name, place)
  }
  if (pairs.length) node.set(lib.PDFName.of('Names'), context.obj(left))
  found.push(...left.filter((_, index) => index % 2 === 0))
  return found.length ? [found[0]!, found.at(-1)!] : null
}

/** Removes the names of places on deleted pages, and remembers them. */
function removeNames(lib: Library, doc: PDFDocument, dead: DeadEnds, removedNames: Set<string>) {
  const key = lib.PDFName.of('Dests')
  const isGone = (name: PDFObject, place: PDFObject) => {
    if (!dead.isPlace(place)) return false
    removedNames.add(keyOf(lib, doc.context.lookup(name)) ?? '')
    return true
  }
  const names = doc.catalog.lookup(lib.PDFName.of('Names'))
  const tree = names instanceof lib.PDFDict ? names.lookup(key) : undefined
  if (tree instanceof lib.PDFDict && !pruneNames(lib, tree, isGone)) (names as PDFDict).delete(key)
  // Where older files keep them.
  const list = doc.catalog.lookup(key)
  if (!(list instanceof lib.PDFDict)) return
  for (const [name, place] of list.entries()) if (isGone(name, place)) list.delete(name)
}

/** The places that have a name, from the list that newer files have and the one of older files. */
function placesByName(lib: Library, { catalog, context }: PDFDocument) {
  const found = new Map<string, PDFArray>()
  const seen = new Set<PDFDict>()
  const add = (name: PDFObject, place: PDFObject) => {
    const object = context.lookup(place)
    const list = object instanceof lib.PDFDict ? object.lookup(lib.PDFName.of('D')) : object
    if (list instanceof lib.PDFArray) found.set(keyOf(lib, context.lookup(name)) ?? '', list)
  }
  const visit = (node: PDFObject | undefined) => {
    if (!(node instanceof lib.PDFDict) || seen.has(node)) return
    seen.add(node)
    const pairs = itemsOf(lib, node, 'Names')
    for (let index = 0; index + 1 < pairs.length; index += 2) add(pairs[index]!, pairs[index + 1]!)
    for (const branch of itemsOf(lib, node, 'Kids')) visit(context.lookup(branch))
  }
  const key = lib.PDFName.of('Dests')
  const list = catalog.lookup(key)
  if (list instanceof lib.PDFDict) for (const [name, place] of list.entries()) add(name, place)
  const names = catalog.lookup(lib.PDFName.of('Names'))
  if (names instanceof lib.PDFDict) visit(names.lookup(key))
  return found
}

/**
 * Lets links lead to a page itself instead of to a name or page number. Those only mean something
 * in their own file, and two files can use the same name.
 */
export function linkDirectly(lib: Library, doc: PDFDocument) {
  const names = placesByName(lib, doc)
  const pages = doc.getPages()
  const seen = new Set<PDFObject>()
  const resolve = (dict: PDFDict, key: string) => {
    const name = lib.PDFName.of(key)
    const place = dict.lookup(name)
    const list = place instanceof lib.PDFArray ? place : names.get(keyOf(lib, place) ?? '')
    if (!list) return
    const [page, ...view] = list.asArray()
    const target = page instanceof lib.PDFNumber ? pages[page.asNumber()]?.ref : page
    if (target) dict.set(name, doc.context.obj([target, ...view]))
  }
  const visit = (object: PDFObject) => {
    if (seen.has(object)) return
    seen.add(object)
    if (object instanceof lib.PDFArray) object.asArray().forEach(visit)
    if (!(object instanceof lib.PDFDict)) return
    if (object.lookup(lib.PDFName.of('Subtype')) === lib.PDFName.of('Link')) resolve(object, 'Dest')
    if (object.lookup(lib.PDFName.of('S')) === lib.PDFName.of('GoTo')) resolve(object, 'D')
    object.values().forEach(visit)
  }
  for (const [, object] of doc.context.enumerateIndirectObjects()) visit(object)
}

// --- Bookmarks -----------------------------------------------------------

function bookmarksIn(lib: Library, parent: PDFDict): [PDFRef, PDFDict][] {
  const found = new Map<PDFRef, PDFDict>()
  let next = parent.get(lib.PDFName.of('First'))
  while (next instanceof lib.PDFRef && !found.has(next)) {
    const item = parent.context.lookup(next)
    if (!(item instanceof lib.PDFDict)) break
    found.set(next, item)
    next = item.get(lib.PDFName.of('Next'))
  }
  return [...found]
}

/** How many bookmarks are visible below this one when it is open. */
function visibleBelow(lib: Library, items: [PDFRef, PDFDict][]) {
  const counts = items.map(([, item]) => {
    const count = item.lookup(lib.PDFName.of('Count'))
    return count instanceof lib.PDFNumber ? Math.max(0, count.asNumber()) : 0
  })
  return counts.reduce((total, count) => total + count, items.length)
}

function setBookmarks(lib: Library, parent: PDFDict, parentRef: PDFObject, items: [PDFRef, PDFDict][]) {
  const set = (dict: PDFDict, key: string, value: PDFObject | undefined) => {
    if (value) dict.set(lib.PDFName.of(key), value)
    else dict.delete(lib.PDFName.of(key))
  }
  for (const [index, [, item]] of items.entries()) {
    set(item, 'Parent', parentRef)
    set(item, 'Prev', items[index - 1]?.[0])
    set(item, 'Next', items[index + 1]?.[0])
  }
  set(parent, 'First', items[0]?.[0])
  set(parent, 'Last', items.at(-1)?.[0])
  const count = parent.lookup(lib.PDFName.of('Count'))
  if (!(count instanceof lib.PDFNumber)) return
  // Negative means that the bookmark is closed.
  const visible = visibleBelow(lib, items) * (count.asNumber() < 0 ? -1 : 1)
  set(parent, 'Count', visible ? lib.PDFNumber.of(visible) : undefined)
}

/** Removes bookmarks of deleted pages. The ones below them that stay move up a level. */
function removeBookmarks(lib: Library, doc: PDFDocument, dead: DeadEnds) {
  const key = lib.PDFName.of('Outlines')
  const outlines = doc.catalog.lookup(key)
  if (!(outlines instanceof lib.PDFDict)) return
  const seen = new Set<PDFDict>()

  const prune = (parent: PDFDict, parentRef: PDFObject): [PDFRef, PDFDict][] => {
    seen.add(parent)
    const items = bookmarksIn(lib, parent).filter(([, item]) => !seen.has(item))
    const left = items.flatMap(([ref, item]): [PDFRef, PDFDict][] => {
      const hadBookmarks = item.has(lib.PDFName.of('First'))
      const below = prune(item, ref)
      const isHeading = !['Dest', 'A'].some((entry) => item.has(lib.PDFName.of(entry)))
      if (!isDead(lib, item, dead) && !(isHeading && hadBookmarks && !below.length)) return [[ref, item]]
      discard(lib, doc, ref)
      return below
    })
    setBookmarks(lib, parent, parentRef, left)
    return left
  }

  if (!prune(outlines, doc.catalog.get(key)!).length) doc.catalog.delete(key)
}

// --- Links and actions ---------------------------------------------------

/** Removes links to deleted pages from the pages that stay. */
function removeLinks(lib: Library, pages: PDFPage[], removed: Removed, dead: DeadEnds) {
  for (const { node, doc } of pages) {
    const notes = node.Annots()
    const left = notes?.asArray().filter((note) => {
      const dict = doc.context.lookup(note)
      if (!(dict instanceof lib.PDFDict) || dict.lookup(lib.PDFName.of('Subtype')) !== lib.PDFName.of('Link')) return true
      if (!isDead(lib, dict, dead)) return true
      removed.notes.add(note)
      return false
    })
    if (notes && left!.length < notes.size()) replaceItems(notes, left!)
  }
}

/** Buttons and actions after another action keep their place, but no longer name the deleted one. */
function clearActions(lib: Library, doc: PDFDocument, dead: DeadEnds) {
  const visit = (object: PDFObject) => {
    if (object instanceof lib.PDFArray) object.asArray().forEach(visit)
    if (!(object instanceof lib.PDFDict)) return
    if (dead.isAction(object)) object.delete(lib.PDFName.of('D'))
    object.values().forEach(visit)
  }
  for (const [, object] of doc.context.enumerateIndirectObjects()) visit(object)
}

/** Removes everything that names or leads to a deleted page. */
export function removePlaces(lib: Library, doc: PDFDocument, removed: Removed, staying: PDFPage[]) {
  const names = new Set<string>()
  const dead = findDeadEnds(lib, doc, removed, names)
  // First, because the rest can use these names.
  removeNames(lib, doc, dead, names)
  removeBookmarks(lib, doc, dead)
  removeLinks(lib, staying, removed, dead)
  const opening = lib.PDFName.of('OpenAction')
  const first = doc.catalog.get(opening)
  if (dead.isPlace(first) || dead.isAction(first)) doc.catalog.delete(opening)
  clearActions(lib, doc, dead)
}

// --- Page labels ---------------------------------------------------------

interface Label {
  style?: PDFObject
  prefix?: PDFObject
  number: number
}

/** The labels, with the position of the first page that each one is for. */
function labelsIn(lib: Library, node: PDFDict): [number, PDFDict][] {
  const own = itemsOf(lib, node, 'Nums')
  const pairs = own.flatMap((start, index): [number, PDFDict][] => {
    const label = node.context.lookup(own[index + 1])
    return index % 2 === 0 && start instanceof lib.PDFNumber && label instanceof lib.PDFDict
      ? [[start.asNumber(), label]]
      : []
  })
  const branches = itemsOf(lib, node, 'Kids').map((branch) => node.context.lookup(branch))
  return [
    ...pairs,
    ...branches.flatMap((branch) => (branch instanceof lib.PDFDict && branch !== node ? labelsIn(lib, branch) : [])),
  ]
}

function labelOf(lib: Library, labels: [number, PDFDict][], index: number): Label {
  const [start, dict] = labels.findLast(([first]) => first <= index) ?? []
  if (start === undefined || !dict) return { style: lib.PDFName.of('D'), number: index + 1 }
  const first = dict.lookup(lib.PDFName.of('St'))
  return {
    style: dict.lookup(lib.PDFName.of('S')),
    prefix: dict.lookup(lib.PDFName.of('P')),
    number: (first instanceof lib.PDFNumber ? first.asNumber() : 1) + index - start,
  }
}

/** Lets every page keep its own label, such as "iv", when it moves. */
export function moveLabels(lib: Library, doc: PDFDocument, order: number[]) {
  const key = lib.PDFName.of('PageLabels')
  const tree = doc.catalog.lookup(key)
  if (!(tree instanceof lib.PDFDict)) return
  const { context } = doc
  const old = labelsIn(lib, tree).toSorted(([a], [b]) => a - b)
  const entries: PDFObject[] = []
  let previous: Label | null = null
  for (const [position, index] of order.entries()) {
    const label = labelOf(lib, old, index)
    const isNext =
      previous !== null &&
      label.style === previous.style &&
      keyOf(lib, label.prefix) === keyOf(lib, previous.prefix) &&
      (!label.style || label.number === previous.number + 1)
    previous = label
    if (isNext) continue
    const dict = context.obj({})
    const parts: [string, PDFObject | undefined][] = [
      ['S', label.style], ['P', label.prefix], ['St', label.style && lib.PDFNumber.of(label.number)],
    ]
    for (const [name, value] of parts) if (value) dict.set(lib.PDFName.of(name), value)
    entries.push(lib.PDFNumber.of(position), dict)
  }
  doc.catalog.set(key, context.obj({ Nums: entries } as never))
}
