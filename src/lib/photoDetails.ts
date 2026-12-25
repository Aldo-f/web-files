const ORIENTATION = 0x0112
const EXIF_NAME = [0x45, 0x78, 0x69, 0x66, 0, 0]
/** The longest part a JPG can have, without the two bytes of its name. */
const MAX_PART = 0xffff

/** The next orientation after a quarter turn to the right. The second row is mirrored. */
const TURNED: Record<number, number> = { 1: 6, 6: 3, 3: 8, 8: 1, 2: 7, 7: 4, 4: 5, 5: 2 }

/** The parts of the details that point to more details: the camera settings, the place and one inside the settings. */
const GROUPS = new Set([0x8769, 0x8825, 0xa005])

/**
 * Left out of a cropped or resized photo: the old size and colors, and everything that can hold a small copy
 * of the whole photo. The part that was cut off may not stay in the file.
 */
const LEFT_OUT = new Set([
  0x0100, 0x0101, 0x0111, 0x0117, 0x014a, 0x0201, 0x0202, 0x02bc, 0x83bb, 0x8649, 0x8773, 0x927c, 0xa001, 0xa002, 0xa003,
  0xc4a5, 0xea1c,
])
const TEXT = 2
const SHORT = 3
const COMMENT = 0x9286
/** Unknown details can hold a picture too, so only short ones are kept. */
const MAX_UNKNOWN = 2048
const SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }

interface Part {
  marker: number
  /** Where the marker starts. */
  start: number
  end: number
}

/** The parts of a JPG before the picture itself. */
function partsOf(jpg: DataView): Part[] {
  const parts: Part[] = []
  if (jpg.getUint16(0) !== 0xffd8) throw new Error('Not a JPG')
  for (let start = 2; ; ) {
    const marker = jpg.getUint16(start)
    if (marker >> 8 !== 0xff) throw new Error('Damaged JPG')
    if (marker === 0xffda) return parts
    const end = start + 2 + jpg.getUint16(start + 2)
    parts.push({ marker, start, end })
    start = end
  }
}

const isExif = (jpg: DataView, { marker, start }: Part) =>
  marker === 0xffe1 && EXIF_NAME.every((byte, index) => jpg.getUint8(start + 4 + index) === byte)

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

/** The camera details of a photo, or null when it has none. */
function readDetails(jpg: Uint8Array): { part: Part; details: Uint8Array } | null {
  const view = viewOf(jpg)
  const part = partsOf(view).find((found) => isExif(view, found))
  return part ? { part, details: jpg.subarray(part.start + 10, part.end) } : null
}

const isLittle = (details: DataView) => details.getUint16(0) === 0x4949

/** Where each field of a list of details starts. */
function fieldsOf(details: DataView, start: number): number[] {
  return Array.from({ length: details.getUint16(start, isLittle(details)) }, (_, index) => start + 2 + index * 12)
}

/** Puts the details in a JPG, in the place of the old ones. */
export function withDetails(jpg: Uint8Array, details: Uint8Array): Uint8Array<ArrayBuffer> {
  const length = 2 + EXIF_NAME.length + details.length
  if (length > MAX_PART) throw new Error('Too many details')
  const view = viewOf(jpg)
  const parts = partsOf(view)
  const old = parts.find((part) => isExif(view, part))
  // The first part tells that it is a JPG, and has to stay first.
  const first = parts[0]?.marker === 0xffe0 ? parts[0].end : 2
  const [start, end] = old ? [old.start, old.end] : [first, first]
  const result = new Uint8Array(jpg.length - (end - start) + length + 2)
  result.set(jpg.subarray(0, start))
  result.set([0xff, 0xe1, length >> 8, length & 0xff, ...EXIF_NAME], start)
  result.set(details, start + 4 + EXIF_NAME.length)
  result.set(jpg.subarray(end), start + length + 2)
  return result
}

/** Details with only an orientation. */
export const newDetails = (orientation: number) =>
  new Uint8Array([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0])

/** Adds an orientation to details without one. The list gets longer, so it moves to the end. */
function addOrientation(details: Uint8Array, orientation: number): Uint8Array {
  const old = viewOf(details)
  const little = isLittle(old)
  const start = old.getUint32(4, little)
  const fields = fieldsOf(old, start)
  const listEnd = start + 2 + fields.length * 12
  const next = details.length + (details.length % 2)
  const result = new Uint8Array(next + 2 + (fields.length + 1) * 12 + 4)
  const view = viewOf(result)
  result.set(details)
  view.setUint32(4, next, little)
  view.setUint16(next, fields.length + 1, little)
  // The list has to stay in the order of the numbers.
  const before = fields.filter((field) => old.getUint16(field, little) < ORIENTATION).length
  fields.forEach((field, index) => {
    result.set(details.subarray(field, field + 12), next + 2 + (index < before ? index : index + 1) * 12)
  })
  const added = next + 2 + before * 12
  view.setUint16(added, ORIENTATION, little)
  view.setUint16(added + 2, SHORT, little)
  view.setUint32(added + 4, 1, little)
  view.setUint16(added + 8, orientation, little)
  result.set(details.subarray(listEnd, listEnd + 4), result.length - 4)
  return result
}

