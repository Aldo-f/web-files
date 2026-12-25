// @vitest-environment node
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, it, vi } from 'vitest'
import { pickLanguage } from '@/i18n'
import { checksum, parseChecksums } from '../checksum'
import { fileEntry, MemoryFolder, NameTakenError, type Entry, type FileEntry, type Folder } from '../folders'
import { cutEnding, formatSize, nameProblem, NameSet, safeName, splitName, withEnding } from '../names'
import { passwordForms } from '../passwords'
import { copyEntries, explainError, moveEntries, renameEntry } from '../operations'
import { sheetIsTooLarge } from '../office'
import { trimSheet } from '../sheetCells'
import { previewType, readText } from '../preview'
import { readHead } from '../head'
import { contentRisk, findRisks, nameRisk, riskOf } from '../risk'
import { searchBelow } from '../search'
import { MemoryTrash } from '../trash'
import { ZipArchive, zipPath } from '../zip'
import { OLD_ZIPS, oldZipFile } from './oldZips'
import { cpuTime } from './cpuTime'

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

/** Every file below a folder. Each test file has contents of its own. */
async function allContents(folder: Folder): Promise<string[]> {
  const parts = (await folder.list()).map(async (entry) =>
    entry.kind === 'file' ? [await (await entry.read()).text()] : allContents(await entry.open()),
  )
  return (await Promise.all(parts)).flat().sort()
}

/** The same steps for the same seed, so a failure can be repeated. */
function randomFrom(seed: number) {
  let state = seed
  return (limit: number) => {
    state = (state * 48271) % 2147483647
    return state % limit
  }
}

/** Changes a zip with many equal names in a random way, and checks that no file gets lost. */
async function shuffleZip(seed: number) {
  const random = randomFrom(seed)
  const names = ['same', 'Same', 'a?', 'a*', 'b.txt']
  const name = () => names[random(names.length)]!
  const paths = Array.from({ length: 8 }, () => Array.from({ length: 1 + random(3) }, name).join('/'))
  const root = new MemoryFolder('root')
  for (const [index, path] of paths.entries()) {
    const parts = zipPath(path)
    root.add(parts.slice(0, -1), text(parts.at(-1)!, `${index}`))
  }
  const before = await allContents(root)
  expect(before).toHaveLength(paths.length)
  for (let step = 0; step < 8; step++) {
    const entries = await root.list()
    const entry = entries[random(entries.length)]!
    const other = entries[random(entries.length)]!
    const action = random(3)
    if (action === 0) await renameEntry(entry, name().replace(/\W/g, '_'), root)
    if (action === 1 && other.kind === 'directory') await moveEntries([entry], root, await other.open())
    if (action === 2) {
      const trash = new MemoryTrash()
      await trash.take([entry], root, {})
      await trash.restore(root, {})
    }
    expect(await allContents(root), `seed ${seed}, step ${step}`).toEqual(before)
  }
}

