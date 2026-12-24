// @vitest-environment node
import SevenZip from '7z-wasm'
import { describe, expect, it } from 'vitest'
import { unpack } from '../sevenZip'

const KB = 1024

const start = (print: (line: string) => void) => SevenZip({ print, printErr: print })

const open = (name: string, contents: Uint8Array, limit = 1024 * KB) =>
  unpack({ file: new File([contents as Uint8Array<ArrayBuffer>], name), name, password: '', limit }, start)

/** Packs files with 7-Zip itself. */
async function pack(name: string, files: Record<string, string | Uint8Array>, ...options: string[]) {
  const { FS, callMain } = await SevenZip({ print: () => {} })
  for (const [path, contents] of Object.entries(files)) FS.writeFile(path, contents)
  callMain(['a', ...options, name, ...Object.keys(files)])
  return FS.readFile(name) as Uint8Array
}

/** What a tar, .7z or other archive gives, as text. */
async function contents(result: Awaited<ReturnType<typeof open>>) {
  if (result.status !== 'done') return result.status
  const files = result.files.map(async ({ path, file }) => [path.join('/'), await file.text()] as const)
  return Object.fromEntries(await Promise.all(files))
}

describe('the limit of what is unpacked', () => {
  const zeros = new Uint8Array(400 * KB)

  it.each(['a.bz2', 'a.xz', 'a.gz'])('counts what comes out of %s, not what it says', async (name) => {
    const packed = await pack(name, { a: zeros })
    if (name.endsWith('.gz')) packed.set([5, 0, 0, 0], packed.length - 4)
    expect(packed.length).toBeLessThan(2 * KB)
    expect(await open(name, packed, 100 * KB)).toEqual({ status: 'large' })
  })

  it('applies to a .tar.bz2 too, and lets smaller files through', async () => {
    const tar = await pack('a.tar', { 'a.bin': zeros })
    const packed = await pack('a.tar.bz2', { 'a.tar': tar })
    expect(await open('a.tar.bz2', packed, 100 * KB)).toEqual({ status: 'large' })
    expect(await open('a.tar.bz2', packed)).toMatchObject({ status: 'done', files: [{ path: ['a.bin'] }] })
    expect(await contents(await open('b.txt.bz2', await pack('b.txt.bz2', { 'b.txt': 'hello' })))).toEqual({
      'b.txt': 'hello',
    })
  })
})

describe('a .gz', () => {
  const noise = Uint8Array.from({ length: 20 * KB }, (_, i) => (i * i * 31) >> 3)
  const cut = (packed: Uint8Array) => packed.slice(0, packed.length / 2)
  const longer = (packed: Uint8Array) => Buffer.concat([packed, Buffer.from('junkjunk')])

  it('is damaged when a part is missing, not too large', async () => {
    const tar = await pack('a.tar', { 'a.bin': noise })
    for (const packed of [await pack('a.tar.gz', { 'a.tar': tar }), await pack('a.tar.gz', { 'a.tar': noise })]) {
      const half = cut(packed)
      // Large when read as a size, as nearly always.
      half.fill(0xff, -4)
      expect(await open('a.tar.gz', half)).toEqual({ status: 'damaged' })
    }
  })

  it('opens with extra bytes at the end', async () => {
    const text = longer(await pack('a.txt.gz', { 'a.txt': 'hello' }))
    expect(await contents(await open('a.txt.gz', text))).toEqual({ 'a.txt': 'hello' })
    const tar = longer(await pack('a.tar.gz', { 'a.tar': await pack('a.tar', { 'b.txt': 'inside' }) }))
    expect(await contents(await open('a.tar.gz', tar))).toEqual({ 'b.txt': 'inside' })
  })

  it('is damaged when its contents are wrong, also with extra bytes', async () => {
    const packed = await pack('a.txt.gz', { 'a.txt': 'hello' })
    // The checksum.
    packed[packed.length - 8]! ^= 1
    expect(await open('a.txt.gz', packed)).toEqual({ status: 'damaged' })
    expect(await open('a.txt.gz', longer(packed))).toEqual({ status: 'damaged' })
  })
})
