import { shallowRef } from 'vue'

export interface Signature {
  /** A PNG as a data address. */
  image: string
  /** Height divided by width. */
  ratio: number
}

/** Only in memory and never stored, because this can be a shared PC. It is gone after a reload. */
export const lastSignature = shallowRef<Signature | null>(null)

export interface Pixels {
  data: Uint8ClampedArray
  width: number
  height: number
}

export interface Area {
  left: number
  top: number
  right: number
  bottom: number
}

/** The paper is measured in blocks, because the light on a photo is never the same everywhere. */
const BLOCK = 32
/** Part of the points in a block that is lighter than its paper, so a few bright points don't count. */
const BRIGHTEST = 0.1
/** A block that is much darker than one next to it is full of ink. Light changes more slowly than that. */
const FULL_OF_INK = 0.7
/** From not visible to fully visible, in darkness. This keeps the edges of a line soft. */
const SOFT = 0.2
/** Lighter points don't count for the edges of the signature. */
const VISIBLE = 100

const lightness = (data: Uint8ClampedArray, at: number) => 0.299 * data[at]! + 0.587 * data[at + 1]! + 0.114 * data[at + 2]!

/** How light the paper is in each block. A block full of ink takes the paper of the blocks next to it. */
function paperBlocks({ data, width, height }: Pixels) {
  const [columns, rows] = [Math.ceil(width / BLOCK), Math.ceil(height / BLOCK)]
  const own = Array.from({ length: columns * rows }, (_, block) => {
    const [left, top] = [(block % columns) * BLOCK, Math.floor(block / columns) * BLOCK]
    const values: number[] = []
    for (let y = top; y < Math.min(top + BLOCK, height); y += 2) {
      for (let x = left; x < Math.min(left + BLOCK, width); x += 2) values.push(lightness(data, (y * width + x) * 4))
    }
    values.sort((a, b) => b - a)
    return values[Math.floor(values.length * BRIGHTEST)]!
  })
  const around = own.map((light, block) => {
    let lightest = 0
    for (const down of [-1, 0, 1]) {
      for (const right of [-1, 0, 1]) {
        const [column, row] = [(block % columns) + right, Math.floor(block / columns) + down]
        if (column >= 0 && column < columns && row >= 0 && row < rows) lightest = Math.max(lightest, own[row * columns + column]!)
      }
    }
    return light < lightest * FULL_OF_INK ? lightest : light
  })
  return { around, columns, rows }
}

/** How much darker each point is than the paper around it, from 0 to 1. */
export function darknessOf(pixels: Pixels): Float32Array {
  const { data, width, height } = pixels
  const { around, columns, rows } = paperBlocks(pixels)
  const between = (value: number, count: number) => {
    const place = Math.min(Math.max((value + 0.5) / BLOCK - 0.5, 0), count - 1)
    const first = Math.floor(place)
    return [first, Math.min(first + 1, count - 1), place - first] as const
  }
  const across = Array.from({ length: width }, (_, x) => between(x, columns))
  const darkness = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    const [above, below, down] = between(y, rows)
    for (let x = 0; x < width; x++) {
      const [left, right, part] = across[x]!
      const paperAt = (row: number) => around[row * columns + left]! * (1 - part) + around[row * columns + right]! * part
      const paper = paperAt(above) * (1 - down) + paperAt(below) * down
      const at = y * width + x
      darkness[at] = Math.max(0, 1 - lightness(data, at * 4) / Math.max(paper, 1))
    }
  }
  return darkness
}

/**
 * Makes the paper transparent and gives the ink its own colour. A higher `strength`, from 0 to 1, also
 * shows lighter lines. Returns where the ink is, or null when there is none.
 */
export function keepInk({ data, width, height }: Pixels, darkness: Float32Array, strength: number): Area | null {
  const start = 0.4 - 0.34 * strength
  const area = { left: width, top: height, right: 0, bottom: 0 }
  const sum = [0, 0, 0]
  let weight = 0
  for (let index = 0; index < darkness.length; index++) {
    const at = index * 4
    const alpha = Math.min(Math.max((darkness[index]! - start) / SOFT, 0), 1)
    data[at + 3] = alpha * 255
    if (data[at + 3]! < VISIBLE) continue
    for (let channel = 0; channel < 3; channel++) sum[channel]! += data[at + channel]! * alpha
    weight += alpha
    const [x, y] = [index % width, Math.floor(index / width)]
    area.left = Math.min(area.left, x)
    area.right = Math.max(area.right, x + 1)
    area.top = Math.min(area.top, y)
    area.bottom = Math.max(area.bottom, y + 1)
  }
  if (area.right === 0) return null
  // One colour, so no light edge of the paper is left around the lines.
  const ink = sum.map((total) => total / weight)
  for (let at = 0; at < data.length; at += 4) data.set(ink, at)
  return area
}
