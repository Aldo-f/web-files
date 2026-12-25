// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { hasFrames } from '../animated'
import { canConvert, fitInside } from '../convert'

/** Writes as many bytes as a picture of this size would have. */
const encoder = (full: number, least = 0) => {
  const tries: [number, number][] = []
  const encode = async (scale: number, quality: number) => {
    tries.push([scale, quality])
    return new Blob([new Uint8Array(Math.max(least, Math.round(full * scale * scale * quality)))])
  }
  return { tries, encode }
}

describe('a largest file size', () => {
  it('uses the best quality that fits', async () => {
    const { tries, encode } = encoder(1000)
    expect((await fitInside(860, 'image/jpeg', encode))!.size).toBe(850)
    expect(tries).toEqual([[1, 0.92], [1, 0.85]])
  })

  it.each([600, 100, 10, 2])('makes the picture smaller when a lower quality is not enough for %i bytes', async (most) => {
    const { tries, encode } = encoder(1000)
    const { size } = (await fitInside(most, 'image/jpeg', encode))!
    expect(size).toBeLessThanOrEqual(most)
    // Not much smaller than it has to be.
    expect(size).toBeGreaterThan(most * 0.4)
    expect(tries.length).toBeLessThan(10)
  })

  it('only changes the size of a PNG', async () => {
    const { tries, encode } = encoder(1000)
    expect((await fitInside(500, 'image/png', encode))!.size).toBeLessThanOrEqual(500)
    expect(tries.every(([, quality]) => quality === 1)).toBe(true)
  })

  it('gives up when nothing is small enough', async () => {
    expect(await fitInside(10, 'image/webp', encoder(1000, 50).encode)).toBeNull()
  })
})

describe('pictures with several frames', () => {
  const colors = [0, 0, 0, 0x2c, 9, 9]
  const head = [...Buffer.from('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, ...colors]
  const frame = [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x2c, 1, 0]
  const file = (...bytes: number[]) => new Blob([Uint8Array.from(bytes)])

  it('counts the frames of a GIF', async () => {
    expect(await hasFrames(file(...head, ...frame, 0x3b))).toBe(false)
    expect(await hasFrames(file(...head, ...frame, ...frame, 0x3b))).toBe(true)
    expect(await hasFrames(file(...head, ...frame.slice(0, 12)))).toBe(false)
  })

  it('knows an animated AVIF', async () => {
    const avif = (brand: string) => file(0, 0, 0, 28, ...Buffer.from(`ftyp${brand}`), ...new Array(16).fill(0))
    expect(await hasFrames(avif('avis'))).toBe(true)
    expect(await hasFrames(avif('avif'))).toBe(false)
    expect(await hasFrames(file())).toBe(false)
  })
})

it('offers converting for pictures only', () => {
  for (const name of ['a.JPG', 'a.jpeg', 'a.jfif', 'a.png', 'a.webp', 'a.bmp', 'a.gif', 'a.avif']) expect(canConvert(name)).toBe(true)
  for (const name of ['a.svg', 'a.pdf', 'a.jpg.exe', 'jpg']) expect(canConvert(name)).toBe(false)
})
