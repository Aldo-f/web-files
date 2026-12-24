import type { PDFDocument, PDFObject, PDFPage, PDFRef } from 'pdf-lib'
import {
  changePages, dropUnused, erasePages, extractPages, isBox, keepInherited, loadLibrary, MAX_PAGE_SIDE, openPdf,
  PdfError, toFile, type BlackBox, type Library, type PageChoice, type Placed, type Stamp,
} from './pdf'
import { itemsOf, reachable } from './pdfCleanup'
import { removeUnusedLayers } from './pdfLayers'
import { openPages, type PageText, type PdfPages } from './pdfPages'
import { keepOnlyPages } from './pdfPrivate'
import { pagesWithSamePicture, turnArea } from './pdfRepeats'
import { pruneResources } from './pdfResources'

/** A JPG that takes the place of a page. The size is in points. */
export interface PagePicture {
  image: Uint8Array
  width: number
  height: number
}

/** A part of a page as it is shown, in fractions. */
export interface Area {
  x: number
  y: number
  width: number
  height: number
}

// --- The file ------------------------------------------------------------

/** Fields that groups of pages pass on. Pages that stay have their own copy. */
function clearGroups(lib: Library, doc: PDFDocument) {
  doc.catalog.Pages().traverse((node) => {
    if (!(node instanceof lib.PDFPageTree)) return
    for (const entry of lib.PDFPageLeaf.InheritableEntries) node.delete(lib.PDFName.of(entry))
  })
  for (const entry of lib.PDFPageLeaf.InheritableEntries) doc.catalog.Pages().delete(lib.PDFName.of(entry))
}

/** What a page draws, apart from instructions that are the same on every page. */
function drawnBy(lib: Library, page: PDFPage) {
  const { context } = page.doc
  const parts = ['Contents', 'Resources'].map((key) => page.node.get(lib.PDFName.of(key)))
  return [...reachable(lib, context, parts)].filter((ref) => {
    const object = context.lookup(ref)
    if (!(object instanceof lib.PDFStream)) return false
    const kind = object.dict.lookup(lib.PDFName.of('Subtype'))
    return isContent(lib, page, ref) || kind === lib.PDFName.of('Form') || kind === lib.PDFName.of('Image')
  })
}

const isContent = (lib: Library, { node }: PDFPage, ref: PDFRef) =>
  node.get(lib.PDFName.Contents) === ref || itemsOf(lib, node, 'Contents').includes(ref)

/**
 * Two pages can be two halves of the same drawing. The other page then has everything too, but
 * outside the part that is shown.
 */
function assertNotHiddenElsewhere(lib: Library, pages: PDFPage[], isReplaced: (index: number) => boolean) {
  const drawn = new Set(pages.filter((_, index) => isReplaced(index)).flatMap((page) => drawnBy(lib, page)))
  for (const [index, page] of pages.entries()) {
    if (isReplaced(index)) continue
    const [crop, media] = [page.getCropBox(), page.getMediaBox()]
    const isCropped = crop.x > media.x || crop.y > media.y || crop.x + crop.width < media.x + media.width || crop.y + crop.height < media.y + media.height
    if (isCropped && drawnBy(lib, page).some((ref) => drawn.has(ref))) throw new PdfError('unsure')
  }
}

async function pictureNode(lib: Library, doc: PDFDocument, ref: PDFRef, parent: PDFRef, picture: PagePicture) {
  const node = lib.PDFPageLeaf.withContextAndParent(doc.context, parent)
  const page = lib.PDFPage.of(node, ref, doc)
  const scale = Math.min(1, MAX_PAGE_SIDE / Math.max(picture.width, picture.height))
  const [width, height] = [picture.width * scale, picture.height * scale]
  page.setSize(width, height)
  page.drawImage(await doc.embedJpg(picture.image), { x: 0, y: 0, width, height })
  return node
}

/** Titles of parts, which can be about several pages, and texts that don't tell which page they belong to. */
function removeUnplacedTexts(lib: Library, { catalog, context }: PDFDocument) {
  const seen = new Set<PDFObject>()
  const visit = (part: PDFObject, isPlaced: boolean): boolean => {
    const dict = context.lookup(part)
    if (!(dict instanceof lib.PDFDict)) return isPlaced
    if (seen.has(dict)) return isPlaced
    seen.add(dict)
    for (const key of ['T', 'ID']) dict.delete(lib.PDFName.of(key))
    const isHere = isPlaced || dict.has(lib.PDFName.of('Pg'))
    const isInside = itemsOf(lib, dict, 'K').map((child) => visit(child, isHere)).some(Boolean)
    if (isHere || isInside) return true
    for (const key of ['ActualText', 'Alt', 'E', 'A']) dict.delete(lib.PDFName.of(key))
    return false
  }
  const root = catalog.lookup(lib.PDFName.of('StructTreeRoot'))
  if (root instanceof lib.PDFDict) visit(root, false)
}

