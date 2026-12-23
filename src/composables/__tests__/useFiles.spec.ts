// @vitest-environment node
import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDisk } from '@/lib/__tests__/fakeDisk'
import { fileEntry } from '@/lib/folders'

const downloads = vi.hoisted(() => [] as File[])

vi.mock('@/lib/download', () => ({ download: (file: File) => downloads.push(file) }))
vi.mock('@/lib/storage', () => ({
  loadFolders: async () => [],
  saveFolder: async () => {},
  forgetFolder: async () => {},
}))

interface FakeArchive {
  password: string
  hidesNames?: boolean
  files: Record<string, string>
}

const unpacked = vi.hoisted(() => ({ archive: null as unknown }))

/** Answers like 7-Zip, for the archive in `unpacked`. */
vi.mock('@/lib/sevenZip.worker?worker&inline', () => ({
  default: class {
    onmessage?: (event: { data: unknown }) => void
    postMessage(request: { password: string }) {
      const { password, hidesNames, files } = unpacked.archive as FakeArchive
      const contents = Object.entries(files).map(([name, content]) => ({
        path: [name],
        file: new File([content], name),
      }))
      const data =
        request.password === password
          ? { status: 'done', files: contents, folders: [] }
          : { status: 'password', hidesNames }
      queueMicrotask(() => this.onmessage?.({ data }))
    }
    terminate() {}
  },
}))

let disk: FakeDisk
let files: ReturnType<(typeof import('../useFiles'))['useFiles']>
let dialogs: ReturnType<(typeof import('../useDialogs'))['useDialogs']>

// The state belongs to the module, so each test loads its own.
beforeEach(async () => {
  downloads.length = 0
  disk = new FakeDisk()
  vi.stubGlobal('window', { showDirectoryPicker: async () => disk.root })
  vi.resetModules()
  files = (await import('../useFiles')).useFiles()
  dialogs = (await import('../useDialogs')).useDialogs()
})

const text = (name: string, content: string) => fileEntry(new File([content], name))

const entry = (name: string) => {
  const found = files.entries.value.find((item) => item.name === name)
  if (!found) throw new Error(`${name} is missing`)
  return found
}

const names = () => files.entries.value.map(({ name }) => name).sort()

/** Waits for the next question and answers it. Null cancels. */
async function answer(value: string | null = '') {
  const question = await vi.waitFor(() => {
    if (!dialogs.question.value) throw new Error('No question')
    return dialogs.question.value
  })
  const problem = value === null ? null : await question.input?.check?.(value)
  if (!problem) question.answer(value)
  return { question, problem }
}

async function openDisk() {
  await files.goTo((await files.addDiskFolder())!)
}

async function makeZip(name: string, contents: Record<string, string>, options = {}) {
  const writer = new ZipWriter(new BlobWriter(), options)
  for (const [path, content] of Object.entries(contents)) await writer.add(path, new TextReader(content))
  return fileEntry(new File([await writer.close()], name))
}

const readZip = async (file: File, password?: string) => {
  const found: Record<string, string> = {}
  for (const item of await new ZipReader(new BlobReader(file), { password }).getEntries()) {
    if (item.directory) continue
    expect(item).toMatchObject({ encrypted: !!password, zipCrypto: false })
    found[item.filename] = await (await item.getData(new BlobWriter())).text()
  }
  return found
}

describe('leaving with changes', () => {
  it('asks before text that was typed is lost', async () => {
    await files.openUploads([text('a.txt', 'a'), text('b.txt', 'b')])
    await files.open(entry('a.txt'))
    files.editorChanged.value = true

    const staying = files.open(entry('b.txt'))
    await answer(null)
    await staying
    expect(files.opened.value?.name).toBe('a.txt')
    expect(files.editorChanged.value).toBe(true)

    const leaving = files.open(entry('b.txt'))
    await answer()
    await leaving
    expect(files.opened.value?.name).toBe('b.txt')
    expect(files.unsaved.value).toBe(false)
  })

  it('asks before the edits in a zip are lost', async () => {
    await files.openUploads([await makeZip('a.zip', { 'a.txt': 'a' })])
    await files.open(entry('a.txt'))
    await files.saveFile(new File(['edited'], 'a.txt'))
    expect(files.archiveChanged.value).toBe(true)

    const staying = files.goUp(0)
    await answer(null)
    await staying
    expect(files.archive.value?.name).toBe('a.zip')

    const leaving = files.goUp(0)
    await answer()
    await leaving
    expect(files.archive.value).toBeNull()
    expect(files.unsaved.value).toBe(false)
  })

  it('warns until an edited upload is downloaded', async () => {
    await files.openUploads([text('a.txt', 'a')])
    await files.saveFile(new File(['edited'], 'a.txt'))
    expect(files.unsaved.value).toBe(true)
    await files.downloadItems([entry('a.txt')])
    expect(await downloads[0]!.text()).toBe('edited')
    expect(files.unsaved.value).toBe(false)
  })
})

