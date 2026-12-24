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

describe('links', () => {
  type Item = { path: string; contents?: string; hard?: string; symbolic?: string }

  /** 7-Zip can't pack hard links here, so this writes the blocks of a .tar itself. */
  function tar(...items: Item[]): Buffer {
    const blocks = items.flatMap(({ path, contents = '', hard, symbolic }) => {
      const header = Buffer.alloc(512)
      header.write(path)
      header.write('0000644', 100)
      header.write(contents.length.toString(8).padStart(11, '0'), 124)
      header.write('00000000000', 136)
      header.write('        ', 148)
      header.write(hard ? '1' : symbolic ? '2' : '0', 156)
      header.write(hard ?? symbolic ?? '', 157)
      header.write('ustar\x0000', 257)
      const sum = header.reduce((total, byte) => total + byte, 0)
      header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
      const body = Buffer.alloc(Math.ceil(contents.length / 512) * 512)
      body.write(contents)
      return [header, body]
    })
    return Buffer.concat([...blocks, Buffer.alloc(1024)])
  }
  const A = { path: 'dir/a.txt', contents: 'hello' }

  it.each<[string, Item[], Record<string, string>, number]>([
    ['a hard link', [A, { path: 'b.txt', hard: 'dir/a.txt' }], { 'b.txt': 'hello' }, 0],
    ['a hard link to a link', [A, { path: 'b', hard: 'dir/a.txt' }, { path: 'c', hard: 'b' }], { b: 'hello', c: 'hello' }, 0],
    ['./ before names', [A, { path: './b', hard: './dir/a.txt' }], { b: 'hello' }, 0],
    ['a symbolic link', [A, { path: 'dir/b.txt', symbolic: 'a.txt' }], {}, 1],
    ['links that point outside', [A, { path: 'b', hard: '../../x' }, { path: 'c', symbolic: '/etc/passwd' }], {}, 2],
    ['a link with an unsafe name', [A, { path: '../b', hard: 'dir/a.txt' }], {}, 1],
    ['a hard link to nothing', [A, { path: 'b', hard: 'gone.txt' }], {}, 1],
    ['a file below a link', [A, { path: 'd', symbolic: 'dir' }, { path: 'd/c.txt', contents: 'new' }], { 'd/c.txt': 'new' }, 1],
  ])('in a .tar: %s', async (_, items, linked, links) => {
    const result = await open('a.tar', tar(...items))
    expect(result).toMatchObject({ status: 'done', links })
    expect(await contents(result)).toEqual({ 'dir/a.txt': 'hello', ...linked })
  })

  it('does not guess which file a hard link means', async () => {
    const result = await open('a.tar', tar(A, { ...A, contents: 'second' }, { path: 'b', hard: 'dir/a.txt' }))
    expect(result).toMatchObject({ links: 1 })
    expect(await contents(result)).toEqual({ 'dir/a.txt': 'hello', 'dir/a_1.txt': 'second' })
  })

  it('in a .tar.gz, .rar and .7z', async () => {
    const packed = await pack('a.tar.gz', { 'a.tar': tar(A, { path: 'b.txt', hard: 'dir/a.txt' }) })
    expect(await contents(await open('a.tar.gz', packed))).toEqual({ 'dir/a.txt': 'hello', 'b.txt': 'hello' })

    // Made by hand: a.txt, and a hard link, a symbolic link and a copy of it.
    const rar =
      'UmFyIRoHAQDFGjMyAwEAAGRid9UTAgIFBAWkA4amEDYAAQVhLnR4dGhlbGxvoGI74x0CAwoAAACkAwABCGhhcmQu' +
      'dHh0CQUEAAVhLnR4dHJW/08dAgMKAAAApAMAAQhzb2Z0LnR4dAkFAQAFYS50eHTmIa6sHQIDCgAAAKQDAAEIY29w' +
      'eS50eHQJBQUABWEudHh0GbI6NQMFAAA='
    const fromRar = await open('a.rar', Buffer.from(rar, 'base64'))
    expect(fromRar).toMatchObject({ links: 1 })
    expect(await contents(fromRar)).toEqual({ 'a.txt': 'hello', 'hard.txt': 'hello', 'copy.txt': 'hello' })

    const { FS, callMain } = await SevenZip({ print: () => {} })
    FS.writeFile('a.txt', 'hello')
    FS.symlink('a.txt', 'b.txt')
    callMain(['a', '-snl', 'a.7z', 'a.txt', 'b.txt'])
    const from7z = await open('a.7z', FS.readFile('a.7z') as Uint8Array)
    expect(from7z).toMatchObject({ links: 1 })
    expect(await contents(from7z)).toEqual({ 'a.txt': 'hello' })
  })

  it('count for the limit, and do not hide a missing part', async () => {
    const large = { path: 'a', contents: 'x'.repeat(60 * KB) }
    const links = ['b', 'c'].map((path) => ({ path, hard: 'a' }))
    expect(await open('a.tar', tar(large, ...links), 200 * KB)).toMatchObject({ status: 'done' })
    expect(await open('a.tar', tar(large, ...links), 100 * KB)).toEqual({ status: 'large' })
    const cut = tar({ path: 'b', hard: 'a' }, large).subarray(0, 30 * KB)
    expect(await open('a.tar', cut)).toEqual({ status: 'damaged' })
  })
})
