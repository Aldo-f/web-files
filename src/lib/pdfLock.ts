import type { PDFDict, PDFDocument } from '@cantoo/pdf-lib'
import { md5 } from 'hash-wasm'
import { PdfError } from './pdf'

/** Loaded only for this, because `pdf-lib` itself can't read or make a PDF with a password. */
const loadLibrary = () => import('@cantoo/pdf-lib')
type Library = Awaited<ReturnType<typeof loadLibrary>>

/** What the author allows someone without the owner password, as the bits in the file. */
const ALLOWS = { printing: 4, changing: 8, copying: 16, notes: 32, forms: 256, readingAloud: 512, arranging: 1024, sharpPrinting: 2048 }
const EVERYTHING = Object.values(ALLOWS).reduce((sum, right) => sum | right, 0)
type Rights = number

export interface PdfLock {
  /** Without this the file doesn't open at all. */
  asksToOpen: boolean
  /** The author doesn't allow changes without the owner password. */
  isRestricted: boolean
  /** Something else, such as copying or printing, can also be limited. */
  hasLimits: boolean
  rights: Rights
}

/** How a PDF was opened, to protect the changed file in the same way. */
export interface PdfKey {
  password: string
  isOwner: boolean
  /** Whether the file may lose its password, and with it all limits. */
  mayRemove: boolean
  lock: PdfLock
}

export interface UnlockedPdf {
  /** Without a password. Only for in memory. */
  file: File
  key: PdfKey
}

export type LockProblem = 'wrong' | 'notOwner'

export class PdfLockError extends Error {
  constructor(readonly problem: LockProblem) {
    super(problem)
  }
}

const isWrongPassword = (error: unknown) => error instanceof Error && /password/i.test(error.message)

/** Returns null when the password is wrong. */
async function open(lib: Library, bytes: Uint8Array, password: string): Promise<PDFDocument | null> {
  try {
    return await lib.PDFDocument.load(bytes, { password, updateMetadata: false })
  } catch (error) {
    if (isWrongPassword(error)) return null
    throw new PdfError('damaged')
  }
}

/** Reads the file as it is, with everything in it still unreadable. */
async function openLocked(lib: Library, bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await lib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
  } catch {
    throw new PdfError('damaged')
  }
}

/** The part of the file that says how it is protected, or null for a PDF without protection. */
function protectionOf(lib: Library, { context }: PDFDocument): PDFDict | null {
  const found = context.lookup(context.trailerInfo.Encrypt)
  return found instanceof lib.PDFDict ? found : null
}

const numberIn = (lib: Library, dict: PDFDict, name: string) => dict.lookupMaybe(lib.PDFName.of(name), lib.PDFNumber)?.asNumber()

async function readLock(lib: Library, bytes: Uint8Array, protection: PDFDict): Promise<PdfLock> {
  const rights = numberIn(lib, protection, 'P') ?? 0
  return { asksToOpen: !(await open(lib, bytes, '')), isRestricted: !(rights & ALLOWS.changing), hasLimits: (rights & EVERYTHING) !== EVERYTHING, rights }
}

export async function findLock(file: Blob): Promise<PdfLock | null> {
  const lib = await loadLibrary()
  const bytes = new Uint8Array(await file.arrayBuffer())
  const protection = protectionOf(lib, await openLocked(lib, bytes))
  return protection && readLock(lib, bytes, protection)
}

// --- The owner password --------------------------------------------------

/** Added to short passwords, as the PDF standard says. */
const PADDING = Uint8Array.from(
  '28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a'.match(/../g)!.map((byte) => parseInt(byte, 16)),
)
const KEY_ROUNDS = 50
const CIPHER_ROUNDS = 20
/** From this version on, a file has a hash of the owner password itself. */
const HASHED_OWNER = 5

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((byte) => parseInt(byte, 16)))

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const state = Uint8Array.from({ length: 256 }, (_, index) => index)
  const swap = (a: number, b: number) => ([state[a], state[b]] = [state[b]!, state[a]!])
  for (let i = 0, j = 0; i < 256; i++) swap(i, (j = (j + state[i]! + key[i % key.length]!) & 255))
  let [i, j] = [0, 0]
  return data.map((byte) => {
    i = (i + 1) & 255
    j = (j + state[i]!) & 255
    swap(i, j)
    return byte ^ state[(state[i]! + state[j]!) & 255]!
  })
}