describe('names', () => {
  it('splits off the ending of a long name', () => {
    expect(cutEnding('Report 2026 final v2.docx')).toEqual({ start: 'Report 2026 f', ending: 'inal v2.docx' })
    expect(cutEnding('short.txt')).toEqual({ start: 'short.txt', ending: '' })
    expect(cutEnding('')).toEqual({ start: '', ending: '' })
    expect(cutEnding('notes.long-extension').ending).toBe('.long-extension')
    expect(cutEnding(`v1. ${'text '.repeat(20)}`).ending).toHaveLength(20)
  })

  it('never cuts a letter or emoji in two', () => {
    const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'
    expect(cutEnding(`photo ${family}12345678.jpg`).ending).toBe('12345678.jpg')
    expect(cutEnding(`photo ${family}1234567.jpg`).ending).toBe(`${family}1234567.jpg`)
    expect(cutEnding('photo cafe\u03011234567.jpg').ending).toBe('e\u03011234567.jpg')
  })

  it('stay short enough with an ending and a number', () => {
    expect(withEnding('scan', ' - pages 1-3, 5.pdf')).toBe('scan - pages 1-3, 5.pdf')
    for (const name of ['a'.repeat(251), `${'a'.repeat(236)}\u{1f600}\u{1f600}\u{1f600}`, `${'a'.repeat(230)} ${'b'.repeat(20)}`]) {
      const suggestion = withEnding(name, ' - 1.pdf')
      expect(suggestion).toMatch(/\S - 1\.pdf$/)
      expect(suggestion.isWellFormed()).toBe(true)
      expect(nameProblem(new NameSet([suggestion]).claim(suggestion))).toBeNull()
    }
  })

  it('numbers duplicates and ignores case', () => {
    const taken = new NameSet(['Photo.JPG', 'photo (2).jpg'])
    expect(taken.claim('photo.jpg')).toBe('photo (3).jpg')
    expect(taken.claim('photo.jpg')).toBe('photo (4).jpg')
  })

  it.each([
    ['a.tar.gz', 'a (2).tar.gz'],
    ['A.TAR.BZ2', 'A (2).TAR.BZ2'],
    ['a.b.tar.xz', 'a.b (2).tar.xz'],
    ['.tar.gz', '.tar (2).gz'],
    ['photo.jpg', 'photo (2).jpg'],
    ['photo (2).jpg', 'photo (2) (2).jpg'],
    ['notes', 'notes (2)'],
    ['.env', '.env (2)'],
  ])('numbers a duplicate of %s as %s', (name, expected) => {
    expect(new NameSet([name]).claim(name)).toBe(expected)
  })

  it('puts the number of a folder at the end', () => {
    const taken = new NameSet(['app-1.2'])
    expect(taken.claim('app-1.2', true)).toBe('app-1.2 (2)')
    expect(taken.claim('app-1.2', true)).toBe('app-1.2 (3)')
    expect(taken.claim('app-1.2')).toBe('app-1 (2).2')
  })

  it('shortens a long name for an added folder, and keeps its extension', () => {
    const taken = new NameSet()
    const names = ['1', '2', '3'].map((end) => taken.claim(`${'a'.repeat(250)}${end}.tar.gz`))
    expect(names[0]).toBe(`${'a'.repeat(233)}.tar.gz`)
    expect(names[1]).toBe(`${'a'.repeat(229)} (2).tar.gz`)
    expect(names[2]).toBe(`${'a'.repeat(229)} (3).tar.gz`)
    expect(new NameSet().claim('b'.repeat(250), true)).toHaveLength(240)
    const noType = new NameSet()
    for (const end of ['1', '2']) expect(noType.claim(`b.${'c'.repeat(250)}${end}`)).toHaveLength(240)
    expect(new NameSet().claim('a'.repeat(236) + '.txt')).toHaveLength(240)
    const zip = new MemoryFolder('zip')
    expect(zip.nameSet().claim('a'.repeat(300))).toHaveLength(300)
  })

  it('counts characters on Windows, and bytes on Linux and macOS', () => {
    const name = `${'日'.repeat(200)}.txt`
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
    expect(new NameSet().claim(name)).toBe(name)
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })
    expect(new NameSet().claim(name)).toBe(`${'日'.repeat(78)}.txt`)
    expect(new NameSet().claim(`${'😀'.repeat(200)}.txt`)).toBe(`${'😀'.repeat(59)}.txt`)
    vi.unstubAllGlobals()
  })

  it('refuses names Windows can not store', () => {
    for (const name of ['', ' ', 'a/b', 'con', 'NUL.txt', 'end.', 'what?']) {
      expect(nameProblem(name), name).not.toBeNull()
    }
    expect(nameProblem('r\u00e9sum\u00e9 (final).pdf')).toBeNull()
  })

  it('refuses what Chromium refuses, only for an added folder', () => {
    const refused = [' x.zip', '~x', 'x\u00a0', 'a\u00adb', '👨‍👩‍👧.txt', 'a\u007f']
    for (const name of refused) {
      expect(new NameSet().problem(name), name).not.toBeNull()
      expect(new MemoryFolder('zip').nameSet().problem(name), name).toBeNull()
    }
    for (const name of ['x~.txt', '👨 👩.txt', 'میخواهم', 'a b']) expect(new NameSet().problem(name), name).toBeNull()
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

/** Compares names as Windows does, as a real folder also does. */
class CaselessFolder extends MemoryFolder {
  override nameSet(names?: Iterable<string>) {
    return new NameSet(names)
  }
}

/** The paths of all files below a folder. */
async function pathsIn(folder: Folder, path = ''): Promise<string[]> {
  const parts = (await folder.list()).map(async (entry) =>
    entry.kind === 'file' ? [path + entry.name] : pathsIn(await entry.open(), `${path}${entry.name}/`),
  )
  return (await Promise.all(parts)).flat().sort()
}

describe('operations', () => {
  it('never replaces a file when copying', async () => {
    const target = new CaselessFolder('target')
    await target.put('a.txt', text('a.txt', 'old'))
    expect(await copyEntries([text('A.txt', 'new')], target)).toEqual([])
    expect(await contents(target, 'a.txt')).toBe('old')
    expect(await contents(target, 'A (2).txt')).toBe('new')
  })

  it('keeps the original when a move fails', async () => {
    const source = new MemoryFolder('source')
    const target = new MemoryFolder('target')
    await source.put('a.txt', text('a.txt', 'a'))
    target.createFile = async () => {
      throw new DOMException('broken', 'InvalidStateError')
    }
    expect(await moveEntries(await source.list(), source, target)).toHaveLength(1)
    expect(await source.names()).toEqual(['a.txt'])
  })

  it('numbers a folder with a dot in its name at the end', async () => {
    const target = new MemoryFolder('target')
    target.add(['app-1.2'], text('a.txt', 'old'))
    const source = new MemoryFolder('source')
    source.add(['app-1.2'], text('a.txt', 'new'))
    expect(await copyEntries(await source.list(), target)).toEqual([])
    expect(await pathsIn(target)).toEqual(['app-1.2 (2)/a.txt', 'app-1.2/a.txt'])
  })

  it('does not move a folder into itself', async () => {
    const root = new MemoryFolder('root')
    const inner = root.descend(['a', 'b'])
    expect(await moveEntries([await find(root, 'a')], root, inner)).toHaveLength(1)
    expect(await root.names()).toEqual(['a'])
  })

  it('renames when only the case changes, and refuses a used name', async () => {
    const folder = new CaselessFolder('folder')
    await folder.put('a.txt', text('a.txt', 'a'))
    await folder.put('b.txt', text('b.txt', 'b'))
    expect(await renameEntry(await find(folder, 'a.txt'), 'A.txt', folder)).toEqual([])
    expect((await folder.names()).sort()).toEqual(['A.txt', 'b.txt'])
    expect(await contents(folder, 'A.txt')).toBe('a')
    expect(await renameEntry(await find(folder, 'A.txt'), 'B.txt', folder)).toHaveLength(1)
  })
})

describe('names in a zip that only differ in case', () => {
  const names = ['Makefile', 'README', 'readme']

  async function openProject() {
    const paths = [...names, ...names.map((name) => `proj/${name}`)]
    const { root } = await ZipArchive.open(await makeZip(Object.fromEntries(paths.map((path) => [path, path]))))
    return root
  }

  it('stay after renaming and moving their folder', async () => {
    const root = await openProject()
    expect(await renameEntry(await find(root, 'proj'), 'renamed', root)).toEqual([])
    const other = await root.createFolder('other')
    expect(await moveEntries([await find(root, 'renamed')], root, other)).toEqual([])
    expect(await pathsIn(other)).toEqual(names.map((name) => `renamed/${name}`))
    expect(await contents(root.descend(['other', 'renamed']), 'readme')).toBe('proj/readme')
  })

  it('are all back after deleting and Undo', async () => {
    const root = await openProject()
    const before = await pathsIn(root)
    const trash = new MemoryTrash()
    expect(await trash.take(await root.list(), root, {})).toEqual([])
    expect(await root.names()).toEqual([])
    expect(await trash.restore(root, {})).toEqual([])
    expect(await pathsIn(root)).toEqual(before)
    expect(await contents(root, 'README')).toBe('README')
    expect(await contents(root, 'readme')).toBe('readme')
  })

  it('can be given to a file, but not twice', async () => {
    const root = await openProject()
    expect(await renameEntry(await find(root, 'README'), 'readme', root)).toHaveLength(1)
    expect(await renameEntry(await find(root, 'Makefile'), 'makefile', root)).toEqual([])
    expect((await root.names()).sort()).toEqual(['README', 'makefile', 'proj', 'readme'])
  })
})

describe('errors', () => {
  it('hides technical messages', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(explainError(new Error('Invalid signature'))).not.toContain('signature')
    expect(log).toHaveBeenCalledOnce()
    log.mockRestore()
  })
})

/** empty.txt and a.txt ("secret text"), stored with the older encryption and the password "pass". */
const EMPTY_AND_FILLED =
  'UEsDBBQAAQAAAAAAIVoAAAAADAAAAAAAAAAJAAAAZW1wdHkudHh0PnmR7hpaGfQ8jECkUEsDBBQAAQAAAAAAIVrsGi' +
  'EiFwAAAAsAAAAFAAAAYS50eHQ+eZHuGloZ9DyMQIY/Mm4vBxrKPgVi/FBLAQIUABQAAQAAAAAAIVoAAAAADAAAAAAA' +
  'AAAJAAAAAAAAAAAAAAAAAAAAAABlbXB0eS50eHRQSwECFAAUAAEAAAAAACFa7BohIhcAAAALAAAABQAAAAAAAAAAAA' +
  'AAAAAzAAAAYS50eHRQSwUGAAAAAAIAAgBqAAAAbQAAAAAA'

describe('zips', () => {
  it('keeps both files when a zip has the same name twice', async () => {
    const file = await makeZip({ 'aa.txt': 'first', 'bb.txt': 'second' })
    const bytes = Buffer.from(await file.arrayBuffer()).toString('latin1').replaceAll('bb.txt', 'aa.txt')
    const zip = await ZipArchive.open(new File([Buffer.from(bytes, 'latin1')], 'twice.zip'))
    expect(await contents(zip.root, 'aa.txt')).toBe('first')
    expect(await contents(zip.root, 'aa (2).txt')).toBe('second')
  })

  it('numbers many equal names without counting from 2 each time', async () => {
    let root = new MemoryFolder('root')
    const image = text('image.png', '')
    const addAll = () => {
      root = new MemoryFolder('root')
      for (let count = 0; count < 10_000; count++) root.add([], image)
    }
    expect(cpuTime(addAll)).toBeLessThan(1000)
    const names = await root.names()
    expect(new Set(names).size).toBe(10_000)
    expect(names.slice(0, 3)).toEqual(['image.png', 'image (2).png', 'image (3).png'])
    expect(names.at(-1)).toBe('image (10000).png')
  })

  it('numbers a duplicate again after changes in the folder', async () => {
    const root = new MemoryFolder('root')
    for (let count = 0; count < 3; count++) root.add([], text('a.txt', ''))
    await root.remove('a (2).txt')
    await root.put('a (4).txt', text('a (4).txt', ''))
    for (let count = 0; count < 2; count++) root.add([], text('a.txt', ''))
    expect((await root.names()).sort()).toEqual(
      ['a (2).txt', 'a (3).txt', 'a (4).txt', 'a (5).txt', 'a.txt'],
    )
  })

  it.each([
    ['before', ['same', 'same/inner.txt']],
    ['after', ['same/inner.txt', 'same']],
  ])('gives a file its own name when it comes %s a folder with that name', async (_, paths) => {
    const files = Object.fromEntries(paths.map((path) => [path, path]))
    const { root } = await ZipArchive.open(await makeZip(files))
    expect((await root.names()).sort()).toEqual(['same', 'same (2)'])
    expect(await contents(root, 'same (2)')).toBe('same')
    expect(await contents(root.descend(['same']), 'inner.txt')).toBe('same/inner.txt')
  })

  it('keeps items apart whose names only become equal after making them safe', async () => {
    const { root } = await ZipArchive.open(await makeZip({ 'a?': '1', 'a*': '2', 'a:/b': '3' }))
    expect((await root.names()).sort()).toEqual(['a_', 'a_ (2)', 'a_ (3)'])
  })

  it('refuses a file on the name of a folder, and a folder on the name of a file', async () => {
    const root = new MemoryFolder('root')
    root.add(['both'], text('inner.txt', 'inner'))
    root.add([], text('file', 'file'))
    await expect(root.put('both', text('both', ''))).rejects.toBeInstanceOf(NameTakenError)
    await expect(root.createFolder('file')).rejects.toBeInstanceOf(NameTakenError)
    expect(await contents(root.descend(['both']), 'inner.txt')).toBe('inner')
  })

  it('loses no contents with rename, move, delete and undo', async () => {
    for (let seed = 1; seed <= 200; seed++) await shuffleZip(seed)
  })

  it('removes path tricks', () => {
    expect(zipPath('../../evil/./x.txt')).toEqual(['evil', 'x.txt'])
    expect(zipPath('C:\\Windows\\a.txt')).toEqual(['C_', 'Windows', 'a.txt'])
  })

  it('opens a zip with unsafe paths, inside its own folder', async () => {
    const good = await makeZip({ 'xx/evil.txt': 'e', 'dir_b.txt': 'b' })
    // Same length, so the rest of the file stays valid.
    const bytes = Buffer.from(await good.arrayBuffer()).toString('latin1')
    const bad = bytes.replaceAll('xx/evil.txt', '../evil.txt').replaceAll('dir_b.txt', 'dir\\b.txt')
    const zip = await ZipArchive.open(new File([Buffer.from(bad, 'latin1')], 'bad.zip'))
    expect((await zip.root.names()).sort()).toEqual(['dir', 'evil.txt'])
    expect(await contents(zip.root, 'evil.txt')).toBe('e')
  })

  it('keeps names that only an added folder refuses', async () => {
    const files = { ' 01 Track.mp3': 'a', '~$Report.docx': 'b', 'fam 👨‍👩‍👧.txt': 'c' }
    const zip = await ZipArchive.open(await makeZip(files))
    const saved = await ZipArchive.open(await (await zip.toFile()).read())
    expect((await saved.root.names()).sort()).toEqual(Object.keys(files).sort())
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
    // The older encryption can also answer `unsure`.
    expect(await zip.unlock('wrong')).not.toBe('open')
    expect(zip.locked).toBe(true)
    expect(await zip.unlock('pass')).toBe('open')
    expect(await contents(zip.root, 'a.txt')).toBe('secret')

    const result = await (await zip.toFile()).read()
    const [entry] = await new ZipReader(new BlobReader(result)).getEntries()
    expect(entry).toMatchObject({ encrypted: true, zipCrypto })
    const saved = await ZipArchive.open(result)
    expect(await saved.unlock('pass')).toBe('open')
    expect(await contents(saved.root, 'a.txt')).toBe('secret')
  })

  it.each([
    { kinds: [true, false], saved: false },
    { kinds: [false, true], saved: false },
    { kinds: [true, true], saved: true },
  ])('never makes the encryption weaker (zipCrypto: $kinds)', async ({ kinds, saved }) => {
    const writer = new ZipWriter(new BlobWriter(), { password: 'pass' })
    for (const [index, zipCrypto] of kinds.entries()) {
      await writer.add(`${index}.txt`, new TextReader('x'.repeat(1 + index)), { zipCrypto })
    }
    const zip = await ZipArchive.open(new File([await writer.close()], 'mixed.zip'))
    expect(await zip.unlock('pass')).toBe('open')
    await zip.root.put('1.txt', text('1.txt', 'edited'))

    const result = await (await zip.toFile()).read()
    const entries = await new ZipReader(new BlobReader(result)).getEntries()
    expect(entries.map(({ encrypted, zipCrypto }) => ({ encrypted, zipCrypto }))).toEqual([
      { encrypted: true, zipCrypto: saved },
      { encrypted: true, zipCrypto: saved },
    ])
  })

  it.each(OLD_ZIPS)('refuses a wrong password past the quick check ($kind)', async (made) => {
    const zip = await ZipArchive.open(oldZipFile(made))
    expect(await zip.unlock('w0')).toBe('wrong')
    expect(await zip.unlock(made.guess)).toBe('unsure')
    expect(zip.locked).toBe(true)
    expect(await zip.unlock('pass')).toBe('open')
  })

  it('does not check a password with an empty file', async () => {
    // Like `zip -P` makes it. zip.js compresses an empty file, and then it does show a wrong password.
    const bytes = Buffer.from(EMPTY_AND_FILLED, 'base64')
    const zip = await ZipArchive.open(new File([bytes], 'a.zip'))
    for (let number = 0; number < 2000; number++) {
      expect(await zip.unlock(`w${number}`), `w${number}`).not.toBe('open')
    }
    expect(await zip.unlock('pass')).toBe('open')
  }, 30_000)

  it.each([true, false])('opens a zip with only empty files (zipCrypto: %s)', async (zipCrypto) => {
    const zip = await ZipArchive.open(await makeZip({ 'empty.txt': '' }, { password: 'pass', zipCrypto }))
    expect(zip.locked).toBe(true)
    expect(await zip.unlock('pass')).toBe('open')
    expect(await contents(zip.root, 'empty.txt')).toBe('')
  })

  it('checks an AES password without reading the whole file', async () => {
    const file = await makeZip({ 'a.txt': 'x'.repeat(2_000_000) }, { password: 'pass', level: 0 })
    const bytes = Buffer.from(await file.arrayBuffer())
    // Reading this far would fail.
    bytes[1_900_000]! ^= 1
    const zip = await ZipArchive.open(new File([bytes], 'a.zip'))
    expect(await zip.unlock('wrong')).toBe('wrong')
    expect(await zip.unlock('pass')).toBe('open')
    await expect(contents(zip.root, 'a.txt')).rejects.toThrow()
  })

  it('shows how far it is, and can stop checking a password', async () => {
    const options = { password: 'pass', zipCrypto: true, level: 0 }
    const zip = await ZipArchive.open(await makeZip({ 'a.txt': 'x'.repeat(2_000_000) }, options))
    const controller = new AbortController()
    const parts: number[] = []
    const onProgress = (part: number) => {
      parts.push(part)
      if (part > 0) controller.abort()
    }
    await expect(zip.unlock('pass', { signal: controller.signal, onProgress })).rejects.toThrow(DOMException)
    expect(zip.locked).toBe(true)
    expect(parts.at(-1)).toBeGreaterThan(0)
    expect(parts.at(-1)).toBeLessThan(1)
    expect(await zip.unlock('pass')).toBe('open')
  })

  it('lets the page respond while it checks a password', async () => {
    const options = { password: 'pass', zipCrypto: true, level: 0 }
    const zip = await ZipArchive.open(await makeZip({ 'a.txt': 'x'.repeat(1_000_000) }, options))
    // Every part seems to take a second, as on a slow computer.
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000))
    let responses = 0
    const timer = setInterval(() => responses++, 1)
    expect(await zip.unlock('pass')).toBe('open')
    clearInterval(timer)
    clock.mockRestore()
    expect(responses).toBeGreaterThan(1)
  })

  // The same password, as different programs store it.
  const ACCENTS = 'geheim\u00e9\u00a2'
  it.each([
    { form: 'UTF-8', bytes: [0xc3, 0xa9, 0xc2, 0xa2], zipCrypto: false },
    { form: 'UTF-8', bytes: [0xc3, 0xa9, 0xc2, 0xa2], zipCrypto: true },
    { form: 'code page 1252', bytes: [0xe9, 0xa2], zipCrypto: false },
    { form: 'code page 1252', bytes: [0xe9, 0xa2], zipCrypto: true },
    { form: 'code page 850', bytes: [0x82, 0xbd], zipCrypto: false },
    { form: 'code page 850', bytes: [0x82, 0xbd], zipCrypto: true },
    { form: 'code page 437', bytes: [0x82, 0x9b], zipCrypto: false },
    { form: 'code page 437', bytes: [0x82, 0x9b], zipCrypto: true },
  ])('opens a password in $form, and keeps that form (zipCrypto: $zipCrypto)', async ({ bytes, zipCrypto }) => {
    const rawPassword = new Uint8Array([...Buffer.from('geheim'), ...bytes])
    const file = await makeZip({ 'a.txt': 'secret text' }, { rawPassword, zipCrypto })
    const zip = await ZipArchive.open(file)
    expect(await zip.unlock(ACCENTS)).toBe('open')
    expect(await contents(zip.root, 'a.txt')).toBe('secret text')

    const result = await (await zip.toFile()).read()
    const [entry] = await new ZipReader(new BlobReader(result), { rawPassword }).getEntries()
    if (!entry || entry.directory) throw new Error('No file')
    expect(entry).toMatchObject({ encrypted: true, zipCrypto })
    expect(await entry.getData(new TextWriter())).toBe('secret text')
  })

  it('tries a password without special letters once', () => {
    expect(passwordForms('Pass word 1!')).toHaveLength(1)
    // Not in any of the code pages.
    expect(passwordForms('\u5bc6\u7801')).toHaveLength(1)
  })

  it('does not blame the password when the zip can not be read', async () => {
    const file = await makeZip({ 'a.txt': 'secret' }, { password: 'pass', zipCrypto: true })
    const zip = await ZipArchive.open(file)
    vi.spyOn(Blob.prototype, 'arrayBuffer').mockRejectedValue(new DOMException('gone', 'NotReadableError'))
    vi.spyOn(Blob.prototype, 'stream').mockImplementation(() => {
      throw new DOMException('gone', 'NotReadableError')
    })
    await expect(zip.unlock('pass')).rejects.toThrow(DOMException)
    vi.restoreAllMocks()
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

  it.each(['.gitignore', '.env', '.editorconfig', '.npmrc', 'README', 'LICENSE', 'Dockerfile', 'Makefile'])(
    'opens %s as text',
    (name) => {
      expect(previewType(name)).toEqual({ kind: 'text', mime: 'text/plain' })
      expect(splitName(name)).toEqual({ base: name, extension: '' })
    },
  )

  it('has no preview for other names without an extension', () => {
    expect(previewType('.DS_Store')).toBeNull()
    expect(previewType('program')).toBeNull()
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
    expect(pickLanguage(null, ['es-ES', 'nl-BE', 'en'])).toBe('nl')
    expect(pickLanguage(null, ['fr-BE', 'nl-BE'])).toBe('fr')
    expect(pickLanguage(null, ['de-AT', 'en'])).toBe('de')
    expect(pickLanguage('xx', ['es'])).toBe('en')
  })
})

describe('suspicious files', () => {
  it.each([
    ['invoice.pdf.exe', 'doubleExtension', 'danger'],
    ['photo.jpg          .scr', 'doubleExtension', 'danger'],
    ['gpj.\u202excod.exe', 'hiddenDirection', 'danger'],
    ['setup.exe', 'program', 'caution'],
    ['run.BAT', 'script', 'caution'],
    ['report.docm', 'macros', 'caution'],
  ])('flags %s', (name, reason, level) => {
    expect(nameRisk(name)).toEqual({ reason, level })
  })

  it('checks a name with many spaces fast', () => {
    const name = `a${' '.repeat(60_000)}b.exe`
    const start = performance.now()
    expect(nameRisk(name)).toEqual({ reason: 'program', level: 'caution' })
    expect(performance.now() - start).toBeLessThan(50)
  })

  it('sees the real extension of a very long name', () => {
    expect(nameRisk(`a${' '.repeat(300)}.exe`)).toEqual({ reason: 'doubleExtension', level: 'danger' })
  })

  it('leaves normal names alone', () => {
    for (const name of ['report.v2.pdf', 'my.photo.jpg', 'notes', 'backup.tar.gz']) {
      expect(nameRisk(name), name).toBeNull()
    }
  })

  it('compares contents with the name', () => {
    const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03])
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    const ascii = (text: string) => new TextEncoder().encode(text)
    expect(contentRisk('invoice.pdf', exe)?.reason).toBe('hiddenProgram')
    expect(contentRisk('notes.txt', ascii('MZ is a country code'))).toBeNull()
    expect(contentRisk('report.docx', zip)).toBeNull()
    expect(contentRisk('photo.jpg', zip)).toMatchObject({ reason: 'mismatch', actual: 'ZIP' })
    expect(contentRisk('invoice.pdf', ascii('  <!DOCTYPE html><html>'))?.actual).toBe('HTML')
  })

  it('reads only the start of a file in a zip', async () => {
    const zip = await ZipArchive.open(await makeZip({ 'a.pdf': 'MZ\0' + 'x'.repeat(5_000_000), 'b.txt': 'b' }))
    const entry = (await find(zip.root, 'a.pdf')) as FileEntry
    expect((await readHead(entry, 10)).length).toBe(10)
    expect((await riskOf(entry))?.reason).toBe('hiddenProgram')
    expect(await contents(zip.root, 'b.txt')).toBe('b')
    expect((await findRisks(await zip.root.list(), true)).findings.map(({ path }) => path)).toEqual(['a.pdf'])
  })
})

