import { describe, expect, it } from 'vitest'
import { darknessOf, keepInk, type Pixels } from '../signature'

const WIDTH = 200
const HEIGHT = 100

/** Paper that gets darker to the right, with a blue line on it. */
function photo(ink = [30, 40, 120]): Pixels {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const light = 1 - (0.5 * x) / WIDTH
      const isLine = y >= 48 && y < 52 && x >= 20 && x < 180
      const color = isLine ? ink : [240, 235, 225]
      data.set([...color.map((value) => value * light), 255], (y * WIDTH + x) * 4)
    }
  }
  return { data, width: WIDTH, height: HEIGHT }
}

const alphas = ({ data }: Pixels) => Array.from({ length: WIDTH * HEIGHT }, (_, index) => data[index * 4 + 3]!)

describe('a signature from a picture', () => {
  it('keeps the line and makes paper with uneven light transparent', () => {
    const pixels = photo()
    expect(keepInk(pixels, darknessOf(pixels), 0.5)).toEqual({ left: 20, top: 48, right: 180, bottom: 52 })
    const visible = alphas(pixels)
    expect(visible.filter((alpha) => alpha === 255)).toHaveLength(160 * 4)
    expect(visible.filter((alpha) => alpha === 0)).toHaveLength(WIDTH * HEIGHT - 160 * 4)
    const [red, , blue] = pixels.data
    expect(blue).toBeGreaterThan(red! * 2)
  })

  it('shows a light line only with more strength', () => {
    const pencil = photo([190, 185, 178])
    const darkness = darknessOf(pencil)
    expect(keepInk(pencil, darkness, 0)).toBeNull()
    expect(keepInk(pencil, darkness, 1)).toEqual({ left: 20, top: 48, right: 180, bottom: 52 })
  })

  it('finds nothing on empty paper', () => {
    const paper = photo([240, 235, 225])
    expect(keepInk(paper, darknessOf(paper), 1)).toBeNull()
  })
})
