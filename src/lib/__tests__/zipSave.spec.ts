// @vitest-environment node
import SevenZip from '7z-wasm'
import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter, type Entry, type ZipWriterAddDataOptions } from '@zip.js/zip.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileEntry } from '../folders'
import type { Progress } from '../operations'
import { readable, ZipArchive, zipFile } from '../zip'

const OLD = new Date(2021, 2, 4, 12, 30)
const LONG = 'some text that gets smaller. '.repeat(200)

interface Item extends ZipWriterAddDataOptions {
  name: string
  text?: string
}

async function makeZip(items: Item[], comment = ''): Promise<File> {
  const writer = new ZipWriter(new BlobWriter())
  for (const { name, text, ...options } of items) {
    await writer.add(name, options.directory ? undefined : new TextReader(text ?? name), { lastModDate: OLD, ...options })
  }
  return new File([await writer.close(new TextEncoder().encode(comment))], 'old.zip')
}

/** What Linux and macOS programs put in a zip of a project. */
const project = () =>
  makeZip(
    [
      { name: 'docs/', directory: true, unixMode: 0o40755 },
      { name: 'docs/readme.txt', text: 'old', comment: 'start here' },
      { name: 'run.sh', text: LONG, unixMode: 0o100755, comment: 'starts it' },
      { name: 'link', text: 'docs/readme.txt', unixMode: 0o120777 },
    ],
    'made by hand',
  )

const edit = (archive: ZipArchive, path: string[], text: string) =>
  archive.root.descend(path.slice(0, -1)).put(path.at(-1)!, fileEntry(new File([text], path.at(-1)!)))

const save = async (archive: ZipArchive) => (await archive.toFile()).read()

async function read(file: File) {
  const reader = new ZipReader(new BlobReader(file))
  const entries = new Map((await reader.getEntries()).map((entry) => [entry.filename, entry]))
  return { entries, comment: new TextDecoder().decode(reader.comment) }
}

/** The bytes as they are in the zip. */
async function packed(entry: Entry | undefined) {
  if (!entry || entry.directory) throw new Error('Not a file')
  return new Uint8Array(await (await entry.getData(new BlobWriter(), { passThrough: true })).arrayBuffer())
}

async function contents(entry: Entry | undefined, password?: string) {
  if (!entry || entry.directory) throw new Error('Not a file')
  return (await entry.getData(new BlobWriter(), { password, checkSignature: true })).text()
}

/** Changes one byte in the contents of a file that is stored as it is. */
async function damage(file: File, text: string): Promise<File> {
  const bytes = Buffer.from(await file.arrayBuffer())
  const place = bytes.indexOf(text)
  bytes[place] = bytes[place]! ^ 1
  return new File([bytes], file.name)
}

