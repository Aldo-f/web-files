import { isPng } from './imageHead'

const read = async (file: Blob, start: number, length: number) =>
  new DataView(await file.slice(start, start + length).arrayBuffer())

const textAt = (view: DataView, offset: number) =>
  String.fromCharCode(...new Uint8Array(view.buffer, offset, 4))

/** An animated PNG says how many frames it has, somewhere before the picture itself. */
async function isAnimatedPng(file: Blob): Promise<boolean> {
  for (let offset = 8; offset + 20 <= file.size; ) {
    const part = await read(file, offset, 12)
    const kind = textAt(part, 4)
    if (kind === 'acTL') return part.getUint32(8) > 1
    if (kind === 'IDAT') return false
    offset += 12 + part.getUint32(0)
  }
  return false
}

/** Whether a PNG or WebP has more than one frame. Editing would only keep the first. */
export async function isAnimated(file: Blob): Promise<boolean> {
  const head = await read(file, 0, 21)
  if (head.byteLength < 21) return false
  if (isPng(new Uint8Array(head.buffer))) return isAnimatedPng(file)
  const isWebp = textAt(head, 0) === 'RIFF' && textAt(head, 8) === 'WEBP'
  return isWebp && textAt(head, 12) === 'VP8X' && (head.getUint8(20) & 0b10) !== 0
}

/** Whether a GIF has more than one frame. It has no count, so its parts have to be followed. */
async function isAnimatedGif(file: Blob): Promise<boolean> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const colors = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0)
  let frames = 0
  for (let at = 13 + colors(bytes[10]!); at < bytes.length; ) {
    const kind = bytes[at]
    if (kind === 0x2c) {
      if (++frames > 1) return true
      at += 10 + colors(bytes[at + 9]!) + 1
    } else if (kind === 0x21) {
      at += 2
    } else {
      return false
    }
    // The contents are in blocks that start with their length. An empty one is the end.
    while (bytes[at]) at += bytes[at]! + 1
    at++
  }
  return false
}

/** Like `isAnimated`, also for the formats that can't be edited but can be converted. */
export async function hasFrames(file: Blob): Promise<boolean> {
  const head = await read(file, 0, 12)
  if (head.byteLength < 12) return false
  if (textAt(head, 0) === 'GIF8') return isAnimatedGif(file)
  return textAt(head, 8) === 'avis' || isAnimated(file)
}
