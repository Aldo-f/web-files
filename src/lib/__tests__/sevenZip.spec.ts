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