describe('more kinds of suspicious files', () => {
  const reasonOf = async (name: string, contents: string | Uint8Array<ArrayBuffer>) =>
    riskOf(fileEntry(new File([contents], name)))
  const EXE = 'MZ\x90\0\x03\0'

  it.each([
    ['program', 'xll wll msp mst msu appxbundle jnlp application diagcab pkg'],
    ['script', 'vb chm hlp inf py pyw command'],
    ['shortcut', 'rdp appref-ms website searchconnector-ms desktop'],
    ['diskImage', 'iso img vhd vhdx dmg'],
    ['loader', 'one iqy slk'],
  ])('warns for a %s: %s', (reason, extensions) => {
    for (const extension of extensions.split(' ')) {
      expect(nameRisk(`file.${extension}`), extension).toEqual({ level: 'caution', reason })
    }
  })

  it.each([
    'report.xlsx.iso', 'invoice.pdf.xll', 'photo.heic.exe', 'scan.tiff.scr', 'drawing.svg.exe',
    'book.epub.exe', 'mail.eml.js', 'song.wav.exe', 'invoice.pdf\u2800\u2800.exe', 'invoice.p\u200bdf\u3164.exe',
    'invoice\u3164\u3164\u3164\u3164.exe', 'invoice     .exe',
  ])('says that %s pretends to be something else', (name) => {
    expect(nameRisk(name)).toEqual({ level: 'danger', reason: 'doubleExtension' })
  })

  it('leaves blank and special characters in normal names alone', () => {
    expect(nameRisk('my \u3164 family \u{1f468}\u200d\u{1f469}.jpg')).toBeNull()
    expect(nameRisk('set up.exe')?.reason).toBe('program')
  })

  it('finds programs under any other name', async () => {
    for (const name of ['a.html', 'a.svg', 'a.heic', 'a.odt', 'a.epub', 'a.pdf']) {
      expect(await reasonOf(name, EXE), name).toEqual({ level: 'danger', reason: 'hiddenProgram' })
    }
    for (const name of ['a.dat', 'a.bin', 'setup']) {
      expect(await reasonOf(name, EXE), name).toEqual({ level: 'caution', reason: 'unnamedProgram' })
    }
    for (const name of ['a.drv', 'a.node']) expect(await reasonOf(name, EXE), name).toBeNull()
    for (const name of ['a.dat', 'notes', 'a.md']) {
      expect(await reasonOf(name, 'MZ is a country code'), name).toBeNull()
    }
  })

  it('warns for every kind of picture, sound and video in the same way', async () => {
    for (const ending of ['jpg', 'jfif', 'jpe', 'pjpeg', 'pjp', 'opus', 'oga', 'aac', 'mkv', 'mka', 'weba', 'm4b']) {
      expect(await reasonOf(`a.${ending}`, EXE), ending).toEqual({ level: 'danger', reason: 'hiddenProgram' })
      expect(nameRisk(`a.${ending}.exe`), ending).toEqual({ level: 'danger', reason: 'doubleExtension' })
    }
  })

  it('finds macros in old Office files', async () => {
    const office = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
    const part = [...'_VBA_PROJECT'].flatMap((letter) => [letter.charCodeAt(0), 0])
    // From a real file, in "Extracting a PowerPoint VBA Macro" by Microsoft.
    const record = '1f00ff0314000000020000040c000000030000000100000002000000'
    const bytes = (hex: string) => hex.match(/../g)!.map((byte) => parseInt(byte, 16))
    const file = (...parts: number[]) => new Uint8Array([...office, ...new Array(600).fill(0xff), ...parts])
    const macros = { level: 'caution', reason: 'macros' }
    expect(await reasonOf('a.doc', file(...part))).toEqual(macros)
    expect(await reasonOf('a.xls', file(...part))).toEqual(macros)
    expect(await reasonOf('a.ppt', file(...bytes(record)))).toEqual(macros)
    expect(await reasonOf('a.ppt', file(...bytes(record.replace('0000000100', '0000000000'))))).toBeNull()
    for (const name of ['a.doc', 'a.xls', 'a.ppt']) expect(await reasonOf(name, file())).toBeNull()
  })

  it('reads files with a known type first when there are too many', async () => {
    const files = [text('a', 'a'), text('b.dat', 'b'), text('invoice.pdf', EXE)]
    expect(await findRisks(files, true, 1)).toMatchObject({ findings: [{ path: 'invoice.pdf' }], checkedOnly: 1 })
  })
})

