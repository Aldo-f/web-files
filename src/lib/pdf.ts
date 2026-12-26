import type {
  PDFContext, PDFDocument, PDFFont, PDFImage, PDFObject, PDFPage, PDFPageLeaf, PDFPageTree, PDFRef,
} from 'pdf-lib'
import { HeicError, heicToJpeg, isHeic } from './heic'
import { isTiff, readTiff, TiffError } from './tiff'
import { densityOf, type Density, imageTurn, isPng, withoutDetails } from './imageHead'
import { extensionOf, splitName } from './names'
import { JPG_ENDINGS } from './preview'
import { drawAnswers } from './pdfAnswers'
import { attachmentsIn, listAttachments } from './pdfAttachments'
import { detailsOf, removeDetails, type PdfDetails } from './pdfDetails'
import { namedIn, reachable, removeFields, removeStructure, type Removed } from './pdfCleanup'
import { addLayers } from './pdfLayers'
import { linkDirectly, moveLabels, removePlaces } from './pdfPlaces'
import { pictureOfLine, type TextPicture } from './textPicture'
import { keepOnlyPages } from './pdfPrivate'

export type PdfProblem = 'password' | 'damaged' | 'browser' | 'unreadable' | 'image' | 'unsure'

export class PdfError extends Error {
  constructor(
    readonly problem: PdfProblem,
    /** The file that caused it, when there are several. */
    readonly file?: string,
  ) {
    super(problem)
  }
}

/** A page of the original file, with the quarter turns clockwise that were added to it. */
export interface PageChoice {
  index: number
  turn: number
}

/** Something placed on a page. The position is a fraction of the page as it was shown. */
export interface StampPlace {
  id: number
  /** The page in the original file. */
  page: number
  /** The added quarter turns of the page when this was placed. */
  turn: number
  x: number
  y: number
}

/** In points. */
export const TEXT_SIZES = { min: 4, max: 200 }

export interface TextStamp extends StampPlace {
  kind: 'text'
  text: string
  /** In points. */
  size: number
}

export interface SignatureStamp extends StampPlace {
  kind: 'signature'
  /** A PNG as a data address. */
  image: string
  /** A fraction of the page width. */
  width: number
  /** Height divided by width. */
  ratio: number
}

export type Stamp = TextStamp | SignatureStamp

/** Covers a part of a page that has to disappear. The size is a fraction of the page. */
export interface BlackBox extends StampPlace {
  kind: 'box'
  width: number
  height: number
}

/** Saving a stamp and a box are different things, so what saves stamps doesn't accept a box. */
export type Placed = Stamp | BlackBox
export const isBox = (placed: Placed): placed is BlackBox => placed.kind === 'box'

/** Shared with the preview of a stamp, so the saved text ends up in the same place. */
export const LINE_HEIGHT = 1.2
/** Where letters stand in a line of Helvetica or Arial, from the top, in font sizes. */
const BASELINE = 0.9465

const PDF_TYPE = 'application/pdf'
/** Images are shown at 96 pixels per inch, and a PDF has 72 points per inch. */
const POINTS_PER_PIXEL = 72 / 96
export const MAX_PAGE_SIDE = 14_400

const PICTURES = new Set([...JPG_ENDINGS, 'png', 'heic', 'heif', 'tif', 'tiff'])
export const isPdf = (name: string) => extensionOf(name) === 'pdf'
export const fitsInPdf = (name: string) => isPdf(name) || PICTURES.has(extensionOf(name))

/** Loaded only when needed, because it is large. */
export const loadLibrary = () => import('pdf-lib')
export type Library = Awaited<ReturnType<typeof loadLibrary>>

export const toFile = async (doc: PDFDocument, name: string) => {
  const bytes = (await doc.save({ updateFieldAppearances: false })) as Uint8Array<ArrayBuffer>
  return new File([bytes], name, { type: PDF_TYPE })
}

