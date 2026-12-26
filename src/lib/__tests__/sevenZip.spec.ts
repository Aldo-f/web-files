// @vitest-environment node
import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import SevenZip from '../../../vendor/7-zip/7zz.js'
import { describe, expect, it, vi } from 'vitest'
import { isArchive, openArchive } from '../archives'
import { fileEntry, type FileEntry, type Folder } from '../folders'
import { findRisks, nameRisk } from '../risk'
import { unpack, type UnpackRequest } from '../sevenZip'
import { sample, type SampleName } from './archiveSamples'

const KB = 1024

/** Made by hand: a.txt, and a hard link, a symbolic link and a copy of it. */
const RAR = Buffer.from(
  'UmFyIRoHAQDFGjMyAwEAAGRid9UTAgIFBAWkA4amEDYAAQVhLnR4dGhlbGxvoGI74x0CAwoAAACkAwABCGhhcmQu' +
  'dHh0CQUEAAVhLnR4dHJW/08dAgMKAAAApAMAAQhzb2Z0LnR4dAkFAQAFYS50eHTmIa6sHQIDCgAAAKQDAAEIY29w' +
  'eS50eHQJBQUABWEudHh0GbI6NQMFAAA=',
  'base64',
)

const start = (print: (line: string) => void) => SevenZip({ print, printErr: print })

const worker = vi.hoisted(() => ({ used: 0, limit: Infinity }))

vi.mock('../sevenZip.worker?worker&inline', () => ({
  default: class {
    onmessage?: (event: { data: unknown }) => void
    async postMessage(request: UnpackRequest) {
      worker.used++
      const limit = Math.min(request.limit, worker.limit)
      this.onmessage?.({ data: await unpack({ ...request, limit }, start) })
    }
    terminate() {}
  },
}))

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

    const fromRar = await open('a.rar', RAR)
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

describe('an archive with a problem in some files', () => {
  /** Text that doesn't compress much, so every file has its own part of the archive. */
  const text = (name: string) =>
    Array.from({ length: 300 }, (_, i) => createHash('md5').update(`${name}${i}`).digest('hex')).join('\n')
  const FILES = Object.fromEntries(['a.txt', 'b.txt', 'c.txt'].map((name) => [name, text(name)]))
  const only = (...names: string[]) => Object.fromEntries(names.map((name) => [name, FILES[name]]))
  const damaged = (path: string) => ({ path, problem: 'damaged' })

  function wreck(packed: Uint8Array, part: number) {
    const start = Math.floor(packed.length * part)
    return packed.fill(0x55, start, start + 20)
  }

  /** Changes the number of the compression method in the first files, and the checksums over it. */
  function withUnknownMethod(packed: Uint8Array, count: number) {
    const data = Buffer.from(packed)
    const start = 32 + Number(data.readBigUInt64LE(12))
    const header = data.subarray(start, start + Number(data.readBigUInt64LE(20)))
    const lzma = Buffer.from('23030101', 'hex')
    for (let at = header.indexOf(lzma), i = 0; at >= 0 && i < count; at = header.indexOf(lzma, at + 1), i++) {
      header[at + 3] = 0x77
    }
    data.writeUInt32LE(crc32(header), 28)
    data.writeUInt32LE(crc32(data.subarray(12, 32)), 8)
    return data
  }

  it.each(['-mx=1', '-mx=0'])('shows the other files and names the damaged one (%s)', async (level) => {
    const result = await open('a.7z', wreck(await pack('a.7z', FILES, '-ms=off', level), 0.5))
    expect(result).toMatchObject({ failed: [damaged('b.txt')] })
    expect(await contents(result)).toEqual(only('a.txt', 'c.txt'))
  })

  it('leaves out everything after the damage when files are packed as one', async () => {
    const result = await open('a.7z', wreck(await pack('a.7z', FILES, '-mx=1'), 0.5))
    expect(result).toMatchObject({ failed: [damaged('b.txt'), damaged('c.txt')] })
    expect(await contents(result)).toEqual(only('a.txt'))
  })

  it('refuses it when nothing is left or the list of files is damaged', async () => {
    expect(await open('a.7z', wreck(await pack('a.7z', FILES, '-mx=1'), 0.01))).toEqual({ status: 'damaged' })
    expect(await open('a.7z', (await pack('a.7z', FILES)).slice(0, 9000))).toEqual({ status: 'damaged' })
    const tar = await pack('a.tar', FILES)
    expect(await open('a.7z', wreck(await pack('a.7z', { 'a.tar': tar }), 0.5))).toEqual({ status: 'damaged' })
  })

  it('does not call an unknown method damaged', async () => {
    const packed = await pack('a.7z', FILES, '-ms=off', '-mx=1', '-m0=lzma', '-mhc=off')
    const result = await open('a.7z', withUnknownMethod(packed, 1))
    expect(result).toMatchObject({ failed: [{ path: 'a.txt', problem: 'unsupported' }] })
    expect(await contents(result)).toEqual(only('b.txt', 'c.txt'))
    expect(await open('a.7z', withUnknownMethod(packed, 3))).toEqual({ status: 'unsupported' })
  })

  it('never shows a damaged file under another name', async () => {
    // Two files called b.txt. The damaged one is unpacked as "b_1.txt".
    const { FS, callMain } = await SevenZip({ print: () => {} })
    for (const [name, value] of Object.entries(FILES)) FS.writeFile(name, value)
    callMain(['a', '-ms=off', '-mx=1', 'a.7z', 'a.txt', 'b.txt', 'c.txt'])
    callMain(['rn', '-ms=off', 'a.7z', 'c.txt', 'b.txt'])
    const packed = FS.readFile('a.7z') as Uint8Array
    const whole = await contents(await open('a.7z', packed.slice()))
    expect(Object.keys(whole)).toEqual(['a.txt', 'b.txt', 'b_1.txt'])
    expect(await open('a.7z', wreck(packed, 0.8))).toEqual({ status: 'damaged' })
  })
})

