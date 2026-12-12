// @vitest-environment node
import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import { pickLanguage } from '@/i18n'
import { fileEntry, MemoryFolder, type Entry, type FileEntry, type Folder } from '../folders'
import { formatSize, nameProblem, NameSet, safeName } from '../names'
import { copyEntries, moveEntries, renameEntry } from '../operations'
import { previewType, readText } from '../preview'
import { ZipArchive, zipPath } from '../zip'

const text = (name: string, content: string) => fileEntry(new File([content], name))

async function find(folder: Folder, name: string): Promise<Entry> {
  const entry = (await folder.list()).find((item) => item.name === name)
  if (!entry) throw new Error(`${name} is missing`)
  return entry
}

const contents = async (folder: Folder, name: string) =>
  (await ((await find(folder, name)) as FileEntry).read()).text()

async function makeZip(files: Record<string, string>, options = {}): Promise<File> {
  const writer = new ZipWriter(new BlobWriter(), options)
  for (const [name, content] of Object.entries(files)) {
    await writer.add(name, new TextReader(content))
  }
  return new File([await writer.close()], 'test.zip')
}

describe('names', () => {
  it('numbers duplicates and ignores case', () => {
    const taken = new NameSet(['Photo.JPG', 'photo (2).jpg'])
    expect(taken.claim('photo.jpg')).toBe('photo (3).jpg')
    expect(taken.claim('photo.jpg')).toBe('photo (4).jpg')
  })

  it('refuses names Windows can not store', () => {
    for (const name of ['', ' ', 'a/b', 'con', 'NUL.txt', 'end.', 'what?']) {
      expect(nameProblem(name), name).not.toBeNull()
    }
    expect(nameProblem('r\u00e9sum\u00e9 (final).pdf')).toBeNull()
  })

  it('repairs names from archives', () => {
    expect(safeName('a:b?.txt')).toBe('a_b_.txt')
    expect(safeName('aux.txt')).toBe('_aux.txt')
  })

  it('formats sizes', () => {
    expect(formatSize(900)).toBe('900 B')
    expect(formatSize(1536)).toBe('1.5 KB')
    expect(formatSize(1024 * 1024 - 1)).toBe('1.0 MB')
  })
})

describe('operations', () => {
  it('never replaces a file when copying', async () => {
    const target = new MemoryFolder('target')
    await target.put('a.txt', text('a.txt', 'old'))
    expect(await copyEntries([text('A.txt', 'new')], target)).toEqual([])
    expect(await contents(target, 'a.txt')).toBe('old')
    expect(await contents(target, 'A (2).txt')).toBe('new')
  })

  it('keeps the original when a move fails', async () => {
    const source = new MemoryFolder('source')
    const target = new MemoryFolder('target')
    await source.put('a.txt', text('a.txt', 'a'))
    target.put = async () => {
      throw new DOMException('full', 'QuotaExceededError')
    }
    expect(await moveEntries(await source.list(), source, target)).toHaveLength(1)
    expect(await source.names()).toEqual(['a.txt'])
  })

  it('does not move a folder into itself', async () => {
    const root = new MemoryFolder('root')
    const inner = root.descend(['a', 'b'])
    expect(await moveEntries([await find(root, 'a')], root, inner)).toHaveLength(1)
    expect(await root.names()).toEqual(['a'])
  })

  it('renames when only the case changes, and refuses a used name', async () => {
    const folder = new MemoryFolder('folder')
    await folder.put('a.txt', text('a.txt', 'a'))
    await folder.put('b.txt', text('b.txt', 'b'))
    expect(await renameEntry(await find(folder, 'a.txt'), 'A.txt', folder)).toEqual([])
    expect((await folder.names()).sort()).toEqual(['A.txt', 'b.txt'])
    expect(await contents(folder, 'A.txt')).toBe('a')
    expect(await renameEntry(await find(folder, 'A.txt'), 'B.txt', folder)).toHaveLength(1)
  })
})

describe('zips', () => {
  it('removes path tricks', () => {
    expect(zipPath('../../evil/./x.txt')).toEqual(['evil', 'x.txt'])
    expect(zipPath('C:\\Windows\\a.txt')).toEqual(['C_', 'Windows', 'a.txt'])
  })

  it('saves edits and keeps the rest', async () => {
    const zip = await ZipArchive.open(await makeZip({ 'a.txt': 'a', 'docs/b.txt': 'b' }))
    await zip.root.put('a.txt', text('a.txt', 'edited'))
    await zip.root.createFolder('empty')
    const saved = await ZipArchive.open(await (await zip.toFile()).read())
    expect((await saved.root.names()).sort()).toEqual(['a.txt', 'docs', 'empty'])
    expect(await contents(saved.root, 'a.txt')).toBe('edited')
    expect(await contents(saved.root.descend(['docs']), 'b.txt')).toBe('b')
  })

  it.each([true, false])('keeps the password when saving (zipCrypto: %s)', async (zipCrypto) => {
    const file = await makeZip({ 'a.txt': 'secret' }, { password: 'pass', zipCrypto })
    const zip = await ZipArchive.open(file)
    expect(zip.locked).toBe(true)
    expect(await zip.unlock('wrong')).toBe(false)
    expect(zip.locked).toBe(true)
    expect(await zip.unlock('pass')).toBe(true)
    expect(await contents(zip.root, 'a.txt')).toBe('secret')

    const result = await (await zip.toFile()).read()
    const [entry] = await new ZipReader(new BlobReader(result)).getEntries()
    expect(entry).toMatchObject({ encrypted: true, zipCrypto })
    const saved = await ZipArchive.open(result)
    expect(await saved.unlock('pass')).toBe(true)
    expect(await contents(saved.root, 'a.txt')).toBe('secret')
  })
})

describe('text', () => {
  const roundTrip = async (...parts: BlobPart[]) => {
    const file = new File(parts, 'a.txt')
    const content = await readText(file)
    // A text area turns every line ending into \n.
    const saved = content.encode(content.text.replace(/\r\n/g, '\n'), 'a.txt')
    return { content, same: Buffer.from(await saved.arrayBuffer()).equals(Buffer.from(await file.arrayBuffer())) }
  }

  it('keeps Windows line endings and the byte order mark', async () => {
    expect((await roundTrip('\ufeffone\r\ntwo\r\n')).same).toBe(true)
    expect((await roundTrip('one\ntwo')).same).toBe(true)
  })

  it('only views text that is not UTF-8', async () => {
    const { content } = await roundTrip(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))
    expect(content.text).toBe('caf\u00e9')
    expect(content.viewOnly).not.toBeNull()
  })

  it('shows HTML as text', () => {
    expect(previewType('page.html')).toEqual({ kind: 'text', mime: 'text/plain' })
    expect(previewType('constructor')).toBeNull()
    expect(previewType('a.constructor')).toBeNull()
  })
})

describe('language', () => {
  it('prefers the saved choice, then the browser, then English', () => {
    expect(pickLanguage('en', ['nl-BE'])).toBe('en')
    expect(pickLanguage(null, ['fr-BE', 'nl-BE', 'en'])).toBe('nl')
    expect(pickLanguage('xx', ['fr'])).toBe('en')
  })
})