/** Copies what is written inside this object. What it refers to stays shared. */
function copyDirect(lib: Library, object: PDFObject): PDFObject {
  if (object instanceof lib.PDFArray) {
    const copy = object.clone()
    for (const [index, value] of copy.asArray().entries()) copy.set(index, copyDirect(lib, value))
    return copy
  }
  if (!(object instanceof lib.PDFDict)) return object
  const isGroup = object instanceof lib.PDFPageTree
  const copy = isGroup ? lib.PDFPageTree.fromMapWithContext(object.asMap(), object.context) : object.clone()
  for (const [key, value] of copy.entries()) copy.set(key, copyDirect(lib, value))
  return copy
}

/** A copy of a page in this group. Text added to one of them can't end up on the other. */
function copyPage(lib: Library, page: PDFPageLeaf, group: PDFRef) {
  const copy = copyDirect(lib, page) as PDFPageLeaf
  // Read from the original, because the copy may be in another group.
  keepInherited(lib, copy)
  for (const key of [lib.PDFName.Contents, lib.PDFName.Annots]) {
    const list = copy.lookup(key)
    if (list instanceof lib.PDFArray) copy.set(key, copyDirect(lib, list))
  }
  copy.setParent(group)
  return copy
}

/** A file can list the same page, or group of pages, more than once. Gives each its own copy. */
function separatePages(lib: Library, { context, catalog }: PDFDocument) {
  const seen = new Set<PDFRef>()
  const visit = (group: PDFPageTree, groupRef: PDFRef, path: PDFRef[]) => {
    const kids = group.Kids()
    for (const [index, listed] of kids.asArray().entries()) {
      const node = context.lookup(listed)
      const isGroup = node instanceof lib.PDFPageTree
      if (!(listed instanceof lib.PDFRef) || !(isGroup || node instanceof lib.PDFPageLeaf)) continue
      if (path.includes(listed)) throw new PdfError('damaged')
      let own = { node, ref: listed }
      if (seen.has(listed)) {
        const copy = isGroup ? (copyDirect(lib, node) as PDFPageTree) : copyPage(lib, node, groupRef)
        own = { node: copy, ref: context.register(copy) }
        copy.set(lib.PDFName.Parent, groupRef)
        kids.set(index, own.ref)
      }
      seen.add(listed)
      if (own.node instanceof lib.PDFPageTree) visit(own.node, own.ref, [...path, listed])
    }
  }
  const root = catalog.get(lib.PDFName.of('Pages')) as PDFRef
  visit(catalog.Pages(), root, [root])
}

export async function openPdf(lib: Library, file: Blob): Promise<PDFDocument> {
  // Outside the try, because failing to read a file is another problem than a damaged one.
  const bytes = await file.arrayBuffer()
  let doc: PDFDocument
  try {
    doc = await lib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
    // Before the first `getPages`, because the library remembers that list.
    if (!doc.isEncrypted) separatePages(lib, doc)
    if (!doc.isEncrypted && !doc.getPages().length) throw new PdfError('damaged')
  } catch {
    throw new PdfError('damaged')
  }
  if (doc.isEncrypted) throw new PdfError('password')
  return doc
}

/** The number of pages the file says it has. The library leaves out pages that it can't read. */
function statedPageCount(lib: Library, doc: PDFDocument) {
  const count = doc.catalog.Pages().lookup(lib.PDFName.of('Count'))
  return count instanceof lib.PDFNumber ? count.asNumber() : 0
}

/**
 * The library keeps an object that it can't read as it was. That is only safe when nothing in the
 * file moves or disappears, because the numbers of other objects in it are not followed.
 */
function assertReadable(lib: Library, objects: Iterable<PDFObject | undefined>) {
  for (const object of objects) {
    if (object instanceof lib.PDFInvalidObject && namedIn(lib, object).length) throw new PdfError('unreadable')
  }
}

/** Whether it has a digital signature. */
export function isSigned(lib: Library, { context }: PDFDocument) {
  const range = lib.PDFName.of('ByteRange')
  return context.enumerateIndirectObjects().some(([, object]) => object instanceof lib.PDFDict && object.has(range))
}