it('reads the start of a file only once, but tries again after a failure', async () => {
  const file = text('a.pdf', 'MZ\0')
  const { writeTo } = file
  file.writeTo = vi.fn(() => Promise.reject(new Error('Locked')))
  expect(await riskOf(file)).toBeNull()
  const reading = (file.writeTo = vi.fn(writeTo))
  for (let time = 0; time < 2; time++) expect((await riskOf(file))?.reason).toBe('hiddenProgram')
  expect(reading).toHaveBeenCalledOnce()
})

describe('the limit on checking contents', () => {
  const program = (name: string) => text(name, 'MZ\0program')

  it('is not used up by files without an expected type', async () => {
    const others = Array.from({ length: 520 }, (_, index) => text(`m${index}.js`, 'x'))
    const report = await findRisks([...others, program('invoice.pdf')], true, 1)
    expect(report).toMatchObject({ checkedOnly: null })
    expect(report.findings[0]!.path).toBe('invoice.pdf')
  })

  it('is reported when it is reached', async () => {
    const files = [text('a.txt', 'a'), text('b.txt', 'b'), program('invoice.pdf'), text('run.exe', 'x')]
    const report = await findRisks(files, true, 2)
    expect(report).toMatchObject({ findings: [{ path: 'run.exe' }], checkedOnly: 2 })
    expect((await findRisks(files, true, 3)).findings.map(({ path }) => path)).toEqual(['invoice.pdf', 'run.exe'])
    expect((await findRisks(files, false, 2)).checkedOnly).toBeNull()
  })
})

