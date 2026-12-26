const PNG_START = [0x89, 0x50, 0x4e, 0x47]

export const isPng = (bytes: Uint8Array) => PNG_START.every((byte, index) => bytes[index] === byte)

const ORIENTATION = 0x0112
/** Quarter turns clockwise for each orientation a camera writes. Mirrored ones are not used. */
const TURNS: Record<number, number> = { 3: 2, 6: 1, 8: 3 }

/** Looks up where the value of a camera detail of a photo is. */
function findDetail(details: DataView, wanted: number): number | null {
  const little = isLittle(details)
  const start = details.getUint32(4, little)
  const count = details.getUint16(start, little)
  for (let index = 0; index < count; index++) {
    const field = start + 2 + index * 12
    if (details.getUint16(field, little) === wanted) return field + 8
  }
  return null
}

const isLittle = (details: DataView) => details.getUint16(0) === 0x4949

function orientation(details: DataView): number {
  const place = findDetail(details, ORIENTATION)
  return place === null ? 1 : details.getUint16(place, isLittle(details))
}

/** Pixels per inch. */
export interface Density {
  across: number
  down: number
}

export const CM_PER_INCH = 2.54
/** Cameras and programs write 72 or 96 when they don't know it, and screenshots up to 144. */
const MIN_DENSITY = 150

export const asDensity = (across: number, down: number, perInch: number): Density | null => {
  const density = { across: across * perInch, down: down * perInch }
  return Math.min(density.across, density.down) >= MIN_DENSITY && Number.isFinite(density.across + density.down) ? density : null
}

const X_DENSITY = 0x011a
const Y_DENSITY = 0x011b
const DENSITY_UNIT = 0x0128

function exifDensity(details: DataView): Density | null {
  const little = isLittle(details)
  const fraction = (tag: number) => {
    const place = findDetail(details, tag)
    if (place === null) return 0
    const start = details.getUint32(place, little)
    return details.getUint32(start, little) / details.getUint32(start + 4, little)
  }
  const unit = findDetail(details, DENSITY_UNIT)
  const perInch = unit !== null && details.getUint16(unit, little) === 3 ? CM_PER_INCH : 1
  return asDensity(fraction(X_DENSITY), fraction(Y_DENSITY), perInch)
}

/** Without a unit, a JPG only tells the shape of its pixels. */
const JFIF_UNITS: Record<number, number> = { 1: 1, 2: CM_PER_INCH }

function jpgDensity(view: DataView): Density | null {
  for (let offset = 2; view.getUint8(offset) === 0xff; ) {
    const marker = view.getUint8(offset + 1)
    const length = view.getUint16(offset + 2)
    if (marker === 0xda) return null
    const name = view.getUint32(offset + 4)
    let found: Density | null = null
    if (marker === 0xe0 && name === 0x4a464946) {
      found = asDensity(view.getUint16(offset + 12), view.getUint16(offset + 14), JFIF_UNITS[view.getUint8(offset + 11)] ?? 0)
    } else if (marker === 0xe1 && name === 0x45786966) {
      found = exifDensity(new DataView(view.buffer, view.byteOffset + offset + 10, length - 8))
    }
    if (found) return found
    offset += 2 + length
  }
  return null
}

const METERS_PER_INCH = 0.0254

function pngDensity(view: DataView): Density | null {
  for (let offset = 8; ; ) {
    const kind = view.getUint32(offset + 4)
    // The size has to come before the picture itself.
    if (kind === 0x49444154) return null
    if (kind === 0x70485973) {
      const isPerMeter = view.getUint8(offset + 16) === 1
      return isPerMeter ? asDensity(view.getUint32(offset + 8), view.getUint32(offset + 12), METERS_PER_INCH) : null
    }
    offset += 12 + view.getUint32(offset)
  }
}

/** The density that a scanner wrote in a picture, or null when it isn't known. */
export function densityOf(bytes: Uint8Array): Density | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    if (isPng(bytes)) return pngDensity(view)
    return view.getUint16(0) === 0xffd8 ? jpgDensity(view) : null
  } catch {
    // Damaged details, or none.
    return null
  }
}