/** Fails when the file can't be edited. Tells how many pages can be saved, whether it has a digital signature, and its hidden details. */
export async function checkPdf(file: Blob): Promise<{ signed: boolean; count: number; details: PdfDetails }> {
  const lib = await loadLibrary()
  const doc = await openPdf(lib, file)
  return { signed: isSigned(lib, doc), count: doc.getPageCount(), details: detailsOf(lib, doc) }
}

// --- Combining -----------------------------------------------------------

/**
 * Adds all pages of another document. Copying by reference, instead of with `copyPages`,
 * keeps links between the pages working.
 */
export function appendPages(lib: Library, target: PDFDocument, source: PDFDocument) {
  linkDirectly(lib, source)
  const copier = lib.PDFObjectCopier.for(source.context, target.context)
  for (const { ref } of source.getPages()) {
    const copy = copier.copy(ref)
    const node = target.context.lookup(copy) as PDFPage['node']
    target.addPage(lib.PDFPage.of(node, copy, target))
  }
  addLayers(lib, target, source, copier.copy)
  const attachments = attachmentsIn(lib, source).map((attachment) => ({ ...attachment, file: copier.copy(attachment.file) }))
  assertReadable(lib, target.context.enumerateIndirectObjects().map(([, object]) => object))
  return { source, copier, attachments }
}

type Appended = ReturnType<typeof appendPages>

function languageOf(lib: Library, { catalog }: PDFDocument) {
  const language = catalog.lookup(lib.PDFName.of('Lang'))
  return language instanceof lib.PDFString || language instanceof lib.PDFHexString ? language.decodeText() : ''
}

/** The structure of several files can't be put together here, so only the one of a single PDF is kept. */
function copyForScreenReaders(lib: Library, target: PDFDocument, pdfs: Appended[]) {
  const languages = new Set(pdfs.map(({ source }) => languageOf(lib, source)))
  const [language] = languages
  if (language && languages.size === 1) target.catalog.set(lib.PDFName.of('Lang'), lib.PDFString.of(language))
  const [only, ...others] = pdfs
  if (!only || others.length) return
  for (const key of ['StructTreeRoot', 'MarkInfo'].map((name) => lib.PDFName.of(name))) {
    const value = only.source.catalog.get(key)
    if (value) target.catalog.set(key, only.copier.copy(value))
  }
}

/** In points. */
const A4 = { short: 595.28, long: 841.89 }

/** The page for a picture that isn't a scan: A4, or as large as the picture is on a screen. */
export type PageSize = 'a4' | 'image'

/** The size of a picture in points, and of its page. */
function measure(image: { width: number; height: number }, pageSize: PageSize, density: Density | null) {
  const [perPixel, perRow] = density ? [72 / density.across, 72 / density.down] : [POINTS_PER_PIXEL, POINTS_PER_PIXEL]
  const real = { width: image.width * perPixel, height: image.height * perRow }
  const isWide = real.width > real.height
  const isA4 = !density && pageSize === 'a4'
  const sheet = isA4 ? { width: isWide ? A4.long : A4.short, height: isWide ? A4.short : A4.long } : null
  const most = sheet ?? { width: MAX_PAGE_SIDE, height: MAX_PAGE_SIDE }
  const scale = Math.min(1, most.width / real.width, most.height / real.height)
  const size = { width: real.width * scale, height: real.height * scale }
  return { size, page: sheet ?? size }
}

/** A PDF says nothing about the colors of a picture, so it gets ordinary ones. */
const fromHeic = (file: Blob) =>
  heicToJpeg({ file, isPlain: true }).catch((error: unknown) => {
    throw error instanceof HeicError ? new PdfError('image') : error
  })