/** What only describes the document, and what readers don't need for the pages. */
function removeDescriptions(lib: Library, doc: PDFDocument) {
  const { catalog, context } = doc
  keepOnlyPages(lib, doc, '')
  context.trailerInfo.Info = undefined
  for (const key of ['PageLabels', 'URI']) catalog.delete(lib.PDFName.of(key))
  // Articles, with their titles.
  for (const { node } of doc.getPages()) node.delete(lib.PDFName.of('B'))
  removeUnplacedTexts(lib, doc)
  const layers = catalog.lookup(lib.PDFName.of('OCProperties'))
  const settings = layers instanceof lib.PDFDict && layers.lookup(lib.PDFName.of('D'))
  if (settings instanceof lib.PDFDict) for (const key of ['Name', 'Creator']) settings.delete(lib.PDFName.of(key))
  const form = catalog.AcroForm()
  if (!form) return
  if (!itemsOf(lib, form, 'Fields').length) return catalog.delete(lib.PDFName.of('AcroForm'))
  const defaults = form.lookup(lib.PDFName.of('DR'))
  if (!(defaults instanceof lib.PDFDict)) return
  for (const key of defaults.keys()) if (!['/Font', '/Encoding'].includes(key.asString())) defaults.delete(key)
}

/** The library keeps an object that it can't read as it was, so nobody knows what is in it. */
function assertAllReadable(lib: Library, { context }: PDFDocument) {
  const isUnknown = context.enumerateIndirectObjects().some(([, object]) => object instanceof lib.PDFInvalidObject)
  if (isUnknown) throw new PdfError('unsure')
}

/**
 * Replaces pages by a picture, and removes everything that belonged to them from the file. Fails
 * when it isn't certain that all of it is gone.
 */
export async function replaceByPictures(file: Blob, name: string, pictures: Map<number, PagePicture>): Promise<File> {
  const lib = await loadLibrary()
  const doc = await openPdf(lib, file)
  const pages = doc.getPages()
  assertNotHiddenElsewhere(lib, pages, (index) => pictures.has(index))
  for (const page of pages) keepInherited(lib, page.node)
  clearGroups(lib, doc)
  const parents = new Map([...pictures.keys()].map((index) => [index, pages[index]!.node.get(lib.PDFName.Parent) as PDFRef]))
  erasePages(lib, doc, pages, new Set([...pages.keys()].filter((index) => !pictures.has(index))))
  for (const [index, picture] of pictures) {
    const { ref } = pages[index]!
    doc.context.assign(ref, await pictureNode(lib, doc, ref, parents.get(index)!, picture))
  }
  await doc.flush()

  // Opened again, because the library remembers the old pages.
  const clean = await openPdf(lib, await toFile(doc, name))
  if (clean.getPageCount() !== pages.length) throw new PdfError('damaged')
  removeDescriptions(lib, clean)
  pruneResources(lib, clean)
  // Only now it is known which layers are left.
  removeUnusedLayers(lib, clean)
  dropUnused(lib, clean.context)
  assertAllReadable(lib, clean)
  return toFile(clean, name)
}

// --- The pictures --------------------------------------------------------

const DOTS_PER_POINT = 200 / 72
/** Some browsers can't make a larger picture. */
const MAX_PIXELS = 16_000_000
const QUALITY = 0.9

/** Where a box is on the page as it is shown now. It turns along with the page. */
export function shownArea({ x, y, width, height, turn }: BlackBox, pageTurn: number): Area {
  return turnArea({ x, y, width, height }, pageTurn - turn)
}