const stringIn = (lib: Library, dict: PDFDict, name: string) => {
  const found = dict.lookup(lib.PDFName.of(name))
  return found instanceof lib.PDFString || found instanceof lib.PDFHexString ? found.asBytes() : new Uint8Array()
}

/** In an older file the owner password only hides the password to open it. This finds that one. */
async function openingPassword(lib: Library, protection: PDFDict, owner: string): Promise<string> {
  const revision = numberIn(lib, protection, 'R') ?? 2
  const size = revision < 3 ? 5 : (numberIn(lib, protection, 'Length') ?? (numberIn(lib, protection, 'V') === 4 ? 128 : 40)) / 8
  const typed = Uint8Array.from(owner, (letter) => letter.charCodeAt(0))
  let hash = fromHex(await md5(Uint8Array.from([...typed, ...PADDING].slice(0, PADDING.length))))
  if (revision >= 3) for (let round = 0; round < KEY_ROUNDS; round++) hash = fromHex(await md5(hash.subarray(0, size)))
  const key = hash.subarray(0, size)
  let hidden = stringIn(lib, protection, 'O').slice(0, PADDING.length)
  for (let round = revision < 3 ? 0 : CIPHER_ROUNDS - 1; round >= 0; round--) hidden = rc4(key.map((byte) => byte ^ round), hidden) as typeof hidden
  const end = [...hidden.keys(), hidden.length].find((index) => hidden.subarray(index).every((byte, place) => byte === PADDING[place]))
  return String.fromCharCode(...hidden.subarray(0, end))
}

const joined = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]))
const digest = async (bits: number, data: Uint8Array) => new Uint8Array(await crypto.subtle.digest(`SHA-${bits}`, data as BufferSource))

const LONGEST_PASSWORD = 127
const LEAST_ROUNDS = 64
const COPIES = 64
const BLOCK = 16

/** "Algorithm 2.B" of the PDF 2.0 standard. Slow on purpose, so guessing passwords takes long. */
async function slowHash(password: Uint8Array, salt: Uint8Array, opening: Uint8Array): Promise<Uint8Array> {
  let key = await digest(256, joined(password, salt, opening))
  for (let round = 0, last = 0; round < LEAST_ROUNDS || last > round - LEAST_ROUNDS / 2; round++) {
    const part = joined(password, key, opening)
    const data = joined(...Array.from({ length: COPIES }, () => part))
    const cipher = await crypto.subtle.importKey('raw', key.slice(0, BLOCK), 'AES-CBC', false, ['encrypt'])
    const made = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: key.slice(BLOCK, 2 * BLOCK) }, cipher, data as BufferSource)
    // The browser adds a block at the end, which the standard doesn't have.
    const block = new Uint8Array(made, 0, data.length)
    const choice = block.subarray(0, BLOCK).reduce((sum, byte) => sum + byte, 0) % 3
    key = await digest([256, 384, 512][choice]!, block)
    last = block.at(-1)!
  }
  return key.subarray(0, 32)
}

const isSame = (one: Uint8Array, other: Uint8Array) => one.length === other.length && one.every((byte, index) => byte === other[index])

/** The library doesn't tell which of the two passwords it was. */
async function isOwnerPassword(lib: Library, bytes: Uint8Array, protection: PDFDict, password: string): Promise<boolean> {
  if (!password) return false
  if ((numberIn(lib, protection, 'V') ?? 0) < HASHED_OWNER) return !!(await open(lib, bytes, await openingPassword(lib, protection, password)))
  const typed = new TextEncoder().encode(password).subarray(0, LONGEST_PASSWORD)
  const owner = stringIn(lib, protection, 'O')
  const [salt, opening] = [owner.subarray(32, 40), stringIn(lib, protection, 'U').subarray(0, 48)]
  const isSlow = numberIn(lib, protection, 'R') === 6
  return isSame(await (isSlow ? slowHash(typed, salt, opening) : digest(256, joined(typed, salt, opening))), owner.subarray(0, 32))
}

// --- Opening and protecting ----------------------------------------------

