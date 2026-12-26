import { MAX_SIDE } from './canvasLimits'
import { asDensity } from './imageHead'
import { TiffError, type TiffAnswer, type TiffRequest } from './tiff'
import { findPages, readPage, type Pixels } from './tiffPages'

const QUALITY = 0.92
/** A fax has half as many rows. Smaller differences are only rounding. */
const SQUARE = 1.1

// The library writes about every page.
console.log = () => {}

function drawing(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  if (!context) throw new RangeError('No room for the picture')
  context.imageSmoothingQuality = 'high'
  // A JPG has no clear parts, and paper is white.
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  return { canvas, context }
}

/** What each orientation does to a point, for a picture of 1 by 1. */
const TURNS: Record<number, [number, number, number, number, number, number]> = {
  2: [-1, 0, 0, 1, 1, 0],
  3: [-1, 0, 0, -1, 1, 1],
  4: [1, 0, 0, -1, 0, 1],
  5: [0, 1, 1, 0, 0, 0],
  6: [0, 1, -1, 0, 1, 0],
  7: [0, -1, -1, 0, 1, 1],
  8: [0, -1, 1, 0, 0, 1],
}

/** How often the pixels have to be repeated to become square. */
function stretchOf({ density, width, height }: Pixels) {
  if (!density) return { across: 1, down: 1 }
  const most = Math.max(density.across, density.down)
  const stretch = { across: most / density.across, down: most / density.down }
  const isWorthIt = Math.max(stretch.across, stretch.down) > SQUARE && Math.max(width * stretch.across, height * stretch.down) <= MAX_SIDE
  return isWorthIt ? stretch : { across: 1, down: 1 }
}

function draw(page: Pixels, maxSide = Infinity) {
  const source = new OffscreenCanvas(page.width, page.height)
  const context = source.getContext('2d')
  if (!context) throw new RangeError('No room for the picture')
  context.putImageData(new ImageData(new Uint8ClampedArray(page.pixels.buffer), page.width, page.height), 0, 0)
  const stretch = stretchOf(page)
  const [wide, high] = [page.width * stretch.across, page.height * stretch.down]
  const scale = Math.min(1, maxSide / Math.max(wide, high))
  const size = [wide, high].map((side) => Math.max(1, Math.round(side * scale))) as [number, number]
  const isOnSide = page.turn >= 5 && page.turn <= 8
  const [width, height] = isOnSide ? [size[1], size[0]] : size
  const target = drawing(width, height)
  const [a, b, c, d, e, f] = TURNS[page.turn] ?? [1, 0, 0, 1, 0, 0]
  target.context.setTransform(a, b, c, d, e * width, f * height)
  target.context.drawImage(source, 0, 0, ...size)
  const paper = page.hasUnit && page.density ? [page.density.across * stretch.across, page.density.down * stretch.down] as const : null
  const density = paper && (isOnSide ? asDensity(paper[1], paper[0], 1) : asDensity(...paper, 1))
  return { canvas: target.canvas, density }
}

async function convert({ file, page, maxSide, isJpg }: TiffRequest): Promise<TiffAnswer> {
  const bytes = await file.arrayBuffer()
  const pages = findPages(bytes)
  const start = pages[page]
  if (start === undefined) return { status: 'damaged' }
  const pixels = readPage(bytes, start)
  const { canvas, density } = draw(pixels, maxSide)
  // Letters in black and white stay sharp in a PNG, which is also smaller then.
  const type = pixels.isBlackAndWhite && !isJpg ? 'image/png' : 'image/jpeg'
  const blob = await canvas.convertToBlob({ type, quality: QUALITY })
  return { status: 'done', blob, count: pages.length, density }
}

/** Always gives an answer, because the page waits for it. */
self.onmessage = async ({ data }: MessageEvent<TiffRequest>) => {
  const answer = await convert(data).catch((error: unknown): TiffAnswer => {
    if (error instanceof TiffError) return { status: error.problem }
    return { status: error instanceof RangeError ? 'large' : 'damaged' }
  })
  self.postMessage(answer)
}