describe('a .zip with another compression method', () => {
  const FILES = { 'a.txt': 'hello '.repeat(200), 'b.txt': 'bye '.repeat(200) }

  async function read(folder: Folder): Promise<Record<string, string>> {
    const files = (await folder.list()) as FileEntry[]
    return Object.fromEntries(await Promise.all(files.map(async (file) => [file.name, await (await file.read()).text()])))
  }
  const openZip = (packed: Uint8Array, password?: string) => {
    worker.used = 0
    return openArchive(new File([packed as Uint8Array<ArrayBuffer>], 'a.zip'), 'a.zip', { password })
  }

  it.each(['LZMA', 'BZip2', 'PPMd', 'XZ'])('opens, and can be saved: %s', async (method) => {
    const zip = await openZip(await pack('a.zip', FILES, `-mm=${method}`))
    expect(await read(zip.root)).toEqual(FILES)
    expect(zip).toMatchObject({ isZip: true, links: 0, failed: [] })

    const saved = await openZip(new Uint8Array(await (await (await zip.toFile()).read()).arrayBuffer()))
    expect(await read(saved.root)).toEqual(FILES)
    expect(worker.used).toBe(0)
  })

  it.each(['Copy', 'Deflate', 'Deflate64'])('is read without 7-Zip when that is possible: %s', async (method) => {
    const zip = await openZip(await pack('a.zip', FILES, `-mm=${method}`))
    expect(await read(zip.root)).toEqual(FILES)
    expect(worker.used).toBe(0)
  })

  it('asks for the password first', async () => {
    const packed = await pack('a.zip', FILES, '-mm=LZMA', '-ppass', '-mem=AES256')
    await expect(openZip(packed)).rejects.toMatchObject({ problem: 'password' })
    const zip = await openZip(packed, 'pass')
    expect(await read(zip.root)).toEqual(FILES)
    expect(zip.hasPassword).toBe(true)
  })

  it('gives the right reason without WebAssembly', async () => {
    const packed = await pack('a.zip', FILES, '-mm=LZMA')
    vi.stubGlobal('WebAssembly', undefined)
    const opening = openZip(packed)
    await expect(opening).rejects.toMatchObject({ problem: 'unsupported' })
    vi.unstubAllGlobals()
  })

  it('keeps a .tar inside as a file', async () => {
    const zip = await openZip(await pack('a.zip', { 'a.tar': await pack('a.tar', FILES) }, '-mm=LZMA'))
    expect(await zip.root.names()).toEqual(['a.tar'])
  })

  it('leaves out only those files when it is too large to unpack, and then never replaces the zip', async () => {
    const { FS, callMain } = await SevenZip({ print: () => {} })
    for (const [name, contents] of Object.entries(FILES)) FS.writeFile(name, contents)
    callMain(['a', 'a.zip', 'a.txt'])
    callMain(['a', '-mm=LZMA', 'a.zip', 'b.txt'])
    const mixed = FS.readFile('a.zip') as Uint8Array
    expect(await read((await openZip(mixed.slice())).root)).toEqual(FILES)

    worker.limit = 1000
    const zip = await openZip(mixed.slice())
    expect(await read(zip.root)).toEqual({ 'a.txt': FILES['a.txt'] })
    expect(zip).toMatchObject({ isZip: false, failed: [{ path: 'b.txt', problem: 'unsupported' }] })
    await expect(openZip(await pack('a.zip', FILES, '-mm=LZMA'))).rejects.toMatchObject({ problem: 'large' })
    worker.limit = Infinity
  })

  it('never replaces a zip with a damaged file in it', async () => {
    const packed = await pack('a.zip', FILES, '-mm=BZip2')
    // In the contents of a.txt, after the 30 bytes of its header and its name.
    packed.fill(0x55, 50, 60)
    const zip = await openZip(packed)
    expect(await read(zip.root)).toEqual({ 'b.txt': FILES['b.txt'] })
    expect(zip).toMatchObject({ isZip: false, failed: [{ path: 'a.txt', problem: 'damaged' }] })
  })
})

