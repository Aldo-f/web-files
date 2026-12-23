const PNG_START = [0x89, 0x50, 0x4e, 0x47]

export const isPng = (bytes: Uint8Array) => PNG_START.every((byte, index) => bytes[index] === byte)

const ORIENTATION = 0x0112
/** Quarter turns clockwise for each orientation a camera writes. Mirrored ones are not used. */
const TURNS: Record<number, number> = { 3: 2, 6: 1, 8: 3 }

/** Looks up the orientation in the camera details of a photo. */
function orientation(details: DataView): number {
  const little = details.getUint16(0) === 0x4949
  const start = details.getUint32(4, little)
  const count = details.getUint16(start, little)
  for (let index = 0; index < count; index++) {
    const field = start + 2 + index * 12
    if (details.getUint16(field, little) === ORIENTATION) return details.getUint16(field + 8, little)
  }
  return 1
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
function isDetail(bytes: Uint8Array, offset: number) {
  const marker = bytes[offset + 1]!
  const holds = (name: string) => [...name].every((letter, index) => bytes[offset + 4 + index] === letter.charCodeAt(0))
  if (marker === 0xe0) return !holds('JFIF')
  if (marker === 0xe2) return !holds('ICC_PROFILE')
  return marker === 0xfe || (marker > 0xe0 && marker <= 0xef && marker !== 0xee)
}

/**
 * Copies a JPG without details such as the location, and without what phones put after the
 * picture. The picture is not compressed again. The orientation is lost too, so read it first.
 */
export function withoutDetails(bytes: Uint8Array): Uint8Array {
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
    if (!isDetail(bytes, offset)) kept.push(bytes.subarray(offset, end))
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