describe('saving', () => {
  it('writes to the real file, and says when that fails', async () => {
    disk.write('a.txt', 'old')
    await openDisk()
    await files.open(entry('a.txt'))
    expect(await files.saveFile(new File(['new'], 'a.txt'))).toBe(true)
    expect(disk.contents()).toEqual({ 'a.txt': 'new' })

    files.editorChanged.value = true
    disk.fail('write', 'a.txt', 'QuotaExceededError')
    expect(await files.saveFile(new File(['newer'], 'a.txt'))).toBe(false)
    expect(disk.contents()).toEqual({ 'a.txt': 'new' })
    expect(files.notice.value?.kind).toBe('problem')
    expect(files.editorChanged.value).toBe(true)
  })

  it('changes nothing without access', async () => {
    disk.write('a.txt', 'old')
    await openDisk()
    await files.open(entry('a.txt'))
    disk.permission = 'prompt'
    disk.answer = 'denied'
    expect(await files.saveFile(new File(['new'], 'a.txt'))).toBe(false)
    expect(disk.contents()).toEqual({ 'a.txt': 'old' })
  })

  it('keeps the password when a zip is saved twice', async () => {
    await files.openUploads([await makeZip('a.zip', { 'a.txt': 'a' }, { password: 'pass' })])
    for (const content of ['first', 'second']) {
      const opening = files.open(entry('a.txt'))
      if (content === 'first') {
        expect((await answer('wrong')).problem).not.toBeNull()
        await answer('pass')
      }
      await opening
      await files.saveFile(new File([content], 'a.txt'))
      await files.saveZip()
    }
    expect(downloads).toHaveLength(2)
    const [saved] = await new ZipReader(new BlobReader(downloads[1]!), { password: 'pass' }).getEntries()
    expect(saved!.encrypted).toBe(true)
    const contents = saved!.directory ? '' : await (await saved!.getData(new BlobWriter())).text()
    expect(contents).toBe('second')
  })
})

describe('unlocking', () => {
  it('asks for a password when the field is empty', async () => {
    await files.openUploads([await makeZip('a.zip', { 'a.txt': 'a' }, { password: 'pass' })])
    const opening = files.open(entry('a.txt'))
    expect((await answer('')).problem).toBe('Enter a password.')
    await answer(null)
    await opening
    expect(files.opened.value).toBeNull()
  })

  it('explains that accents can fail', async () => {
    const contents = { 'a.txt': 'secret text' }
    await files.openUploads([await makeZip('a.zip', contents, { password: 'pass', zipCrypto: true })])
    const opening = files.open(entry('a.txt'))
    expect((await answer('wrong')).problem).toMatch(/^This password is wrong.*\.$/)
    expect((await answer('wrong')).problem).not.toContain('accents')
    expect((await answer('pass\u00e9')).problem).toMatch(
      /^This password is wrong.*\. Passwords with accents can fail when the zip was made by an older program\.$/,
    )
    await answer('pass')
    await opening
    expect(files.opened.value?.name).toBe('a.txt')
  })

  it('always blames the password when it is wrong', async () => {
    const contents = { 'a.txt': 'secret' }
    await files.openUploads([await makeZip('a.zip', contents, { password: 'pass', zipCrypto: true })])
    const opening = files.open(entry('a.txt'))
    const { check } = (await vi.waitFor(() => dialogs.question.value!.input))!
    for (let number = 0; number < 2000; number++) {
      expect(await check!(`w${number}`)).toMatch(/^This password is wrong/)
    }
    await answer('pass')
    await opening
    expect(files.opened.value?.name).toBe('a.txt')
  })
})