describe('saving a zip after one edit', () => {
  it('keeps everything about the other files', async () => {
    const original = await project()
    const archive = await ZipArchive.open(original)
    await edit(archive, ['docs', 'readme.txt'], 'new')
    const before = await read(original)
    const after = await read(await save(archive))

    expect(after.comment).toBe('made by hand')
    expect([...after.entries.keys()].sort()).toEqual([...before.entries.keys()].sort())
    for (const name of ['docs/', 'run.sh', 'link']) {
      const [old, kept] = [before.entries.get(name)!, after.entries.get(name)!]
      expect(kept.lastModDate, name).toEqual(old.lastModDate)
      expect(kept.unixMode, name).toBe(old.unixMode)
      expect(kept.comment, name).toBe(old.comment)
      if (!old.directory) expect(await packed(kept), name).toEqual(await packed(old))
    }
    expect(after.entries.get('link')!.symlink).toBe(true)
  })

  it('gives the edited file and new files the usual properties', async () => {
    const archive = await ZipArchive.open(await project())
    await edit(archive, ['run.sh'], 'new')
    await edit(archive, ['added.txt'], 'added')
    await archive.root.createFolder('new')
    const { entries } = await read(await save(archive))
    const plain = await read(await makeZip([{ name: 'a.txt' }]))
    for (const name of ['run.sh', 'added.txt']) {
      expect(entries.get(name)!.comment).toBe('')
      expect(entries.get(name)!.unixMode).toBe(plain.entries.get('a.txt')!.unixMode)
    }
    expect(await contents(entries.get('run.sh'))).toBe('new')
    expect(entries.get('new/')!.lastModDate.getTime()).toBeGreaterThan(OLD.getTime())
  })

  it('copies a damaged file as it is, so the edit is not lost', async () => {
    const original = await damage(await makeZip([{ name: 'bad.txt', text: 'damaged contents', level: 0 }, { name: 'a.txt' }]), 'damaged contents')
    const archive = await ZipArchive.open(original)
    await edit(archive, ['a.txt'], 'new')
    const { entries } = await read(await save(archive))
    expect(await contents(entries.get('a.txt'))).toBe('new')
    expect(await packed(entries.get('bad.txt'))).toEqual(await packed((await read(original)).entries.get('bad.txt')))
    await expect(contents(entries.get('bad.txt'))).rejects.toThrow()
  })

  it('keeps the name of a renamed file, and the contents that belong to it', async () => {
    const archive = await ZipArchive.open(await makeZip([{ name: 'a.txt' }, { name: 'b.txt' }]))
    const a = (await archive.root.list()).find(({ name }) => name === 'a.txt')!
    if (a.kind !== 'file') throw new Error('Not a file')
    await archive.root.remove('a.txt')
    await archive.root.put('c.txt', a)
    const { entries } = await read(await save(archive))
    expect([...entries.keys()].sort()).toEqual(['b.txt', 'c.txt'])
    expect(await contents(entries.get('c.txt'))).toBe('a.txt')
  })
})

describe('saving a protected zip after one edit', () => {
  it.each([false, true])('keeps the protected data as it is (older encryption: %s)', async (zipCrypto) => {
    const original = await makeZip([
      { name: 'a.txt', password: 'pass', zipCrypto },
      { name: 'b.txt', text: LONG, password: 'pass', zipCrypto },
    ])
    const archive = await ZipArchive.open(original)
    expect(await archive.unlock('pass')).toBe('open')
    await edit(archive, ['a.txt'], 'new')
    const { entries } = await read(await save(archive))
    expect(await packed(entries.get('b.txt'))).toEqual(await packed((await read(original)).entries.get('b.txt')))
    expect(await contents(entries.get('a.txt'), 'pass')).toBe('new')
    expect(await contents(entries.get('b.txt'), 'pass')).toBe(LONG)
    for (const entry of entries.values()) expect(entry).toMatchObject({ encrypted: true, zipCrypto })
  })

  it('still protects files that had no password, and keeps a file with another one', async () => {
    const archive = await ZipArchive.open(
      await makeZip([
        { name: 'one.txt', password: 'one' },
        { name: 'two.txt', text: LONG, password: 'two' },
        { name: 'open.txt', text: LONG },
      ]),
    )
    expect(await archive.unlock('one')).toBe('open')
    await edit(archive, ['one.txt'], 'new')
    const { entries } = await read(await save(archive))
    expect(await contents(entries.get('one.txt'), 'one')).toBe('new')
    expect(await contents(entries.get('two.txt'), 'two')).toBe(LONG)
    expect(entries.get('open.txt')!.encrypted).toBe(true)
    expect(await contents(entries.get('open.txt'), 'one')).toBe(LONG)
  })
})

it('makes zips that 7-Zip finds correct', async () => {
  for (const password of ['', 'pass']) {
    const items = [
      { name: 'dir/', directory: true },
      { name: 'dir/a.txt', text: LONG },
      { name: 'b.txt' },
      { name: 'open.txt', text: LONG, password: '' },
    ]
    const archive = await ZipArchive.open(await makeZip(items.map((item) => ({ password, ...item })), 'comment'))
    if (password) await archive.unlock(password)
    await edit(archive, ['b.txt'], 'new')
    const log: string[] = []
    const program = await SevenZip({ print: (line) => log.push(line) })
    program.FS.writeFile('saved.zip', new Uint8Array(await (await save(archive)).arrayBuffer()))
    program.callMain(['t', `-p${password}`, 'saved.zip'])
    expect(log.join('\n')).toContain('Everything is Ok')
  }
})

