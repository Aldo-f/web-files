// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { jpgColours, withoutDetails } from '../imageHead'
import { isWorthwhile, undoPredictor } from '../pdfSmaller'

const undo = (data: number[], predictor: number, colours: number, columns: number) =>
  [...undoPredictor(Uint8Array.from(data), predictor, colours, columns)]

describe('pictures stored without loss', () => {
  it('can have rows that are stored as in a PNG', () => {
    const rows = [[0, 10, 20, 30], [1, 5, 5, 5], [2, 1, 1, 1], [3, 4, 4, 4], [4, 1, 1, 1]].flat()
    expect(undo(rows, 15, 1, 3)).toEqual([10, 20, 30, 5, 10, 15, 6, 11, 16, 7, 13, 18, 8, 14, 19])
  })

  it('compare a colour with the same colour of the pixel before it', () => {
    const rows = [1, 100, 200, 250, 1, 1, 10]
    expect(undo(rows, 11, 3, 2)).toEqual([100, 200, 250, 101, 201, 4])
    expect(undo([100, 200, 250, 1, 1, 10, 7, 8, 9, 1, 1, 1], 2, 3, 2)).toEqual([100, 200, 250, 101, 201, 4, 7, 8, 9, 8, 9, 10])
  })

  it('can be stored as they are', () => {
    expect(undo([1, 2, 3], 1, 1, 3)).toEqual([1, 2, 3])
  })
})

describe('JPGs', () => {
  const jpg = (colours: number) =>
    Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe2, 0, 14, ...Buffer.from('ICC_PROFILE\0'),
      0xff, 0xc4, 0, 3, 0, 0xff, 0xc2, 0, 8, 8, 0, 1, 0, 1, colours, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9,
    ])

  it('tell how many colours they have', () => {
    expect([1, 3, 4].map((colours) => jpgColours(jpg(colours)))).toEqual([1, 3, 4])
    expect(jpgColours(Uint8Array.from([0xff, 0xd8, 0xff]))).toBe(0)
  })

  it('can lose their colour profile, because the PDF has its own', () => {
    const holdsProfile = (bytes: Uint8Array) => Buffer.from(bytes).includes('ICC_PROFILE')
    expect(holdsProfile(withoutDetails(jpg(3)))).toBe(true)
    expect(holdsProfile(withoutDetails(jpg(3), false))).toBe(false)
  })
})

it('only calls a file smaller when that helps', () => {
  expect([80, 90, 95, 120].map((after) => isWorthwhile(100, after))).toEqual([true, true, false, false])
})
