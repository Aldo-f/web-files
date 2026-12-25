import { isPng, withoutDetails } from './imageHead'
import { newDetails, withDetails } from './photoDetails'
import { isJpgName } from './preview'

/** What a picture tells apart from the picture itself. */
export interface PictureDetails {
  hasLocation: boolean
  /** In degrees, or null when only another program can read where it was. */
  location: { latitude: number; longitude: number } | null
  taken: Date | null
  camera: string
}

/** By the name, to know whether to offer it. */
export const canRemoveDetails = (name: string) => isJpgName(name) || /\.(png|webp)$/i.test(name)

/** The format of the picture isn't one of which the details can be removed. */
export class NoPictureError extends Error {}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const latin = new TextDecoder('latin1')
const nameAt = (bytes: Uint8Array, start: number, length = 4) => latin.decode(bytes.subarray(start, start + length))

const isJpg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8
const isWebp = (bytes: Uint8Array) => nameAt(bytes, 0) === 'RIFF' && nameAt(bytes, 8) === 'WEBP'

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  parts.reduce((at, part) => (result.set(part, at), at + part.length), 0)
  return result
}

// --- Parts of a file -----------------------------------------------------

interface Chunk {
  name: string
  /** With its name and length. */
  whole: Uint8Array
  contents: Uint8Array
}

function* pngChunks(bytes: Uint8Array): Generator<Chunk> {
  const view = viewOf(bytes)
  for (let start = 8; start + 12 <= bytes.length; ) {
    const end = start + 12 + view.getUint32(start)
    const name = nameAt(bytes, start + 4)
    if (end > bytes.length) return
    yield { name, whole: bytes.subarray(start, end), contents: bytes.subarray(start + 8, end - 4) }
    // Anything after this doesn't belong to the picture.
    if (name === 'IEND') return
    start = end
  }
}

function* webpChunks(bytes: Uint8Array): Generator<Chunk> {
  const view = viewOf(bytes)
  const last = Math.min(bytes.length, 8 + view.getUint32(4, true))
  for (let start = 12; start + 8 <= last; ) {
    const size = view.getUint32(start + 4, true)
    if (start + 8 + size > bytes.length) return
    const end = start + 8 + size + (size % 2)
    yield { name: nameAt(bytes, start), whole: bytes.subarray(start, end), contents: bytes.subarray(start + 8, start + 8 + size) }
    start = end
  }
}

const EXIF_NAME = 'Exif\0\0'

/** The camera details, without the name in front of them. */
function detailsIn(bytes: Uint8Array): Uint8Array | null {
  if (isJpg(bytes)) {
    const view = viewOf(bytes)
    for (let start = 2; start + 4 <= bytes.length && bytes[start] === 0xff; ) {
      const marker = bytes[start + 1]!
      if (marker === 0xda) return null
      const end = start + 2 + view.getUint16(start + 2)
      if (marker === 0xe1 && nameAt(bytes, start + 4, 6) === EXIF_NAME) return bytes.subarray(start + 10, end)
      start = end
    }
    return null
  }
  const chunks = isPng(bytes) ? pngChunks(bytes) : webpChunks(bytes)
  for (const { name, contents } of chunks) {
    if (name.toUpperCase() !== 'EXIF') continue
    return nameAt(contents, 0, 6) === EXIF_NAME ? contents.subarray(6) : contents
  }
  return null
}

// --- Reading -------------------------------------------------------------

const MAKER = 0x010f
const MODEL = 0x0110
const ORIENTATION = 0x0112
const CHANGED = 0x0132
const SETTINGS = 0x8769
const TAKEN = 0x9003
const PLACE = 0x8825
const LATITUDE = 2
const LONGITUDE = 4

type Fields = Map<number, { type: number; count: number; value: number }>

