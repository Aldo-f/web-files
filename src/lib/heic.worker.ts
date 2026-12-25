import start from 'libheif-js/libheif-wasm/libheif-bundle.mjs'
import { isWideColor, MAX_PIXELS, MAX_SIDE, type HeicAnswer, type HeicRequest } from './heic'

const QUALITY = 0.92
const library = start()
type Picture = ReturnType<InstanceType<typeof library.HeifDecoder>['decode']>[number]

function drawing(width: number, height: number, colorSpace: PredefinedColorSpace) {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d', { colorSpace })
  if (!context) throw new RangeError('No room for the picture')
  return { canvas, context }
}

/** The library turns the picture upright itself. It gives the colors as they are in the file. */
async function draw(picture: Picture, colorSpace: PredefinedColorSpace, { maxSide, isPlain }: HeicRequest) {
  const [width, height] = [picture.get_width(), picture.get_height()]
  const pixels = new ImageData(width, height, { colorSpace })
  const isDecoded = await new Promise((resolve) => picture.display(pixels, resolve))
  if (!isDecoded) return null
  const whole = drawing(width, height, isPlain ? 'srgb' : colorSpace)
  whole.context.putImageData(pixels, 0, 0)
  const scale = Math.min(1, (maxSide ?? Infinity) / Math.max(width, height))
  if (scale === 1) return whole.canvas
  const small = drawing(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), 'srgb')
  small.context.imageSmoothingQuality = 'high'
  small.context.drawImage(whole.canvas, 0, 0, small.canvas.width, small.canvas.height)
  return small.canvas
}

async function convert(request: HeicRequest): Promise<HeicAnswer> {
  const bytes = new Uint8Array(await request.file.arrayBuffer())
  const pictures = new library.HeifDecoder().decode(bytes)
  // The others are for example a depth map, or the frames of a series.
  const picture = pictures.find((one) => one.is_primary()) ?? pictures[0]
  if (!picture) return { status: 'damaged' }
  const [width, height] = [picture.get_width(), picture.get_height()]
  if (width * height > MAX_PIXELS || Math.max(width, height) > MAX_SIDE) return { status: 'large' }
  const canvas = await draw(picture, isWideColor(bytes) ? 'display-p3' : 'srgb', request)
  for (const one of pictures) one.free()
  if (!canvas) return { status: 'damaged' }
  return { status: 'done', blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY }) }
}

/** Always gives an answer, because the page waits for it. */
self.onmessage = async ({ data }: MessageEvent<HeicRequest>) => {
  const answer = await convert(data).catch((error: unknown): HeicAnswer => {
    const isTooLarge = error instanceof RangeError || error instanceof WebAssembly.RuntimeError
    return { status: isTooLarge ? 'large' : 'damaged' }
  })
  self.postMessage(answer)
}