describe('saving another archive as a zip', () => {
  async function openAndEdit(archive: FakeArchive) {
    unpacked.archive = archive
    const opening = files.openUploads([text('box.7z', '7z')])
    if (archive.password) await answer(archive.password)
    await opening
    await files.open(entry('a.txt'))
    await files.saveFile(new File(['edited'], 'a.txt'))
  }

  it('keeps its password for every file, and says so', async () => {
    await openAndEdit({ password: 'pass', files: { 'a.txt': 'a', 'b.txt': 'b' } })
    await files.saveZip()
    expect(await readZip(downloads[0]!, 'pass')).toEqual({ 'a.txt': 'edited', 'b.txt': 'b' })
    expect(files.notice.value?.text).toContain('The zip has the same password as box.7z.')
    expect(files.archive.value).toMatchObject({ name: 'box.zip', locked: false })
  })

  it('gives no password when the archive had none', async () => {
    await openAndEdit({ password: '', files: { 'a.txt': 'a' } })
    await files.saveZip()
    expect(await readZip(downloads[0]!)).toEqual({ 'a.txt': 'edited' })
    expect(files.notice.value?.text).toBe('Saved box.zip.')
  })

  it('asks first when the archive hides the names of its files', async () => {
    await openAndEdit({ password: 'pass', hidesNames: true, files: { 'a.txt': 'a' } })
    const refused = files.saveZip()
    expect((await answer(null)).question.title).toBe('The file names will be readable')
    await refused
    expect(downloads).toEqual([])
    const accepted = files.saveZip()
    await answer()
    await accepted
    expect(await readZip(downloads[0]!, 'pass')).toEqual({ 'a.txt': 'edited' })
  })

  it('uses the password of the zip around an archive without one', async () => {
    unpacked.archive = { password: '', files: { 'a.txt': 'a' } }
    const outer = files.openUploads([await makeZip('outer.zip', { 'box.7z': '7z' }, { password: 'pass' })])
    await outer
    const opening = files.open(entry('box.7z'))
    await answer('pass')
    await opening
    await files.open(entry('a.txt'))
    await files.saveFile(new File(['edited'], 'a.txt'))
    await files.saveZip()
    expect(files.notice.value?.text).toBe('Saved box.zip. The zip has the same password as outer.zip.')
    await files.goUp(1)
    const made = entry('box.zip')
    if (made.kind !== 'file') throw new Error('Not a file')
    expect(await readZip(await made.read(), 'pass')).toEqual({ 'a.txt': 'edited' })
  })
})

describe('a new zip of files in an archive', () => {
  const CONTENTS = { 'a.txt': 'a', 'dir/b.txt': 'b', 'dir/c.txt': 'c' }

  async function openZip(name: string, contents: Record<string, string>, password?: string) {
    await files.openUploads([await makeZip(name, contents, { password })])
  }

  it('keeps the password in a download, and says so', async () => {
    await openZip('prot.zip', CONTENTS, 'pass')
    const downloading = files.downloadItems([entry('dir')])
    await answer('pass')
    await downloading
    expect(downloads[0]!.name).toBe('dir.zip')
    expect(await readZip(downloads[0]!, 'pass')).toEqual({ 'dir/b.txt': 'b', 'dir/c.txt': 'c' })
    expect(files.notice.value?.text).toBe('Downloading dir. The zip has the same password as prot.zip.')

    await files.downloadItems([entry('a.txt')])
    expect(await downloads[1]!.text()).toBe('a')
    expect(files.notice.value?.text).toBe('Downloading a.txt.')
  })

  it('keeps the password in a created zip, and says so', async () => {
    await openZip('prot.zip', CONTENTS, 'pass')
    const zipping = files.createZip([entry('a.txt'), entry('dir')])
    await answer('pass')
    await vi.waitFor(() => expect(dialogs.question.value?.title).toBe('Create zip'))
    await answer('made.zip')
    await zipping
    expect(files.notice.value?.text).toBe('Created made.zip. The zip has the same password as prot.zip.')
    await files.downloadItems([entry('made.zip')])
    expect(await readZip(downloads[0]!, 'pass')).toEqual(CONTENTS)
  })

  it('uses the password of the archive around a zip without one', async () => {
    const inner = await (await makeZip('inner.zip', CONTENTS)).read()
    const writer = new ZipWriter(new BlobWriter(), { password: 'pass' })
    await writer.add('inner.zip', new BlobReader(inner))
    await files.openUploads([fileEntry(new File([await writer.close()], 'outer.zip'))])
    const opening = files.open(entry('inner.zip'))
    await answer('pass')
    await opening
    await files.downloadItems([entry('dir')])
    expect(await readZip(downloads[0]!, 'pass')).toEqual({ 'dir/b.txt': 'b', 'dir/c.txt': 'c' })
    expect(files.notice.value?.text).toContain('the same password as outer.zip.')
  })

  it('has no password when the archive has none', async () => {
    await openZip('open.zip', CONTENTS)
    await files.downloadItems([entry('dir')])
    expect(await readZip(downloads[0]!)).toEqual({ 'dir/b.txt': 'b', 'dir/c.txt': 'c' })
    expect(files.notice.value?.text).toBe('Downloading dir.')
  })
})