/**
 * Turns a photo by changing only how it has to be held. The picture keeps its quality,
 * and the date, place and other details stay. Returns null when that isn't possible.
 */
export function turnPhoto(jpg: Uint8Array<ArrayBuffer>, quarterTurns: number): Uint8Array<ArrayBuffer> | null {
  try {
    const turn = (orientation: number) => {
      let turned = TURNED[orientation] ? orientation : 1
      for (let count = 0; count < ((quarterTurns % 4) + 4) % 4; count++) turned = TURNED[turned]!
      return turned
    }
    const found = readDetails(jpg)
    if (!found) return withDetails(jpg, newDetails(turn(1)))
    const { part, details } = found
    const view = viewOf(details)
    const little = isLittle(view)
    const field = fieldsOf(view, view.getUint32(4, little)).find((start) => view.getUint16(start, little) === ORIENTATION)
    if (field === undefined) return withDetails(jpg, addOrientation(details, turn(1)))
    if (view.getUint16(field + 2, little) !== SHORT) return null
    const result = jpg.slice()
    viewOf(result).setUint16(part.start + 10 + field + 8, turn(view.getUint16(field + 8, little)), little)
    return result
  } catch {
    // Reading past the end means that the details are damaged.
    return null
  }
}

/** Writes the list of details that starts at `start`, with everything it points to. */
function copyList(details: DataView, start: number, offset: number, depth = 0): Uint8Array {
  const little = isLittle(details)
  const fields = fieldsOf(details, start).filter((field) => {
    const [name, type] = [details.getUint16(field, little), details.getUint16(field + 2, little)]
    const size = (SIZES[type] ?? Infinity) * details.getUint32(field + 4, little)
    const isShort = size <= MAX_UNKNOWN || type === TEXT || name === COMMENT
    return !LEFT_OUT.has(name) && isShort && size <= details.byteLength && !(GROUPS.has(name) && depth > 1)
  })
  const list = new Uint8Array(2 + fields.length * 12 + 4)
  const view = viewOf(list)
  const extra: Uint8Array[] = []
  let end = offset + list.length
  const append = (bytes: Uint8Array) => {
    // Each value has to start at an even place.
    const padded = new Uint8Array(bytes.length + (bytes.length % 2))
    padded.set(bytes)
    extra.push(padded)
    end += padded.length
    if (end > MAX_PART) throw new Error('Too many details')
  }
  view.setUint16(0, fields.length, little)
  fields.forEach((field, index) => {
    const place = 2 + index * 12
    const bytes = new Uint8Array(details.buffer, details.byteOffset + field, 12)
    list.set(bytes, place)
    const name = details.getUint16(field, little)
    const size = SIZES[details.getUint16(field + 2, little)]! * details.getUint32(field + 4, little)
    const target = details.getUint32(field + 8, little)
    if (name === ORIENTATION) {
      view.setUint16(place + 2, SHORT, little)
      view.setUint32(place + 4, 1, little)
      view.setUint16(place + 8, 1, little)
    } else if (GROUPS.has(name)) {
      view.setUint32(place + 8, end, little)
      append(copyList(details, target, end, depth + 1))
    } else if (size > 4) {
      if (target + size > details.byteLength) throw new Error('Damaged details')
      view.setUint32(place + 8, end, little)
      append(new Uint8Array(details.buffer, details.byteOffset + target, size))
    }
  })
  const result = new Uint8Array(end - offset)
  result.set(list)
  extra.reduce((at, bytes) => (result.set(bytes, at), at + bytes.length), list.length)
  return result
}

/** Copies the details of a photo to its changed version, which already stands upright. */
export function copyDetails(from: Uint8Array, to: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  try {
    const found = readDetails(from)
    if (!found) return to
    const view = viewOf(found.details)
    const list = copyList(view, view.getUint32(4, isLittle(view)), 8)
    const details = new Uint8Array(8 + list.length)
    details.set(found.details.subarray(0, 4))
    viewOf(details).setUint32(4, 8, isLittle(view))
    details.set(list, 8)
    return withDetails(to, details)
  } catch {
    return to
  }
}