/** Every page of a scan. The file tells how large they are on paper. */
async function appendTiff(lib: Library, target: PDFDocument, file: Blob, pageSize: PageSize, turn = 0, signal?: AbortSignal) {
  for (let page = 0, count = 1; page < count; page++) {
    signal?.throwIfAborted()
    const read = await readTiff({ file, page }).catch((error: unknown) => {
      throw error instanceof TiffError ? new PdfError('image') : error
    })
    count = read.count
    await appendImage(lib, target, read.blob, pageSize, turn, read.density)
  }
}

export async function appendImage(lib: Library, target: PDFDocument, file: Blob, pageSize: PageSize, turn = 0, density?: Density | null) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  // The contents decide, because names are sometimes wrong.
  const image = await (isPng(bytes) ? target.embedPng(bytes) : target.embedJpg(withoutDetails(bytes))).catch(() => {
    throw new PdfError('image')
  })
  const { size, page: sheet } = measure(image, pageSize, density ?? densityOf(bytes))
  const page = target.addPage([sheet.width, sheet.height])
  page.drawImage(image, { ...size, x: (sheet.width - size.width) / 2, y: (sheet.height - size.height) / 2 })
  page.setRotation(lib.degrees(quarterTurns(imageTurn(bytes) + turn) * 90))
}

/** `turn` is in added quarter turns clockwise. */
export interface Turned<T> {
  item: T
  turn: number
}

export interface PdfSource {
  name: string
  /** Added quarter turns clockwise. Only for a picture. */
  turn?: number
  read(signal?: AbortSignal): Promise<Blob>
}

/** A damaged PDF, of which only some pages can be read. */
export interface MissingPages {
  name: string
  readable: number
  total: number
}

export interface CombineOptions {
  /** For pictures that don't tell how large they are on paper. */
  pageSize?: PageSize
  signal?: AbortSignal
  onProgress?(progress: { name: string; files: number }): void
  /** Decides whether to continue without the missing pages. */
  acceptsMissing?(missing: MissingPages): Promise<boolean>
  /** Gets the names of the files inside the PDFs, which are in the new PDF too. */
  onAttachments?(names: string[]): void
}

export async function openComplete(lib: Library, file: Blob, name: string, { acceptsMissing }: CombineOptions) {
  const doc = await openPdf(lib, file)
  const readable = doc.getPageCount()
  const total = statedPageCount(lib, doc)
  if (total > readable && !(await acceptsMissing?.({ name, readable, total }))) throw new PdfError('damaged')
  return doc
}

/** Puts PDFs and images after each other. Every image becomes a page. */
export async function combine(
  sources: PdfSource[],
  name: string,
  options: CombineOptions = {},
): Promise<File> {
  const { signal, onProgress, pageSize = 'a4' } = options
  const lib = await loadLibrary()
  const target = await lib.PDFDocument.create()
  target.setTitle(splitName(name).base)
  const pdfs: Appended[] = []
  for (const [files, source] of sources.entries()) {
    signal?.throwIfAborted()
    onProgress?.({ name: source.name, files })
    try {
      const file = await source.read(signal)
      if (isPdf(source.name)) {
        const doc = await openComplete(lib, file, source.name, options)
        await drawAnswers(lib, doc)
        pdfs.push(appendPages(lib, target, doc))
      } else if (isTiff(source.name)) await appendTiff(lib, target, file, pageSize, source.turn, signal)
      else await appendImage(lib, target, isHeic(source.name) ? await fromHeic(file) : file, pageSize, source.turn)
    } catch (error) {
      throw error instanceof PdfError ? new PdfError(error.problem, source.name) : error
    }
  }
  signal?.throwIfAborted()
  copyForScreenReaders(lib, target, pdfs)
  const attached = listAttachments(lib, target, pdfs.flatMap(({ attachments }) => attachments))
  if (attached.length) options.onAttachments?.(attached)
  return toFile(target, name)
}

// --- Changing pages ------------------------------------------------------