describe('search', () => {
  it('looks in subfolders, zips and zips in zips', async () => {
    const inner = await makeZip({ 'deep/Report.txt': 'x' })
    const outer = new MemoryFolder('outer.zip')
    await outer.put('inner.zip', fileEntry(inner, 'inner.zip'))
    const { zipFile } = await import('../zip')
    const root = new MemoryFolder('root')
    await root.put('outer.zip', fileEntry(await zipFile('outer.zip', await outer.list()).read()))
    await root.put('broken.zip', text('broken.zip', 'not a zip'))
    await root.descend(['sub']).put('my report.txt', text('my report.txt', 'y'))

    const found: string[] = []
    const signal = new AbortController().signal
    const onSkipped = vi.fn()
    for await (const { entry, levels } of searchBelow([{ folder: root }], 'REPORT', signal, onSkipped)) {
      found.push([...levels.map((level) => level.folder.name), entry.name].join('/'))
    }
    expect(found).toEqual(['root/sub/my report.txt', 'root/outer.zip/inner.zip/deep/Report.txt'])
    // broken.zip
    expect(onSkipped).toHaveBeenCalledOnce()
  })
})

describe('undo delete', () => {
  it('puts items back, next to anything new with the same name', async () => {
    const folder = new MemoryFolder('folder')
    await folder.put('a.txt', text('a.txt', 'old'))
    const trash = new MemoryTrash()
    await trash.take(await folder.list(), folder, {})
    expect(await folder.names()).toEqual([])
    await folder.put('a.txt', text('a.txt', 'new'))
    await trash.restore(folder, {})
    expect(await contents(folder, 'a.txt')).toBe('new')
    expect(await contents(folder, 'a (2).txt')).toBe('old')
  })
})