describe('an archive with another name than its contents', () => {
  const openAs = (name: string, packed: Uint8Array | string) =>
    openArchive(new File([packed as Uint8Array<ArrayBuffer>], name), name)
  const problemOf = (name: string, packed: Uint8Array | string) =>
    openAs(name, packed).then(() => null, ({ problem, part }) => ({ problem, number: part?.number }))

  it('opens by its contents, and becomes a new zip unless it is one', async () => {
    const files = { 'a.txt': 'a' }
    expect(await (await openAs('a.zip', RAR)).root.names()).toContain('a.txt')
    expect(await openAs('a.zip', RAR)).toMatchObject({ isZip: false })
    expect(await openAs('a.zip', await pack('a.7z', files))).toMatchObject({ isZip: false })
    for (const name of ['a.rar', 'a.zipx', 'a.cbz', 'a.epub', 'a.jar', 'a.docx']) {
      const zip = await openAs(name, await pack('a.zip', files))
      expect(zip).toMatchObject({ isZip: true })
      expect(await zip.root.names()).toEqual(['a.txt'])
    }
  })

  it('says that the other parts are needed', async () => {
    const zip = await pack('a.zip', { 'a.txt': 'a' })
    const last = zip.slice()
    // The number of this disk, in the record at the end.
    last[last.length - 22 + 4] = 1
    const volume = Uint8Array.from(RAR)
    volume[15] = 1
    expect(await problemOf('x.zip', last)).toEqual({ problem: 'split', number: null })
    expect(await problemOf('x.rar', volume)).toEqual({ problem: 'split', number: null })
    expect(await problemOf('x.part1.rar', volume)).toEqual({ problem: 'split', number: 1 })
    for (const name of ['x.zip.001', 'x.7z.001', 'x.z01']) {
      expect(await problemOf(name, zip.slice(0, 50))).toEqual({ problem: 'split', number: 1 })
    }
  })

  it('tells a web page from a damaged archive', async () => {
    expect(await problemOf('download.zip', '<!DOCTYPE html><title>Log in</title>')).toMatchObject({ problem: 'webPage' })
    const zip = await pack('a.zip', { 'a.txt': 'a' })
    expect(await problemOf('a.zip', zip.slice(0, -10))).toMatchObject({ problem: 'damaged' })
    expect(await problemOf('a.zip', 'x'.repeat(200))).toMatchObject({ problem: 'damaged' })
    const packed = await pack('a.7z', { 'a.txt': 'a' })
    expect(await problemOf('a.7z', packed.slice(0, 60))).toMatchObject({ problem: 'damaged' })
  })

  it('keeps the first file of an e-book first', async () => {
    const epub = await pack('a.zip', { mimetype: 'application/epub+zip', 'a.txt': 'a' }, '-mx0')
    const zip = await openAs('a.epub', epub)
    await zip.root.createFolder('new')
    const saved = await (await zip.toFile()).read()
    // Not as one text: some times of saving are two bytes that read as one character.
    expect(await saved.slice(30, 38).text()).toBe('mimetype')
  })
})