describe('a zip with more than one password', () => {
  /** The older encryption starts with random bytes, and 1 in 256 makes a wrong password look right. */
  function fixRandomBytes(seed: number) {
    let state = seed
    vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
      const bytes = array as unknown as Uint8Array
      for (const index of bytes.keys()) {
        state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
        bytes[index] = state >>> 16
      }
      return array
    })
  }
  beforeEach(() => fixRandomBytes(0))
  afterEach(() => vi.restoreAllMocks())

  const mixed = (zipCrypto: boolean) =>
    makeZip([
      { name: 'one.txt', password: 'one', zipCrypto },
      { name: 'two.txt', text: LONG, password: 'two', zipCrypto },
    ])

  it.each([false, true])('opens with each of them, and names a file with another one (older encryption: %s)', async (zipCrypto) => {
    for (const [password, own, other] of [['one', 'one.txt', 'two.txt'], ['two', 'two.txt', 'one.txt']] as const) {
      const archive = await ZipArchive.open(await mixed(zipCrypto))
      expect(await archive.unlock('three')).toBe('wrong')
      expect(await archive.unlock(password)).toBe('open')
      const files = (await archive.root.list()).filter((item) => item.kind === 'file')
      await expect(readable(files.find(({ name }) => name === own)!)).resolves.toBeInstanceOf(File)
      await expect(readable(files.find(({ name }) => name === other)!)).rejects.toMatchObject({ file: other, cause: { name: 'OtherPasswordError' } })

      await edit(archive, [own], 'new')
      const { entries } = await read(await save(archive))
      expect(await contents(entries.get(own), password)).toBe('new')
      expect(await contents(entries.get(other), other.slice(0, 3))).not.toBe('')
    }
  })

  it('opens with the password of the second file when that looks right for the first', async () => {
    fixRandomBytes(245)
    const archive = await ZipArchive.open(await mixed(true))
    expect(await archive.unlock('two')).toBe('open')
  })

  it('does not open with a wrong password that looks right', async () => {
    fixRandomBytes(308)
    const archive = await ZipArchive.open(await mixed(true))
    expect(await archive.unlock('three')).toBe('unsure')
    expect(archive.locked).toBe(true)
  })

  it('does not try a wrong password on every file when there are many files', async () => {
    const names = Array.from({ length: 400 }, (_, index) => ({ name: `f${index}`, password: 'pass' }))
    const archive = await ZipArchive.open(await makeZip(names))
    const reading = vi.spyOn(Blob.prototype, 'slice')
    expect(await archive.unlock('wrong')).toBe('wrong')
    expect(reading.mock.calls.length).toBeGreaterThan(0)
    expect(reading.mock.calls.length).toBeLessThan(500)
    reading.mockRestore()
  })
})

describe('building a zip of many files', () => {
  const COUNT = 200
  const many = () => makeZip(Array.from({ length: COUNT }, (_, index) => ({ name: `f${index}.txt` })))

  beforeEach(() => {
    // As if each file takes a while, because the progress is not told for every file.
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
  })
  afterEach(() => vi.restoreAllMocks())

  it.each(['saved', 'new'])('tells which file is next and how many are done (%s)', async (kind) => {
    const archive = await ZipArchive.open(await many())
    const told: Progress[] = []
    const onProgress = (progress: Progress) => told.push(progress)
    const zip =
      kind === 'saved'
        ? await archive.toFile('a.zip', { onProgress })
        : zipFile('a.zip', await archive.root.list(), { onProgress })
    expect((await read(await zip.read())).entries.size).toBe(COUNT)
    expect(told[0]).toEqual({ name: 'f0.txt', files: 0 })
    expect(told.length).toBeGreaterThan(1)
    expect(told.length).toBeLessThan(COUNT)
    for (const { name, files } of told) expect(name).toBe(`f${files}.txt`)
  })

  it('stops when asked, and can be saved after that', async () => {
    const archive = await ZipArchive.open(await many())
    const stop = new AbortController()
    let last = 0
    const zip = await archive.toFile('a.zip', {
      onProgress: ({ files }) => {
        last = files
        if (files) stop.abort()
      },
    })
    await expect(zip.read(stop.signal)).rejects.toThrow()
    expect(last).toBeLessThan(COUNT - 1)
    expect((await read(await save(archive))).entries.size).toBe(COUNT)
  })
})