/** Removes everything that nothing refers to any more, so deleted pages are really gone. */
export function dropUnused(lib: Library, context: PDFContext, mustBeSure = true) {
  const used = reachable(lib, context, Object.values(context.trailerInfo))
  if (mustBeSure) assertReadable(lib, [...used].map((ref) => context.lookup(ref)))
  for (const [ref] of context.enumerateIndirectObjects()) if (!used.has(ref)) context.delete(ref)
}

/** Pages can inherit their size and fonts from a group, which they lose when they move. */
export function keepInherited(lib: Library, node: PDFPageLeaf) {
  for (const entry of lib.PDFPageLeaf.InheritableEntries) {
    const key = lib.PDFName.of(entry)
    const value = node.getInheritableAttribute(key)
    if (value) node.set(key, value)
  }
}

const notesOf = ({ node }: PDFPage) => node.Annots()?.asArray() ?? []

/** Deletes the pages, and everything in the file that belongs to them, so nothing can lead to their contents. */
export function erasePages(lib: Library, doc: PDFDocument, all: PDFPage[], kept: Set<number>) {
  const pages = all.filter((_, index) => !kept.has(index))
  const staying = all.filter((_, index) => kept.has(index))
  const stayingNotes = new Set(staying.flatMap(notesOf))
  const removed: Removed = {
    pages: new Set(pages.map(({ ref }) => ref)),
    positions: new Set([...all.keys()].filter((index) => !kept.has(index))),
    notes: new Set(pages.flatMap(notesOf).filter((note) => !stayingNotes.has(note))),
  }
  removePlaces(lib, doc, removed, staying)
  removeFields(lib, doc, removed, stayingNotes)
  removeStructure(lib, doc, removed)
  for (const object of [...removed.notes, ...removed.pages]) {
    if (object instanceof lib.PDFRef) doc.context.delete(object)
  }
  for (const page of staying) claimNotes(lib, page)
  dropUnused(lib, doc.context)
}

/** Notes that were on several pages can name a page that is gone. */
function claimNotes(lib: Library, page: PDFPage) {
  const key = lib.PDFName.of('P')
  for (const note of notesOf(page)) {
    const dict = page.doc.context.lookup(note)
    if (dict instanceof lib.PDFDict && dict.has(key)) dict.set(key, page.ref)
  }
}

function arrangePages(lib: Library, doc: PDFDocument, choices: PageChoice[]) {
  const pages = doc.getPages()
  const isSameOrder =
    choices.length === pages.length && choices.every(({ index }, position) => index === position)
  if (isSameOrder) return
  for (const page of pages) keepInherited(lib, page.node)
  for (let index = pages.length - 1; index >= 0; index--) doc.removePage(index)
  for (const { index } of choices) doc.addPage(pages[index]!)

  moveLabels(lib, doc, choices.map(({ index }) => index))
  const kept = new Set(choices.map(({ index }) => index))
  if (kept.size < pages.length) erasePages(lib, doc, pages, kept)
}

function countPages(lib: Library, doc: PDFDocument) {
  let count = 0
  doc.catalog.Pages().traverse((node) => {
    if (node instanceof lib.PDFPageLeaf) count++
  })
  return count
}

/** A whole number of quarter turns, from 0 to 3. */
export const quarterTurns = (turns: number) => ((Math.round(turns) % 4) + 4) % 4

interface Frame {
  /** The size of the page as it is shown, in points. */
  width: number
  height: number
  /** How far things are turned to stand upright on the shown page, in degrees. */
  angle: number
  /** From points right of and below the top left corner, to a position in the PDF. */
  place(right: number, down: number): { x: number; y: number }
}

/** The corners can be in any order. */
const edgesOf = ({ x, y, width, height }: ReturnType<PDFPage['getCropBox']>) => ({
  left: Math.min(x, x + width),
  bottom: Math.min(y, y + height),
  right: Math.max(x, x + width),
  top: Math.max(y, y + height),
})