/**
 * The list of objects in the file isn't encrypted, but the library decrypts it all the same. It
 * then keeps the broken list, which still says that the file is protected, and misses the title.
 */
function dropProtection(lib: Library, { context }: PDFDocument, locked: PDFDocument) {
  const [type, list] = [lib.PDFName.of('Type'), lib.PDFName.of('XRef')]
  for (const [ref, object] of locked.context.enumerateIndirectObjects()) {
    if (object instanceof lib.PDFStream && object.dict.get(type) === list) context.delete(ref)
  }
  const { Info, ID, Encrypt } = locked.context.trailerInfo
  if (Encrypt instanceof lib.PDFRef) context.delete(Encrypt)
  Object.assign(context.trailerInfo, { Info, ID })
}

const toFile = async (doc: PDFDocument, name: string) => {
  const bytes = (await doc.save({ updateFieldAppearances: false, addDefaultPage: false })) as Uint8Array<ArrayBuffer>
  return new File([bytes], name, { type: 'application/pdf' })
}

/**
 * Makes a copy without a password, to work with. Fails when the password doesn't give the right to
 * change the file, or with `toRemove` to take away the protection.
 */
export async function unlockPdf(file: File, password: string, toRemove = false): Promise<UnlockedPdf> {
  const lib = await loadLibrary()
  const bytes = new Uint8Array(await file.arrayBuffer())
  const locked = await openLocked(lib, bytes)
  const protection = protectionOf(lib, locked)
  if (!protection) throw new PdfError('damaged')
  const doc = await open(lib, bytes, password)
  if (!doc) throw new PdfLockError('wrong')
  const [lock, isOwner] = await Promise.all([readLock(lib, bytes, protection), isOwnerPassword(lib, bytes, protection, password)])
  const mayRemove = isOwner || !lock.hasLimits
  if (toRemove ? !mayRemove : lock.isRestricted && !isOwner) throw new PdfLockError('notOwner')
  dropProtection(lib, doc, locked)
  return { file: await toFile(doc, file.name), key: { password, isOwner, mayRemove, lock } }
}

const randomPassword = () => [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

function permissionsFrom(rights: Rights) {
  const may = (right: number) => !!(rights & right)
  return {
    printing: may(ALLOWS.printing) && (may(ALLOWS.sharpPrinting) ? ('highResolution' as const) : ('lowResolution' as const)),
    modifying: may(ALLOWS.changing),
    copying: may(ALLOWS.copying),
    annotating: may(ALLOWS.notes),
    fillingForms: may(ALLOWS.forms),
    contentAccessibility: may(ALLOWS.readingAloud),
    documentAssembly: may(ALLOWS.arranging),
  }
}

/** Protects with AES-256. The same password opens it and may change everything. */
export async function protectPdf(file: File, password: string): Promise<File> {
  return protect(file, { userPassword: password, ownerPassword: password }, EVERYTHING)
}

/** Protects a changed file as the original was. */
export function protectAgain(file: File, { password, isOwner, lock }: PdfKey): Promise<File> {
  // Someone who doesn't know the owner password can't give it back either, but the limits have to stay.
  const ownerPassword = isOwner ? password : randomPassword()
  return protect(file, { ownerPassword, ...(lock.asksToOpen && { userPassword: password }) }, lock.rights)
}

/**
 * A file for archives (PDF/A) may not have a password, and the library then refuses. The note
 * that says so is in the hidden details, next to the title that is also kept elsewhere.
 */
function dropArchiveNote(lib: Library, { catalog, context }: PDFDocument) {
  const key = lib.PDFName.of('Metadata')
  const note = context.lookup(catalog.get(key))
  if (!(note instanceof lib.PDFRawStream)) return
  if (!new TextDecoder().decode(lib.decodePDFRawStream(note).decode()).includes('pdfaid')) return
  const ref = catalog.get(key)
  if (ref instanceof lib.PDFRef) context.delete(ref)
  catalog.delete(key)
}

async function protect(file: File, passwords: { userPassword?: string; ownerPassword: string }, rights: Rights) {
  const lib = await loadLibrary()
  const doc = await lib.PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })
  dropArchiveNote(lib, doc)
  doc.encrypt({ ...passwords, permissions: permissionsFrom(rights) })
  return toFile(doc, file.name)
}