describe('other archives that 7-Zip can read', () => {
  const FILES = { 'a.txt': 'hello', 'dir/b.txt': 'world' }

  async function read(folder: Folder, path = ''): Promise<Record<string, string>> {
    const found: Record<string, string> = {}
    for (const item of await folder.list()) {
      if (item.kind === 'directory') Object.assign(found, await read(await item.open(), `${path}${item.name}/`))
      else found[path + item.name] = await (await item.read()).text()
    }
    return found
  }

  it.each<[SampleName, Record<string, string>]>([
    ['x.iso', FILES], ['x.cab', FILES], ['x.cpio', FILES], ['x.deb', FILES], ['x.arj', FILES], ['x.lzh', FILES],
    ['x.tar.zst', FILES], ['x.tzst', FILES], ['x.tbz', FILES], ['x.tpz', FILES], ['x.tlz', FILES],
    ['x.rpm', { 'usr/a.txt': 'hello', 'usr/b.txt': 'world' }], ['x.wim', { 'a.txt': 'hello' }],
    ['a.txt.zst', { 'a.txt': 'hello' }], ['a.txt.lzma', { 'a.txt': 'hello' }], ['a.txt.z', { 'a.txt': 'hello' }],
  ])('opens %s, which becomes a new zip', async (name, files) => {
    const file = new File([sample(name)], name)
    expect(isArchive(fileEntry(file))).toBe(true)
    const archive = await openArchive(file, name)
    expect(archive).toMatchObject({ isZip: false, failed: [] })
    expect(await read(archive.root)).toEqual(files)
    const zip = await openArchive(await (await archive.toFile('new.zip')).read(), 'new.zip')
    expect(await read(zip.root)).toEqual(files)
  })

  it('opens comic books and .jar by their contents', async () => {
    const files = { '1.txt': 'page' }
    for (const [name, packed, isZip] of [
      ['a.cb7', await pack('a.7z', files), false],
      ['a.cbr', await pack('a.zip', files), true],
      ['a.jar', await pack('a.zip', files), true],
    ] as const) {
      const archive = await openArchive(new File([packed as Uint8Array<ArrayBuffer>], name), name)
      expect(archive.isZip).toBe(isZip)
      expect(await read(archive.root)).toEqual(files)
    }
    expect((await openArchive(new File([RAR], 'a.cbr'), 'a.cbr')).isZip).toBe(false)
  })

  it('are checked for suspicious files inside, and a .jar keeps its warning', async () => {
    const packed = await pack('a.wim', { 'photo.jpg.exe': 'x', 'a.txt': 'a' })
    const { root } = await openArchive(new File([packed as Uint8Array<ArrayBuffer>], 'a.wim'), 'a.wim')
    expect((await findRisks(await root.list(), true)).findings).toMatchObject([{ path: 'photo.jpg.exe' }])
    expect(nameRisk('a.jar')).toMatchObject({ reason: 'program' })
  })

  it('leaves a .tar in a .wim as it is, but not in a .7z', async () => {
    const tar = await pack('a.tar', { 'a.txt': 'hello' })
    expect(await contents(await open('a.wim', await pack('a.wim', { 'a.tar': tar })))).toHaveProperty('a.tar')
    expect(await contents(await open('a.7z', await pack('a.7z', { 'a.tar': tar })))).toEqual({ 'a.txt': 'hello' })
  })

  it.each(['zeros.zst', 'zeros.lzma'] as const)('stops when too much comes out of %s', async (name) => {
    expect(await open(name, sample(name), 100 * KB)).toEqual({ status: 'large' })
  })
})