export const isJpg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8

/** How many colours each pixel of a JPG has, or 0 when that isn't clear. */
export function jpgColours(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let offset = 2; offset + 10 <= bytes.length && isMarker(bytes, offset); offset += 2 + view.getUint16(offset + 2)) {
    const marker = bytes[offset + 1]!
    // These markers in between are for tables, not for the size of a picture.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return bytes[offset + 9]!
  }
  return 0
}

/** How a JPG has to be turned to stand upright. Phones often save photos on their side. */
export function imageTurn(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    if (view.getUint16(0) !== 0xffd8) return 0
    for (let offset = 2; view.getUint8(offset) === 0xff; ) {
      const marker = view.getUint8(offset + 1)
      const length = view.getUint16(offset + 2)
      const isExif = marker === 0xe1 && view.getUint32(offset + 4) === 0x45786966
      if (isExif) return TURNS[orientation(new DataView(view.buffer, view.byteOffset + offset + 10, length - 8))] ?? 0
      // The picture itself starts here, so there are no details.
      if (marker === 0xda) return 0
      offset += 2 + length
    }
  } catch {
    // Reading past the end means the details are damaged. The picture may still be fine.
  }
  return 0
}

const START_OF_SCAN = 0xda
const END_OF_PICTURE = 0xd9

const isMarker = (bytes: Uint8Array, offset: number) => {
  const next = bytes[offset + 1]!
  // In the picture itself, 0 follows an ordinary 255, and D0 to D7 only divide it. More 255s are filling.
  return bytes[offset] === 0xff && next !== 0 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)
}

/** Colours need the JFIF part, the colour profile and APP14. Other APP parts and comments are details. */
function isDetail(bytes: Uint8Array, offset: number, keepsProfile: boolean) {
  const marker = bytes[offset + 1]!
  const holds = (name: string) => [...name].every((letter, index) => bytes[offset + 4 + index] === letter.charCodeAt(0))
  if (marker === 0xe0) return !holds('JFIF')
  if (marker === 0xe2) return !(keepsProfile && holds('ICC_PROFILE'))
  return marker === 0xfe || (marker > 0xe0 && marker <= 0xef && marker !== 0xee)
}

/** The length of the JFIF part without the small copy of the picture that it can hold. */
const JFIF_LENGTH = 18

function withoutSmallCopy(part: Uint8Array): Uint8Array {
  if (part[1] !== 0xe0 || part.length <= JFIF_LENGTH) return part
  const short = part.slice(0, JFIF_LENGTH)
  short.set([0, JFIF_LENGTH - 2], 2)
  short.set([0, 0], JFIF_LENGTH - 2)
  return short
}

/**
 * Copies a JPG without details such as the location, and without what phones put after the
 * picture. The picture is not compressed again. The orientation is lost too, so read it first.
 */
export function withoutDetails(bytes: Uint8Array, keepsProfile = true): Uint8Array<ArrayBuffer> {
  const kept = [bytes.subarray(0, 2)]
  let offset = 2
  while (offset + 1 < bytes.length) {
    if (!isMarker(bytes, offset)) {
      offset++
      continue
    }
    if (bytes[offset + 1] === END_OF_PICTURE) break
    const length = 2 + ((bytes[offset + 2] ?? 0) << 8) + (bytes[offset + 3] ?? 0)
    let end = Math.min(offset + Math.max(length, 4), bytes.length)
    if (bytes[offset + 1] === START_OF_SCAN) while (end < bytes.length && !isMarker(bytes, end)) end++
    if (!isDetail(bytes, offset, keepsProfile)) kept.push(withoutSmallCopy(bytes.subarray(offset, end)))
    offset = end
  }
  kept.push(Uint8Array.of(0xff, END_OF_PICTURE))
  const result = new Uint8Array(kept.reduce((total, part) => total + part.length, 0))
  let position = 0
  for (const part of kept) {
    result.set(part, position)
    position += part.length
  }
  return result
}
