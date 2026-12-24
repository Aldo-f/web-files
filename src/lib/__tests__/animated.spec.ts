import { expect, it } from 'vitest'
import { isAnimated } from '../animated'

const number = (value: number) => [value >>> 24, (value >> 16) & 255, (value >> 8) & 255, value & 255]
const letters = (text: string) => [...text].map((letter) => letter.charCodeAt(0))
const chunk = (kind: string, data: number[]) => [...number(data.length), ...letters(kind), ...data, 0, 0, 0, 0]
const png = (...chunks: number[][]) =>
  new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...chunk('IHDR', Array(13).fill(1)), ...chunks.flat()])])
const webp = (kind: string, flags: number) =>
  new Blob([new Uint8Array([...letters('RIFF'), 0, 0, 0, 0, ...letters('WEBP'), ...letters(kind), 10, 0, 0, 0, flags, ...Array(9).fill(0)])])

const frames = (count: number) => chunk('acTL', [...number(count), ...number(0)])
const picture = chunk('IDAT', Array(30).fill(7))

it('knows an animated PNG from a still one', async () => {
  expect(await isAnimated(png(chunk('iCCP', Array(900).fill(1)), frames(3), picture))).toBe(true)
  expect(await isAnimated(png(picture))).toBe(false)
  expect(await isAnimated(png(picture, frames(3)))).toBe(false)
  // One frame, next to a picture for programs that can't show animations.
  expect(await isAnimated(png(frames(1), picture))).toBe(false)
})

it('knows an animated WebP from a still one', async () => {
  expect(await isAnimated(webp('VP8X', 0b0001_0010))).toBe(true)
  expect(await isAnimated(webp('VP8X', 0b0001_0000))).toBe(false)
  expect(await isAnimated(webp('VP8 ', 0b10))).toBe(false)
})

it('takes other and damaged files for still ones', async () => {
  expect(await isAnimated(new Blob([]))).toBe(false)
  expect(await isAnimated(new Blob(['a'.repeat(100)]))).toBe(false)
  expect(await isAnimated(png([255, 255, 255, 255, ...letters('tEXt'), 1, 2, 3]))).toBe(false)
})