describe('deleting', () => {
  it('can be undone on disk', async () => {
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    await openDisk()
    await files.remove([entry('a.txt')])
    expect(names()).toEqual(['Web Files - Deleted', 'b.txt'])
    files.notice.value!.action!.run()
    await vi.waitFor(() => expect(names()).toEqual(['a.txt', 'b.txt']))
    expect(disk.contents()).toEqual({ 'a.txt': 'a', 'b.txt': 'b' })
  })

  it('for good only happens after a question', async () => {
    disk.write('a.txt', 'a')
    await openDisk()
    const cancelled = files.remove([entry('a.txt')], true)
    expect((await answer(null)).question.danger).toBe(true)
    await cancelled
    expect(disk.contents()).toEqual({ 'a.txt': 'a' })
    const confirmed = files.remove([entry('a.txt')], true)
    await answer()
    await confirmed
    expect(disk.contents()).toEqual({})
  })

  it('only offers to delete the rest for good when that is what failed', async () => {
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    disk.fail('write', 'b.txt', 'QuotaExceededError')
    await openDisk()
    await files.remove(files.entries.value.slice())
    files.notice.value!.action!.run()
    expect((await answer()).question.title).toContain('b.txt')
    await vi.waitFor(() => expect(disk.contents()).not.toHaveProperty('b.txt'))
    expect(Object.values(disk.contents())).toEqual(['a'])
  })
})

describe('moving, renaming and extracting', () => {
  it('moves items to another folder', async () => {
    disk.write('a.txt', 'a')
    disk.write('sub/b.txt', 'b')
    await openDisk()
    const target = entry('sub')
    if (target.kind !== 'directory') throw new Error('Not a folder')
    await files.transfer('move', [entry('a.txt')], await target.open(), files.path.value[0]!)
    expect(disk.contents()).toEqual({ 'sub/b.txt': 'b', 'sub/a.txt': 'a' })
  })

  it('refuses a name that is taken, also in another case', async () => {
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    await openDisk()
    const renaming = files.rename(entry('a.txt'))
    expect((await answer('B.TXT')).problem).not.toBeNull()
    await answer('c.txt')
    await renaming
    expect(disk.contents()).toEqual({ 'b.txt': 'b', 'c.txt': 'a' })
  })

  it('warns before suspicious files are put on the disk', async () => {
    await openDisk()
    const [level] = files.path.value
    await files.openUploads([await makeZip('a.zip', { 'invoice.pdf.exe': 'x' })])
    const refused = files.extract(null, level!.folder, level!)
    expect((await answer(null)).question.list?.[0]?.name).toBe('invoice.pdf.exe')
    await refused
    expect(disk.contents()).toEqual({})
    const accepted = files.extract(null, level!.folder, level!)
    await answer()
    await accepted
    expect(disk.contents()).toEqual({ 'a/invoice.pdf.exe': 'x' })
  })
})

// Remove `.fails` when the issue is solved.
describe('known bugs', () => {
  it.fails('#6 warns when a working copy has a new zip', async () => {
    await files.openUploads([text('a.txt', 'a'), text('b.txt', 'b')])
    const zipping = files.createZip([entry('a.txt')])
    await answer('new.zip')
    await zipping
    expect(names()).toContain('new.zip')
    expect(files.unsaved.value).toBe(true)
  })

  it.fails('#8 does not overwrite what another program saved', async () => {
    disk.write('a.txt', 'old')
    await openDisk()
    await files.open(entry('a.txt'))
    disk.write('a.txt', 'from another program', Date.UTC(2026, 5, 1))
    const saving = files.saveFile(new File(['mine'], 'a.txt'))
    await Promise.race([saving, answer(null).catch(() => {})])
    expect(disk.contents()).toEqual({ 'a.txt': 'from another program' })
  })

  it.fails('#174 names the folder that was really made', async () => {
    disk.write('a/old.txt', 'old')
    await openDisk()
    const [level] = files.path.value
    await files.extract(await makeZip('a.zip', { 'new.txt': 'new' }), level!.folder, level!)
    expect(disk.contents()).toHaveProperty('a (2)/new.txt')
    expect(files.notice.value?.text).toContain('a (2)')
  })
})
