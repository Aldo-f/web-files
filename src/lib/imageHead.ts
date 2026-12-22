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