/** Reads one list of details. Details that point outside the file are left out. */
function readList(view: DataView, start: number, little: boolean): Fields {
  const fields: Fields = new Map()
  if (start + 2 > view.byteLength) return fields
  const count = view.getUint16(start, little)
  for (let field = start + 2; field < start + 2 + count * 12 && field + 12 <= view.byteLength; field += 12) {
    fields.set(view.getUint16(field, little), {
      type: view.getUint16(field + 2, little),
      count: view.getUint32(field + 4, little),
      value: field + 8,
    })
  }
  return fields
}

function readExif(details: Uint8Array) {
  const view = viewOf(details)
  const little = view.getUint16(0) === 0x4949
  const start = (fields: Fields, name: number) => {
    const field = fields.get(name)
    return field ? view.getUint32(field.value, little) : null
  }
  const text = (fields: Fields, name: number) => {
    const field = fields.get(name)
    if (!field) return ''
    const at = field.count > 4 ? view.getUint32(field.value, little) : field.value
    return new TextDecoder().decode(details.subarray(at, at + field.count)).split('\0')[0]!.trim()
  }
  const group = (name: number): Fields => {
    const at = start(main, name)
    return at === null ? new Map() : readList(view, at, little)
  }
  /** Degrees, minutes and seconds. The field before it says on which side of the equator or Greenwich it is. */
  const degrees = (fields: Fields, name: number) => {
    const at = start(fields, name)
    if (at === null || fields.get(name)!.count !== 3 || at + 24 > view.byteLength) return NaN
    const [whole, minutes, seconds] = [0, 8, 16].map(
      (offset) => view.getUint32(at + offset, little) / view.getUint32(at + offset + 4, little),
    )
    // Some programs write 0 parts of 0 for seconds they don't know.
    const size = whole! + minutes! / 60 + (seconds || 0) / 3600
    return /^[SW]/i.test(text(fields, name - 1)) ? -size : size
  }
  const main = readList(view, view.getUint32(4, little), little)
  const turned = main.get(ORIENTATION)
  const place = group(PLACE)
  return {
    maker: text(main, MAKER),
    model: text(main, MODEL),
    taken: text(group(SETTINGS), TAKEN) || text(main, CHANGED),
    orientation: turned ? view.getUint16(turned.value, little) : 1,
    hasLocation: place.has(LATITUDE),
    latitude: degrees(place, LATITUDE),
    longitude: degrees(place, LONGITUDE),
  }
}

/** Null when there are no details, or when they are damaged. */
function exifOf(bytes: Uint8Array) {
  try {
    const details = detailsIn(bytes)
    return details && readExif(details)
  } catch {
    return null
  }
}

const orientationOf = (bytes: Uint8Array) => {
  const orientation = exifOf(bytes)?.orientation ?? 1
  return orientation >= 1 && orientation <= 8 ? orientation : 1
}

/** Cameras write the time on their clock, without a time zone. */
function asDate(text: string): Date | null {
  const found = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(text)
  if (!found) return null
  const [year, month, day, hour, minute, second] = found.slice(1).map(Number) as [number, number, number, number, number, number]
  return year && month ? new Date(year, month - 1, day, hour, minute, second) : null
}

/** Programs such as Photoshop write the place in a text too. */
const PLACE_TEXT = new TextEncoder().encode('GPSLatitude')

function holds(bytes: Uint8Array, text: Uint8Array) {
  for (let at = bytes.indexOf(text[0]!); at >= 0; at = bytes.indexOf(text[0]!, at + 1)) {
    if (text.every((byte, index) => bytes[at + index] === byte)) return true
  }
  return false
}

/** A plain loop, because a photo has millions of bytes. */
export function isSame(one: Uint8Array, other: Uint8Array) {
  if (one.length !== other.length) return false
  for (let index = 0; index < one.length; index++) if (one[index] !== other[index]) return false
  return true
}

/** The format by its contents, because a name can be wrong. */
export function pictureTypeOf(bytes: Uint8Array) {
  if (isJpg(bytes)) return 'image/jpeg'
  if (isPng(bytes)) return 'image/png'
  return isWebp(bytes) ? 'image/webp' : null
}

