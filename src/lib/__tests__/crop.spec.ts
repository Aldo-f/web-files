import { describe, expect, it } from 'vitest'
import { type Area, type Grip, keepInside, moveArea, type Ratio, shapeInside, stretchArea } from '../crop'

const PICTURE = { width: 640, height: 427 }
const RATIOS: Ratio[] = [null, 640 / 427, 1, 3 / 4, 4 / 3, 16 / 9, 35 / 45]
const GRIPS: Grip[] = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => ({ x, y }) as Grip)).filter(({ x, y }) => x || y)

function check(area: Area, ratio: Ratio, picture = PICTURE) {
  const { left, top, width, height } = area
  for (const value of [left, top, width, height]) expect(Number.isInteger(value)).toBe(true)
  expect(Math.min(left, top)).toBeGreaterThanOrEqual(0)
  expect(Math.min(width, height)).toBeGreaterThanOrEqual(1)
  expect(left + width).toBeLessThanOrEqual(picture.width)
  expect(top + height).toBeLessThanOrEqual(picture.height)
  if (ratio === null) return
  expect(Math.abs(width - height * ratio)).toBeLessThanOrEqual(1)
  expect(Math.abs(height - width / ratio)).toBeLessThanOrEqual(1)
}

describe('the crop frame', () => {
  it.each(RATIOS)('stays inside the picture and keeps its shape %s, wherever you drag', (ratio) => {
    const start = shapeInside({ left: 101, top: 53, width: 301, height: 199 }, ratio)
    check(start, ratio)
    for (const grip of GRIPS) {
      for (let x = 0; x <= PICTURE.width; x += 64) {
        for (let y = 0; y <= PICTURE.height; y += 61) {
          const stretched = stretchArea(start, grip, { x, y }, PICTURE, ratio)
          check(stretched, ratio)
          check(moveArea(stretched, { x: x - 300.4, y: 200.6 - y }, PICTURE), ratio)
        }
      }
    }
  })

  it('changes only the side that is dragged', () => {
    const area = { left: 100, top: 100, width: 200, height: 100 }
    expect(stretchArea(area, { x: -1, y: 0 }, { x: 50, y: 0 }, PICTURE, null)).toEqual({ left: 50, top: 100, width: 250, height: 100 })
    expect(stretchArea(area, { x: 0, y: 1 }, { x: 0, y: 300 }, PICTURE, null)).toEqual({ left: 100, top: 100, width: 200, height: 200 })
    expect(stretchArea(area, { x: 1, y: 1 }, { x: 60, y: 80 }, PICTURE, null)).toEqual({ left: 60, top: 80, width: 40, height: 20 })
  })

  it('keeps the opposite corner in place with a fixed shape', () => {
    const area = { left: 100, top: 100, width: 100, height: 100 }
    expect(stretchArea(area, { x: -1, y: -1 }, { x: 40, y: 90 }, PICTURE, 1)).toEqual({ left: 40, top: 40, width: 160, height: 160 })
  })

  it('follows the side that was typed', () => {
    const area = { left: 0, top: 0, width: 400, height: 90 }
    expect(keepInside(area, PICTURE, 35 / 45, 'height')).toEqual({ left: 0, top: 0, width: 70, height: 90 })
    expect(keepInside(area, PICTURE, 35 / 45, 'width')).toEqual({ left: 0, top: 0, width: 332, height: 427 })
    for (const ratio of RATIOS) {
      for (let width = 0; width < 700; width += 13) {
        const once = keepInside({ left: 7, top: 11, width, height: 1000 - width }, PICTURE, ratio)
        check(once, ratio)
        expect(keepInside(once, PICTURE, ratio)).toEqual(once)
      }
    }
  })

  it('uses the whole picture for the shape of the original', () => {
    for (const [width, height] of [[640, 427], [427, 640], [4032, 3024], [997, 31], [1, 1]] as const) {
      const whole = { left: 0, top: 0, width, height }
      expect(shapeInside(whole, width / height)).toEqual(whole)
    }
  })
})
