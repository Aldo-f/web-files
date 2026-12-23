import { describe, expect, it } from 'vitest'
import { handlePlace, handleSide, TARGET, type Box } from '../handlePlace'

const page = { width: 300, height: 400 }
const item = (x: number, y: number, width = 40, height = 15): Box => ({ x, y, width, height })

describe('the handle to resize', () => {
  it('is outside the lower right corner when there is room', () => {
    expect(handleSide(item(100, 100), page)).toEqual({ right: true, below: true, from: 'corner' })
  })

  it.each([
    ['in the middle', item(100, 100)],
    ['that is very small', item(100, 100, 5, 2)],
    ['at the right', item(255, 100)],
    ['at the bottom', item(100, 385)],
    ['in the lower right corner', item(260, 385)],
    ['in the upper left corner', item(0, 0)],
    ['as wide as the page', item(0, 100, 300, 20)],
    ['wider than the page', item(5, 100, 900, 20)],
    ['as high as the page', item(100, 0, 40, 400)],
    ['partly below the page', item(294, 392)],
  ])('is on the page and does not cover an item %s', (_, box) => {
    const place = handlePlace(box, handleSide(box, page), page)
    expect(place.x).toBeGreaterThanOrEqual(0)
    expect(place.y).toBeGreaterThanOrEqual(0)
    expect(place.x + TARGET).toBeLessThanOrEqual(page.width)
    expect(place.y + TARGET).toBeLessThanOrEqual(page.height)
    const isBeside = place.x >= box.x + box.width || place.x + TARGET <= box.x
    const isAbove = place.y >= box.y + box.height || place.y + TARGET <= box.y
    expect(isBeside || isAbove).toBe(true)
  })

  it('stays on the page when nothing is free', () => {
    const box = item(0, 0, 300, 400)
    expect(handlePlace(box, handleSide(box, page), page)).toEqual({ x: 276, y: 376 })
  })
})