async function takePicture(pages: PdfPages, index: number, areas: Area[]) {
  const { width, height } = await pages.size(index, 0)
  const scale = Math.min(DOTS_PER_POINT, Math.sqrt(MAX_PIXELS / (width * height)))
  const canvas = document.createElement('canvas')
  const isComplete = await pages.draw(index, 0, canvas, Math.max(1, Math.floor(width * scale)), new AbortController().signal)
  const context = canvas.getContext('2d')!
  context.resetTransform()
  context.fillStyle = '#000'
  for (const area of areas) {
    // Whole pixels, so nothing shines through at the edges.
    const [left, top] = [Math.floor(area.x * canvas.width) - 1, Math.floor(area.y * canvas.height) - 1]
    const [right, bottom] = [Math.ceil((area.x + area.width) * canvas.width) + 1, Math.ceil((area.y + area.height) * canvas.height) + 1]
    context.fillRect(left, top, right - left, bottom - top)
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
  canvas.width = 0
  if (blob?.type !== 'image/jpeg') throw new PdfError('browser')
  return { image: new Uint8Array(await blob.arrayBuffer()), width, height, isComplete }
}

// --- The same text on other pages ----------------------------------------

/** Shorter texts are on many pages without meaning the same. */
const MIN_LENGTH = 4
const plain = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** The words that are mostly under a box, and the other words that are on the page. */
export function splitText({ text, start, end }: PageText, areas: Area[]): { covered: string; visible: string } {
  const isIn = (position: number, area: Area) => {
    const part = (position + 0.5) / text.length
    const [x, y] = [start.x + (end.x - start.x) * part, start.y + (end.y - start.y) * part]
    return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height
  }
  const wordsIn = (places: Area[]) =>
    [...text.matchAll(/\S+/g)].filter(({ 0: word, index }) => {
      const inside = Array.from({ length: word.length }, (_, offset) => places.some((area) => isIn(index + offset, area)))
      return inside.filter(Boolean).length * 2 >= word.length
    })
  const covered = wordsIn(areas)
  const visible = wordsIn([{ x: 0, y: 0, width: 1, height: 1 }]).filter((word) => !covered.some(({ index }) => index === word.index))
  const [under, left] = [covered, visible].map((words) => plain(words.map(([word]) => word).join(' ')))
  return { covered: under!, visible: left! }
}

/** Pages that still show a text that is under a box, also on the picture of a page. */
async function findRepeated(before: PdfPages, after: PdfPages, areas: Map<number, Area[]>): Promise<number[]> {
  const removed = new Set<string>()
  const left = new Map<number, string>()
  for (const [index, boxes] of areas) {
    const pieces = (await before.texts(index)).map((piece) => splitText(piece, boxes))
    for (const { covered } of pieces) removed.add(covered)
    left.set(index, plain(pieces.map(({ visible }) => visible).join(' ')))
  }
  const texts = [...removed].filter((text) => text.length >= MIN_LENGTH)
  const found: number[] = []
  if (!texts.length) return found
  for (let index = 0; index < after.count; index++) {
    const page = left.get(index) ?? plain((await after.texts(index)).map(({ text }) => text).join(' '))
    if (texts.some((text) => page.includes(text))) found.push(index)
  }
  return found
}

/** Pages with a form field that is on a page that was replaced too, so its answer is still there. */
export async function pagesWithSameField(file: Blob, isReplaced: (index: number) => boolean): Promise<number[]> {
  const lib = await loadLibrary()
  const doc = await openPdf(lib, file)
  const fieldOf = (note: PDFObject) => {
    let field = doc.context.lookup(note)
    for (let step = 0; step < 50; step++) {
      if (!(field instanceof lib.PDFDict) || field.has(lib.PDFName.of('T'))) break
      field = field.lookup(lib.PDFName.of('Parent'))
    }
    return field instanceof lib.PDFDict && field.has(lib.PDFName.of('FT')) ? [field] : []
  }
  const fields = doc.getPages().map(({ node }) => itemsOf(lib, node, 'Annots').flatMap(fieldOf))
  const replaced = new Set(fields.filter((_, index) => isReplaced(index)).flat())
  return fields.flatMap((onPage, index) => (!isReplaced(index) && onPage.some((field) => replaced.has(field)) ? [index] : []))
}

// --- Everything together -------------------------------------------------

/** The positions are those in the new file, and start at 0. */
export interface BlackedOut {
  file: File
  replaced: number[]
  /** Pages with a part that can't be drawn here, so the picture misses it. */
  incomplete: number[]
  /** Pages that still have a text that was under a box, or a form field that was on a replaced page. */
  repeated: number[]
  /** Pages that still have a picture or drawing that was under a box. */
  pictures: number[]
}

/** Saves these pages without anything that is under a box. `isPart` is for a new PDF with only some pages. */
export async function blackOut(
  file: Blob,
  name: string,
  choices: PageChoice[],
  placed: Placed[],
  isPart = false,
): Promise<BlackedOut> {
  const stamps = placed.filter((item): item is Stamp => !isBox(item))
  // First with the stamps on the page, so those become part of the picture, and can be under a box too.
  const draft = await (isPart ? extractPages(file, name, choices, stamps) : changePages(file, name, choices, stamps, true))
  const areas = new Map<number, Area[]>()
  for (const [position, { index, turn }] of choices.entries()) {
    const boxes = placed.filter(isBox).filter(({ page }) => page === index)
    if (boxes.length) areas.set(position, boxes.map((box) => shownArea(box, turn)))
  }
  const before = await openPages(draft)
  try {
    const pictures = new Map<number, PagePicture>()
    const incomplete: number[] = []
    for (const [index, boxes] of areas) {
      const { isComplete, ...picture } = await takePicture(before, index, boxes)
      pictures.set(index, picture)
      if (!isComplete) incomplete.push(index)
    }
    const result = await replaceByPictures(draft, name, pictures)
    const after = await openPages(result)
    try {
      const repeated = new Set([
        ...(await findRepeated(before, after, areas)),
        ...(await pagesWithSameField(draft, (index) => areas.has(index))),
      ])
      return {
        file: result,
        replaced: [...areas.keys()],
        incomplete,
        repeated: [...repeated].toSorted((a, b) => a - b),
        pictures: await pagesWithSamePicture(draft, result, areas),
      }
    } finally {
      after.close()
    }
  } finally {
    before.close()
  }
}