describe('checksum', () => {
  it('calculates and recognizes checksums', async () => {
    const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    expect(await checksum(text('a', 'abc'), 'SHA-256')).toBe(sha256)
    expect(await checksum(text('a', 'abc'), 'SHA-384')).toBe(
      'cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7',
    )
    expect(await checksum(text('a', 'abc'), 'MD5')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(parseChecksums(`SHA256: ${sha256.toUpperCase()}  file.zip`, 'a')).toEqual({
      algorithm: 'SHA-256',
      values: [sha256],
      isForThisFile: true,
    })
    expect(parseChecksums('abc123', 'a')).toBeNull()
  })

  const MINE = 'a1'.repeat(32)
  const OTHER = 'b2'.repeat(32)
  const CODE = 'c3'.repeat(16)

  it.each([
    ['sha256sum', `${OTHER}  old-setup.exe\n${MINE}  setup.exe\n`],
    ['binary files', `${OTHER} *old setup.exe\r\n${MINE} *setup.exe`],
    ['folders', `${OTHER}  ./setup.exe.sig\n${MINE}  ./win/setup.exe`],
    ['BSD', `SHA256 (old-setup.exe) = ${OTHER}\nSHA256 (setup.exe) = ${MINE}`],
    ['names first', `old-setup.exe: ${OTHER}\nsetup.exe: ${MINE}`],
    ['labels', `old-setup.exe SHA256: ${OTHER}\nsetup.exe SHA256: ${MINE}`],
    ['a table', `| old-setup.exe | 2 MB | \`${OTHER}\` |\n| setup.exe | 1 MB | \`${MINE}\` |`],
    ['PowerShell', `SHA256  ${OTHER}  C:\\old\\setup.msi\nSHA256  ${MINE}  C:\\new\\setup.exe`],
    ['a weaker one too', `${CODE}  setup.exe\n${OTHER}  old-setup.exe\n${MINE}  setup.exe`],
  ])('uses the line of the file in a list: %s', (_, list) => {
    const expected = { algorithm: 'SHA-256', values: [MINE], isForThisFile: true }
    expect(parseChecksums(list, 'setup.exe')).toEqual(expected)
    expect(parseChecksums(list, 'setup (1).exe')).toEqual(expected)
  })

  it('prefers the full name to the name without a number', () => {
    const list = `${OTHER}  a.zip\n${MINE}  a (1).zip`
    expect(parseChecksums(list, 'a (1).zip')?.values).toEqual([MINE])
    expect(parseChecksums(list, 'a.zip')?.values).toEqual([OTHER])
  })

  it('does not know which one to use when the file is not in the list', () => {
    expect(parseChecksums(`${OTHER}  old-setup.exe\n${MINE}  b.exe`, 'setup.exe')).toEqual({
      algorithm: 'SHA-256',
      values: [OTHER, MINE],
      isForThisFile: false,
    })
  })

  it.each([`SHA256 (build-${CODE}.txt) = ${MINE}`, `${MINE}  build-${CODE}.txt`, `build-${CODE}.txt ${MINE}`])(
    'does not take a code in a name for a checksum: %s',
    (line) => {
      for (const name of [`build-${CODE}.txt`, 'renamed.txt']) {
        expect(parseChecksums(line, name)).toEqual({ algorithm: 'SHA-256', values: [MINE], isForThisFile: true })
      }
    },
  )

  it.each([
    ['MD5', 32],
    ['SHA-1', 40],
    ['SHA-256', 64],
    ['SHA-384', 96],
    ['SHA-512', 128],
  ])('reads every notation of %s', (algorithm, length) => {
    const value = '0123456789abcdef'.repeat(8).slice(0, length)
    const pairs = value.match(/../g)!
    const notations = [value, pairs.join(':').toUpperCase(), pairs.join(' '), `${algorithm}: ${pairs.join(' ')}`]
    if (length >= 64) {
      const label = algorithm.toLowerCase().replace('-', '')
      const base64 = btoa(String.fromCharCode(...pairs.map((pair) => parseInt(pair, 16))))
      notations.push(`${label}-${base64}`, `${label}_${value}`, `${label}-${value}`)
    }
    for (const notation of notations) {
      expect(parseChecksums(notation, 'a'), notation).toEqual({ algorithm, values: [value], isForThisFile: true })
    }
    // One character is missing.
    expect(parseChecksums(value.slice(1), 'a')).toBeNull()
  })
})

describe('files the browser hides', () => {
  /** Like a folder on disk with a .dll: it is there, but not in the list. */
  async function folderWithHiddenFile() {
    const root = new MemoryFolder('root')
    const program = root.descend(['program'])
    await program.put('readme.txt', text('readme.txt', 'r'))
    await program.put('hidden.dll', text('hidden.dll', 'h'))
    const list = program.list.bind(program)
    program.list = async () => (await list()).filter((entry) => entry.name !== 'hidden.dll')
    return { root, program }
  }

  it('stay in place when their folder is moved or deleted', async () => {
    const { root, program } = await folderWithHiddenFile()
    const trash = new MemoryTrash()
    expect(await trash.take(await root.list(), root, {})).toHaveLength(1)
    expect(await root.names()).toEqual(['program'])
    expect(await program.names()).toEqual(['hidden.dll'])
  })

  it('stay in place when their folder is renamed', async () => {
    const { root, program } = await folderWithHiddenFile()
    expect(await renameEntry(await find(root, 'program'), 'new', root)).toHaveLength(1)
    expect((await root.names()).sort()).toEqual(['new', 'program'])
    expect(await program.names()).toEqual(['hidden.dll'])
  })
})

describe('Excel sizes', () => {
  it('refuses a sheet with a cell in the far corner', () => {
    expect(sheetIsTooLarge('<row r="1"><c r="A1"/><c r="C1"/></row>')).toBe(false)
    expect(sheetIsTooLarge('<row r="1"><c r="A1"/></row><row><c r="XFD1048576"/></row>')).toBe(true)
    expect(sheetIsTooLarge('<c r="&#88;FD1048576"/>')).toBe(true)
    expect(sheetIsTooLarge('<x:row><x:c s="1" r="XFD1048576"></x:c></x:row>')).toBe(true)
    expect(sheetIsTooLarge(`<c x="a>b" y='"' r='XFD1048576'/>`)).toBe(true)
  })

  it('does not take text in a cell for a place', () => {
    const text = '<row r="1"><c r="A1" t="inlineStr"><is><t>radius r = "5 cm"</t></is></c>'
    expect(sheetIsTooLarge(`${text}<c r="B1"><f>IF(A1=" r='x'",1,2)</f><v>1</v></c><col r="x"/></row>`)).toBe(false)
  })

  it('checks a hostile sheet quickly', () => {
    const checkAll = () => {
      sheetIsTooLarge('<c '.repeat(40_000))
      sheetIsTooLarge(`<c ${'a="'.repeat(40_000)}`)
      sheetIsTooLarge(`<c${' r '.repeat(40_000)}>`)
      trimSheet('<row r="501"><c>'.repeat(40_000))
      trimSheet(`<c r="A501">${'<v '.repeat(40_000)}</c>`)
    }
    expect(cpuTime(checkAll)).toBeLessThan(1000)
  })
})