/** What can be removed from a picture, or null when there is nothing, or when it is another kind of file. */
export function readPictureDetails(bytes: Uint8Array): PictureDetails | null {
  let clean: Uint8Array
  try {
    clean = removePictureDetails(bytes)
  } catch {
    return null
  }
  if (isSame(clean, bytes)) return null
  const exif = exifOf(bytes)
  const [latitude, longitude] = [exif?.latitude ?? NaN, exif?.longitude ?? NaN]
  const isPlace = Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
  const [maker, model] = [exif?.maker ?? '', exif?.model ?? '']
  return {
    hasLocation: exif?.hasLocation || holds(bytes, PLACE_TEXT),
    location: isPlace ? { latitude, longitude } : null,
    taken: asDate(exif?.taken ?? ''),
    // Many models already start with the name of the maker.
    camera: model.toLowerCase().startsWith(maker.toLowerCase()) ? model : `${maker} ${model}`.trim(),
  }
}

// --- Removing ------------------------------------------------------------

function crc32(bytes: Uint8Array) {
  let crc = ~0
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return ~crc >>> 0
}

function chunkOf(name: string, contents: Uint8Array, isRiff: boolean) {
  const chunk = new Uint8Array(contents.length + 8 + (isRiff ? contents.length % 2 : 4))
  const view = viewOf(chunk)
  const letters = [...name].map((letter) => letter.charCodeAt(0))
  chunk.set(contents, 8)
  if (isRiff) {
    chunk.set(letters)
    view.setUint32(4, contents.length, true)
  } else {
    view.setUint32(0, contents.length)
    chunk.set(letters, 4)
    view.setUint32(chunk.length - 4, crc32(chunk.subarray(4, -4)))
  }
  return chunk
}

/** What a PNG needs to look the same. The other optional parts can hold anything. */
const PNG_LOOKS = new Set([
  'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'mDCV', 'cLLI', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT',
])

function cleanPng(bytes: Uint8Array, orientation: number) {
  // A capital means that a program can't show the picture without it.
  const kept = [...pngChunks(bytes)].filter(({ name }) => /^[A-Z]/.test(name) || PNG_LOOKS.has(name))
  if (kept[0]?.name !== 'IHDR' || kept.at(-1)?.name !== 'IEND') throw new NoPictureError()
  const parts = kept.map(({ whole }) => whole)
  if (orientation !== 1) parts.splice(1, 0, chunkOf('eXIf', newDetails(orientation), false))
  return join([bytes.subarray(0, 8), ...parts])
}

const WEBP_PICTURE = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP'])
const HAS_EXIF = 0x08
const HAS_XMP = 0x04

function cleanWebp(bytes: Uint8Array, orientation: number) {
  const kept = [...webpChunks(bytes)].filter(({ name }) => WEBP_PICTURE.has(name))
  if (!kept.length) throw new NoPictureError()
  // Only a file with this part can have an orientation.
  const isTurned = orientation !== 1 && kept[0]!.name === 'VP8X'
  const parts = kept.map(({ name, whole }) => {
    if (name !== 'VP8X') return whole
    const head = whole.slice()
    head[8] = (head[8]! & ~(HAS_EXIF | HAS_XMP)) | (isTurned ? HAS_EXIF : 0)
    return head
  })
  if (isTurned) parts.push(chunkOf('EXIF', newDetails(orientation), true))
  const result = join([bytes.subarray(0, 12), ...parts])
  viewOf(result).setUint32(4, result.length - 8, true)
  return result
}

/**
 * Copies a JPG, PNG or WebP without its details and what comes after the picture. The picture
 * is not compressed again. Only the orientation stays, or a photo would lie on its side.
 */
export function removePictureDetails(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const orientation = orientationOf(bytes)
  if (isPng(bytes)) return cleanPng(bytes, orientation)
  if (isWebp(bytes)) return cleanWebp(bytes, orientation)
  if (!isJpg(bytes)) throw new NoPictureError()
  const clean = withoutDetails(bytes)
  return orientation === 1 ? clean : withDetails(clean, newDetails(orientation))
}