/** The part of the page that is shown. A crop box can be larger than the page itself. */
export function shownBox(page: PDFPage) {
  const [crop, media] = [edgesOf(page.getCropBox()), edgesOf(page.getMediaBox())]
  const left = Math.max(crop.left, media.left)
  const bottom = Math.max(crop.bottom, media.bottom)
  const [width, height] = [Math.min(crop.right, media.right) - left, Math.min(crop.top, media.top) - bottom]
  if (width > 0 && height > 0) return { x: left, y: bottom, width, height }
  return { x: media.left, y: media.bottom, width: media.right - media.left, height: media.top - media.bottom }
}

/** Large drawings can count in units of more than one point. */
export function unitOf(lib: Library, { node }: PDFPage) {
  const unit = node.lookup(lib.PDFName.of('UserUnit'))
  return unit instanceof lib.PDFNumber && unit.asNumber() > 0 ? unit.asNumber() : 1
}

export function frameOf(page: PDFPage, turn: number): Frame {
  const { x, y, width, height } = shownBox(page)
  const turns = quarterTurns(page.getRotation().angle / 90 + turn)
  const places: Frame['place'][] = [
    (right, down) => ({ x: x + right, y: y + height - down }),
    (right, down) => ({ x: x + down, y: y + right }),
    (right, down) => ({ x: x + width - right, y: y + down }),
    (right, down) => ({ x: x + width - down, y: y + height - right }),
  ]
  const onItsSide = turns % 2 === 1
  return {
    width: onItsSide ? height : width,
    height: onItsSide ? width : height,
    angle: turns * 90,
    place: places[turns]!,
  }
}

/** Splits text the way it is drawn. The font has no tabs. */
const linesOf = (text: string) => text.replace(/\t/g, '    ').split(/\r\n?|\n/)

function canDraw(font: PDFFont, text: string) {
  try {
    font.encodeText(text)
    return true
  } catch {
    return false
  }
}

/** Whether a line has letters that the built-in font of a PDF doesn't have. That line is saved as a picture. */
export async function needsPicture(text: string): Promise<boolean> {
  const lib = await loadLibrary()
  const font = await (await lib.PDFDocument.create()).embedFont(lib.StandardFonts.Helvetica)
  return linesOf(text).some((line) => !canDraw(font, line))
}

/** Gives the picture of a line. The same line on many pages is only in the file once. */
function linePictures(doc: PDFDocument) {
  const made = new Map<string, Promise<{ line: TextPicture; image: PDFImage } | null>>()
  const make = async (text: string, size: number) => {
    const line = pictureOfLine(text, size)
    return line && { line, image: await doc.embedPng(line.image) }
  }
  return (text: string, size: number) => {
    const key = `${size} ${text}`
    if (!made.has(key)) made.set(key, make(text, size))
    return made.get(key)!
  }
}

async function drawText(lib: Library, page: PDFPage, stamp: TextStamp, font: PDFFont, pictureOf: ReturnType<typeof linePictures>) {
  const frame = frameOf(page, stamp.turn)
  const rotate = lib.degrees(frame.angle)
  const unit = unitOf(lib, page)
  const size = stamp.size / unit
  for (const [index, line] of linesOf(stamp.text).entries()) {
    const right = stamp.x * frame.width
    const down = stamp.y * frame.height + (index * LINE_HEIGHT + BASELINE) * size
    if (canDraw(font, line)) {
      page.drawText(line, { ...frame.place(right, down), size, font, rotate })
      continue
    }
    const picture = await pictureOf(line, stamp.size)
    if (!picture) continue
    const { left, up, width, height } = picture.line
    const corner = frame.place(right + left / unit, down + (height - up) / unit)
    page.drawImage(picture.image, { ...corner, width: width / unit, height: height / unit, rotate })
  }
}

async function drawSignature(lib: Library, page: PDFPage, stamp: SignatureStamp) {
  const frame = frameOf(page, stamp.turn)
  const width = stamp.width * frame.width
  const height = width * stamp.ratio
  const corner = frame.place(stamp.x * frame.width, stamp.y * frame.height + height)
  const image = await page.doc.embedPng(stamp.image)
  page.drawImage(image, { ...corner, width, height, rotate: lib.degrees(frame.angle) })
}

