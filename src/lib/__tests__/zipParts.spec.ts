// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import SevenZip from '../../../vendor/7-zip/7zz.js'
import { describe, expect, it } from 'vitest'
import { cutInPieces, findPieces, freeForPieces, pieceInName, splitZip } from '../zipParts'

const KB = 1024
const noise = (size: number) => new Uint8Array(randomBytes(size))

async function makeZip(files: Record<string, Uint8Array<ArrayBuffer>>, options = {}) {
  const writer = new ZipWriter(new BlobWriter(), options)
  await writer.add('empty/', undefined, { directory: true })
  for (const [name, contents] of Object.entries(files)) await writer.add(name, new Uint8ArrayReader(contents))
  return writer.close()
}

/** The files of all zips together. */
async function readAll(zips: Blob[], options = {}) {
  const found: Record<string, Uint8Array> = {}
  for (const zip of zips) {
    for (const entry of await new ZipReader(new BlobReader(zip), { checkSignature: true, ...options }).getEntries()) {
      if (!entry.directory) found[entry.filename] = await entry.getData(new Uint8ArrayWriter())
    }
  }
  return found
}

async function testWith7Zip(zip: Blob, password = ''): Promise<unknown> {
  const { FS, callMain } = await SevenZip({ print: () => {}, printErr: () => {} })
  FS.writeFile('part.zip', new Uint8Array(await zip.arrayBuffer()))
  return callMain(['t', `-p${password}`, 'part.zip'])
}

describe('splitZip', () => {
  const photos = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`work/photo ${index}.jpg`, noise(30 * KB)]))

  it.each([['', {}], ['with a password', { password: 'Code 1', encryptionStrength: 3 }]])(
    'makes ordinary zips that stay below the limit %s',
    async (_, options) => {
      const { parts, tooLarge } = await splitZip(await makeZip(photos, options), 100 * KB)
      expect(tooLarge).toEqual([])
      expect(parts).toHaveLength(4)
      for (const part of parts) {
        expect(part.size).toBeLessThanOrEqual(100 * KB)
        expect(await testWith7Zip(part, 'Code 1')).toBe(0)
      }
      expect(await readAll(parts, options)).toEqual(photos)
    },
  )

  it('counts the compressed size, and the names of many small files', async () => {
    const text = { 'a.txt': new Uint8Array(500 * KB), 'b.txt': new Uint8Array(500 * KB) }
    expect((await splitZip(await makeZip(text), 100 * KB)).parts).toHaveLength(1)
    const small = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`${'é'.repeat(100)}${index}`, noise(1)]))
    const { parts } = await splitZip(await makeZip(small), 50 * KB)
    expect(Math.max(...parts.map(({ size }) => size))).toBeLessThanOrEqual(50 * KB)
    expect(await readAll(parts)).toEqual(small)
  })

  it('tells which files are too large for a part', async () => {
    const zip = await makeZip({ 'work/film.mp4': noise(101 * KB), 'a.jpg': noise(KB) })
    const { parts, tooLarge } = await splitZip(zip, 100 * KB)
    expect(tooLarge).toEqual(['work/film.mp4'])
    expect(Object.keys(await readAll(parts))).toEqual(['a.jpg'])
    expect((await splitZip(await makeZip({ 'film.mp4': noise(101 * KB) }), 100 * KB)).parts).toEqual([])
  })
})

describe('pieces', () => {
  it('that 7-Zip made are joined in the right order', async () => {
    const { FS, callMain } = await SevenZip({ print: () => {} })
    const film = noise(1100 * KB)
    FS.writeFile('film.mp4', film)
    callMain(['a', '-v100k', '-mx0', 'film.7z', 'film.mp4'])
    const { pieces, missing } = findPieces(FS.readdir('.').reverse(), 'film.7z')
    expect(missing).toEqual([])
    expect(pieces).toHaveLength(12)
    FS.writeFile('joined.7z', new Uint8Array(await new Blob(pieces.map((name) => FS.readFile(name) as Uint8Array<ArrayBuffer>)).arrayBuffer()))
    callMain(['x', 'joined.7z', '-oout'])
    expect(Buffer.from(FS.readFile('out/film.mp4') as Uint8Array).equals(film)).toBe(true)
  })

  it('are cut so that together they are the same file', async () => {
    const film = noise(250 * KB)
    const pieces = cutInPieces(new Blob([film]), 100 * KB)
    expect(pieces.map(({ size }) => size / KB)).toEqual([100, 100, 50])
    expect(Buffer.from(await new Blob(pieces).arrayBuffer()).equals(film)).toBe(true)
  })

  it('that are missing are named', () => {
    expect(findPieces(['a.mp4.004', 'b.mp4.002', 'a.mp4.002'], 'a.mp4')).toEqual({
      pieces: ['a.mp4.002', 'a.mp4.004'],
      missing: ['a.mp4.001', 'a.mp4.003'],
    })
  })

  it('are recognised by their name', () => {
    expect(pieceInName('a.mp4.012')).toEqual({ base: 'a.mp4', number: 12 })
    expect(pieceInName('a.mp4.1000')).toEqual({ base: 'a.mp4', number: 1000 })
    for (const name of ['a.mp4', 'a.000', '.001', 'a.0001', 'a.20241225']) expect(pieceInName(name)).toBeNull()
  })

  it('get a name that no other piece has', () => {
    const taken = new Set(['a.mp4.002', 'a (2).mp4.001'])
    expect(freeForPieces('a.mp4', 2, (name) => taken.has(name))).toBe('a (3).mp4')
    expect(freeForPieces('a.mp4', 1, (name) => taken.has(name))).toBe('a.mp4')
  })
})
