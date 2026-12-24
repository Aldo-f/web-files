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