async function drawStamps(lib: Library, doc: PDFDocument, stamps: Stamp[]) {
  if (!stamps.length) return
  const pages = doc.getPages()
  const font = await doc.embedFont(lib.StandardFonts.Helvetica)
  const pictureOf = linePictures(doc)
  for (const stamp of stamps) {
    const page = pages[stamp.page]!
    if (stamp.kind === 'text') await drawText(lib, page, stamp, font, pictureOf)
    else await drawSignature(lib, page, stamp)
  }
}

async function changedDocument(lib: Library, file: Blob, choices: PageChoice[], stamps: Stamp[]) {
  const doc = await openPdf(lib, file)
  const pages = doc.getPages()
  const chosen = new Set(choices.map(({ index }) => index))
  await drawStamps(lib, doc, stamps.filter(({ page }) => chosen.has(page)))
  // Writes the font and images into the document, so they count as used.
  await doc.flush()
  for (const { index, turn } of choices) {
    const page = pages[index]!
    page.setRotation(lib.degrees(quarterTurns(page.getRotation().angle / 90 + turn) * 90))
  }
  arrangePages(lib, doc, choices)
  // A last check, so a problem in the file can't cost pages without a message.
  if (countPages(lib, doc) !== choices.length) throw new PdfError('damaged')
  return doc
}

/** Saves a PDF with these pages in this order. Bookmarks and forms stay. */
export async function changePages(
  file: Blob,
  name: string,
  choices: PageChoice[],
  stamps: Stamp[] = [],
  withoutDetails = false,
): Promise<File> {
  const lib = await loadLibrary()
  const doc = await changedDocument(lib, file, choices, stamps)
  if (withoutDetails) removeDetails(lib, doc)
  // Also without deleted pages: a PDF can hold earlier contents that were replaced.
  dropUnused(lib, doc.context, withoutDetails)
  return toFile(doc, name)
}

/**
 * Makes a new PDF with only these pages. Changes a copy of the original instead of filling an empty
 * PDF, because then the structure for screen readers, the links and the form stay.
 */
export async function extractPages(
  file: Blob,
  name: string,
  choices: PageChoice[],
  stamps: Stamp[] = [],
): Promise<File> {
  const lib = await loadLibrary()
  const doc = await changedDocument(lib, file, choices, stamps)
  keepOnlyPages(lib, doc, splitName(name).base)
  dropUnused(lib, doc.context)
  return toFile(doc, name)
}

// --- Choosing pages ------------------------------------------------------

/** Reads "1-3, 5" as positions starting at 0, or returns null when it isn't valid. */
export function parsePages(text: string, count: number): number[] | null {
  const positions = new Set<number>()
  for (const part of text.split(/[,;]/)) {
    const match = /^\s*(\d+)\s*(?:[-\u2013]\s*(\d+)\s*)?$/.exec(part)
    if (!match) return null
    const first = Number(match[1])
    const last = Number(match[2] ?? first)
    if (first < 1 || last > count || first > last) return null
    for (let page = first; page <= last; page++) positions.add(page - 1)
  }
  return [...positions]
}

/** Writes positions starting at 0 as "1-3, 5". */
export function formatPages(positions: number[]): string {
  const ranges: [number, number][] = []
  for (const position of positions.toSorted((a, b) => a - b)) {
    const range = ranges.at(-1)
    if (range && position === range[1] + 1) range[1] = position
    else ranges.push([position, position])
  }
  return ranges.map(([from, to]) => (from === to ? `${from + 1}` : `${from + 1}-${to + 1}`)).join(', ')
}

/** Moves the matching items together, to just before the item that is now at `position`. */
export function moveItems<T>(items: T[], isMoving: (item: T) => boolean, position: number): T[] {
  const staying = (item: T) => !isMoving(item)
  return [
    ...items.slice(0, position).filter(staying),
    ...items.filter(isMoving),
    ...items.slice(position).filter(staying),
  ]
}
