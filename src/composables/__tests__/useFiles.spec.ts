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

/** The opened folder on disk. */
const level = () => files.path.value[0]!.folder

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

describe('saving a file that another program changed', () => {
  const save = (content: string) => files.saveFile(new File([content], 'a.txt'))
  const change = (content: string, month = 5) => disk.write('a.txt', content, Date.UTC(2026, month, 1))

  beforeEach(async () => {
    disk.write('a.txt', 'old')
    await openDisk()
    await files.open(entry('a.txt'))
    files.editorChanged.value = true
  })

  it('changes nothing when cancelled', async () => {
    change('other')
    const saving = save('mine')
    expect((await answer(null)).question.title).toBe('a.txt changed on disk')
    expect(await saving).toBe(false)
    expect(disk.contents()).toEqual({ 'a.txt': 'other' })
    expect(files.editorChanged.value).toBe(true)
  })

  it('keeps both versions with a copy, and goes on with that', async () => {
    change('other')
    const saving = save('mine')
    await answer('copy')
    expect(await saving).toBe(true)
    expect(disk.contents()).toEqual({ 'a.txt': 'other', 'a (2).txt': 'mine' })
    expect(files.opened.value?.name).toBe('a (2).txt')
    expect(files.notice.value?.text).toBe('Saved a (2).txt.')
    expect(await save('mine again')).toBe(true)
    expect(disk.contents()).toEqual({ 'a.txt': 'other', 'a (2).txt': 'mine again' })
  })

  it('overwrites only after a question, and asks again for every new change', async () => {
    change('other')
    const saving = save('mine')
    await vi.waitFor(() => expect(dialogs.question.value).not.toBeNull())
    change('newer', 6)
    await answer()
    await answer()
    expect(await saving).toBe(true)
    expect(disk.contents()).toEqual({ 'a.txt': 'mine' })
  })

  it('stops when the change comes while it is being written', async () => {
    disk.when('write', 'a.txt', () => change('other'))
    expect(await save('mine')).toBe(false)
    expect(disk.contents()).toEqual({ 'a.txt': 'other' })
    expect(files.notice.value?.text).toContain('Another program changed it')
  })

  it('does not ask when only the app saved it, or when it is gone', async () => {
    expect(await save('first')).toBe(true)
    expect(await save('second')).toBe(true)
    await level().remove('a.txt')
    expect(await save('third')).toBe(true)
    expect(disk.contents()).toEqual({ 'a.txt': 'third' })
  })

  it('compares with the contents that were shown, not with an older list', async () => {
    change('other')
    const shown = entry('a.txt')
    if (shown.kind !== 'file') throw new Error('Not a file')
    files.showsContents(shown, await shown.read())
    expect(await save('mine')).toBe(true)
    expect(disk.contents()).toEqual({ 'a.txt': 'mine' })
  })

  it('shows that the open file is outdated after a refresh', async () => {
    await files.refresh()
    expect(files.openedIsOutdated.value).toBe(false)
    change('other')
    await files.refresh()
    expect(files.openedIsOutdated.value).toBe(true)
    const saving = save('mine')
    await answer()
    await saving
    expect(files.openedIsOutdated.value).toBe(false)
  })
})

describe('saving a zip that another program changed', () => {
  it('overwrites nothing, and says how to keep the edits', async () => {
    const zip = await (await makeZip('a.zip', { 'a.txt': 'a' })).read()
    await openDisk()
    await level().put('a.zip', fileEntry(zip))
    await files.refresh()
    await files.open(entry('a.zip'))
    await files.open(entry('a.txt'))
    await files.saveFile(new File(['first'], 'a.txt'))
    await files.saveZip()
    expect(files.notice.value).toMatchObject({ kind: 'done' })

    await files.open(entry('a.txt'))
    await files.saveFile(new File(['second'], 'a.txt'))
    disk.write('a.zip', 'other')
    await files.saveZip()
    expect(files.notice.value?.failures?.[0]).toMatchObject({ name: 'a.zip' })
    expect(files.notice.value?.failures?.[0]?.reason).toContain('download the files you edited')
    expect(disk.contents()).toEqual({ 'a.zip': 'other' })
    expect(files.archiveChanged.value).toBe(true)
  })
})

describe('withdrawing access during a copy', () => {
  it('ends the job, and keeps working copies with their edits', async () => {
    await files.openUploads([text('note.txt', 'note')])
    await files.saveFile(new File(['edited'], 'note.txt'))
    disk.write('big.bin', 'big')
    disk.write('sub/a.txt', 'a')
    await openDisk()
    disk.stall('big.bin')
    const sub = entry('sub')
    if (sub.kind !== 'directory') throw new Error('Not a folder')
    const copying = files.transfer('copy', [entry('big.bin')], await sub.open(), files.path.value[0]!)
    await vi.waitFor(() => expect(files.job.value).not.toBeNull())
    disk.permission = 'prompt'
    await copying
    expect(files.job.value).toBeNull()
    expect(files.notice.value).toMatchObject({ kind: 'problem' })
    expect(files.notice.value?.text).toMatch(/^The browser has no permission/)

    expect(files.unsaved.value).toBe(true)
    await files.goTo(files.locations.value.find(({ onDisk }) => !onDisk)!)
    await files.downloadItems([entry('note.txt')])
    expect(await downloads[0]!.text()).toBe('edited')
  })
})

describe('names that appear while a dialog is open', () => {
  /** Another program saves a file just before the question is answered. */
  async function answerAfter(name: string, typed: string) {
    await vi.waitFor(() => expect(dialogs.question.value).not.toBeNull())
    disk.write(name, 'other')
    dialogs.question.value!.answer(typed)
  }

  beforeEach(async () => {
    disk.write('a.txt', 'a')
    await openDisk()
  })

  it('are not replaced by a new zip', async () => {
    const zipping = files.createZip([entry('a.txt')])
    await answerAfter('a.zip', 'a.zip')
    await zipping
    expect(disk.contents()).toMatchObject({ 'a.zip': 'other' })
    expect(names()).toContain('a (2).zip')
    expect(files.notice.value?.text).toBe('Created a (2).zip.')
  })

  it('are not replaced by a new PDF', async () => {
    const saving = files.savePdfCopy('pages.pdf', async (name) => new File(['pdf'], name))
    await answerAfter('pages.pdf', 'pages.pdf')
    await saving
    expect(disk.contents()).toMatchObject({ 'pages.pdf': 'other', 'pages (2).pdf': 'pdf' })
    expect(files.notice.value?.text).toBe('Created pages (2).pdf.')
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

  it('can be undone for what was deleted when something else failed', async () => {
    for (const name of ['a', 'b', 'c']) disk.write(`${name}.txt`, name)
    await openDisk()
    disk.fail('getFile', 'b.txt', 'NotReadableError')
    await files.remove(files.entries.value.slice())
    const notice = files.notice.value!
    expect(notice.text).toContain('What was deleted is in “Web Files - Deleted”.')
    expect(notice.action?.label).toBe('Delete permanently')
    expect(notice.otherAction?.label).toBe('Undo')
    disk.repair()
    expect(Object.keys(disk.contents())).toHaveLength(3)
    expect(disk.contents()).toMatchObject({ 'b.txt': 'b' })
    notice.otherAction!.run()
    await vi.waitFor(() => expect(names()).toEqual(['a.txt', 'b.txt', 'c.txt']))
    expect(disk.contents()).toEqual({ 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' })
  })

  it('has no Undo when nothing was deleted', async () => {
    disk.write('a.txt', 'a')
    await openDisk()
    disk.fail('getFile', 'a.txt', 'NotReadableError')
    await files.remove([entry('a.txt')])
    expect(files.notice.value).toMatchObject({ kind: 'problem', otherAction: undefined })
    expect(files.notice.value?.text).toBe('Some items could not be finished.')

    // A complete copy that is still at its old place too has nothing to undo.
    disk.repair()
    disk.fail('remove', 'a.txt', 'NoModificationAllowedError')
    await files.remove([entry('a.txt')])
    expect(files.notice.value).toMatchObject({ kind: 'problem', otherAction: undefined })
    expect(disk.contents()).toMatchObject({ 'a.txt': 'a' })
  })

  it('can be undone after Stop', async () => {
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    await openDisk()
    disk.when('write', 'b.txt', () => files.job.value!.cancel())
    await files.remove(files.entries.value.slice())
    expect(disk.contents()).toMatchObject({ 'b.txt': 'b' })
    files.notice.value!.otherAction!.run()
    await vi.waitFor(() => expect(names()).toEqual(['a.txt', 'b.txt']))
    expect(disk.contents()).toEqual({ 'a.txt': 'a', 'b.txt': 'b' })
  })

  it('can be undone again after an Undo that failed', async () => {
    for (const name of ['a', 'b']) disk.write(`${name}.txt`, name)
    await openDisk()
    await files.remove(files.entries.value.slice())
    disk.fail('write', 'b.txt', 'QuotaExceededError')
    files.notice.value!.action!.run()
    await vi.waitFor(() => expect(files.notice.value?.kind).toBe('problem'))
    await vi.waitFor(() => expect(files.job.value).toBeNull())
    expect(files.notice.value).toMatchObject({ failures: [{ name: 'b.txt' }], otherAction: { label: 'Undo' } })
    expect(files.notice.value!.text).toContain('Web Files - Deleted')

    disk.repair()
    files.notice.value!.otherAction!.run()
    await vi.waitFor(() => expect(names()).toEqual(['a.txt', 'b.txt']))
    expect(disk.contents()).toEqual({ 'a.txt': 'a', 'b.txt': 'b' })
    expect(files.notice.value).toMatchObject({ kind: 'done', action: undefined })
  })

  it('is not undone twice when only the copy in the deleted files stays', async () => {
    disk.write('a.txt', 'a')
    await openDisk()
    await files.remove([entry('a.txt')])
    disk.fail('remove', 'a.txt', 'NoModificationAllowedError')
    files.notice.value!.action!.run()
    await vi.waitFor(() => expect(files.notice.value?.kind).toBe('problem'))
    await vi.waitFor(() => expect(files.job.value).toBeNull())
    expect(disk.contents()).toMatchObject({ 'a.txt': 'a' })
    expect(files.notice.value!.otherAction).toBeUndefined()
  })

  it('of everything keeps the files that were deleted earlier, and can be undone', async () => {
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    await openDisk()
    await files.remove([entry('a.txt')])
    const [earlier] = Object.keys(disk.contents()).filter((path) => path.endsWith('/a.txt'))
    await files.remove(files.entries.value.slice())
    expect(names()).toEqual(['Web Files - Deleted'])
    expect(disk.contents()).toHaveProperty([earlier!], 'a')
    files.notice.value!.action!.run()
    await vi.waitFor(() => expect(names()).toEqual(['Web Files - Deleted', 'b.txt']))
    expect(disk.contents()).toEqual({ [earlier!]: 'a', 'b.txt': 'b' })
  })

  it('of only the deleted files is permanent, and says what that means', async () => {
    disk.write('a.txt', 'a')
    await openDisk()
    await files.remove([entry('a.txt')])
    const emptying = files.remove([entry('Web Files - Deleted')])
    const { question } = await answer()
    await emptying
    expect(question.body).toContain('deleted earlier')
    expect(disk.contents()).toEqual({})
    expect(files.notice.value).toMatchObject({ kind: 'done', action: undefined })
  })

  it('of everything with Shift is permanent for the deleted files too', async () => {
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    await openDisk()
    await files.remove([entry('a.txt')])
    const deleting = files.remove(files.entries.value.slice(), true)
    await answer()
    await deleting
    expect(disk.contents()).toEqual({})
  })

  it('for good on a full disk leaves no copies behind', async () => {
    disk.write('Photos/1.jpg', '1')
    disk.write('Photos/2.jpg', '2')
    disk.fail('write', '2.jpg', 'QuotaExceededError')
    await openDisk()
    await files.remove([entry('Photos')])
    expect(disk.contents()).toEqual({ 'Photos/1.jpg': '1', 'Photos/2.jpg': '2' })
    files.notice.value!.action!.run()
    await answer()
    await vi.waitFor(() => expect(disk.contents()).toEqual({}))
  })

  it('for good is not offered for a file that another program changed', async () => {
    const change = () => disk.write('a.txt', 'NEW', Date.UTC(2026, 6, 1))
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    await openDisk()
    disk.when('write', 'a.txt', change)
    await files.remove([entry('a.txt')])
    expect(files.notice.value).toMatchObject({ kind: 'problem', failures: [{ name: 'a.txt' }] })
    expect(files.notice.value?.action).toBeUndefined()

    disk.write('a.txt', 'a')
    await files.refresh()
    disk.when('write', 'a.txt', change)
    disk.fail('write', 'b.txt', 'QuotaExceededError')
    await files.remove([entry('a.txt'), entry('b.txt')])
    files.notice.value!.action!.run()
    expect((await answer()).question.title).toBe('Delete b.txt?')
    await vi.waitFor(() => expect(disk.contents()).toEqual({ 'a.txt': 'NEW' }))
  })

  it('names a new zip that could not be removed after Stop', async () => {
    disk.write('a.txt', 'a')
    await openDisk()
    disk.fail('create', 'a.zip', 'NotReadableError')
    disk.fail('remove', 'a.zip', 'NoModificationAllowedError')
    const zipping = files.createZip([entry('a.txt')])
    await answer('a.zip')
    files.job.value?.cancel()
    await zipping
    expect(files.notice.value).toMatchObject({ kind: 'problem', failures: [{ name: 'a.zip' }] })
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

describe('Undo for something that is closed', () => {
  it('is gone with the working copy, after a question about the edits it could bring back', async () => {
    await files.openUploads([text('a.txt', 'a'), text('b.txt', 'b')])
    await files.open(entry('a.txt'))
    await files.saveFile(new File(['edited'], 'a.txt'))
    await files.remove([entry('a.txt')])

    const staying = files.removeLocation(files.current.value!)
    await answer(null)
    await staying
    expect(files.notice.value?.action?.label).toBe('Undo')

    const closing = files.removeLocation(files.current.value!)
    await answer()
    await closing
    expect(files.locations.value).toEqual([])
    expect(files.notice.value).toBeNull()
    expect(files.unsaved.value).toBe(false)
  })

  it('is gone with the edits in a zip', async () => {
    await files.openUploads([await makeZip('a.zip', { 'm.txt': 'm', 'n.txt': 'n' })])
    await files.remove([entry('m.txt')])
    const leaving = files.goUp(0)
    await answer()
    await leaving
    expect(files.notice.value).toBeNull()
  })

  it('still works from another folder', async () => {
    disk.write('a.txt', 'a')
    disk.write('sub/b.txt', 'b')
    await openDisk()
    await files.remove([entry('a.txt')])
    await files.open(entry('sub'))
    files.notice.value!.action!.run()
    await vi.waitFor(() => expect(files.notice.value?.text).toBe('Restored a.txt.'))
    expect(disk.contents()).toEqual({ 'a.txt': 'a', 'sub/b.txt': 'b' })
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

  it('names the folder that was really made when extracting', async () => {
    disk.write('a/old.txt', 'old')
    await openDisk()
    await files.extract(await makeZip('a.zip', { 'new.txt': 'new' }), level(), files.path.value[0]!)
    expect(disk.contents()).toHaveProperty('a (2)/new.txt')
    expect(files.notice.value?.text).toBe('Extracted to “a (2)”.')
  })

  it('names the new name of one item that is added, copied, moved or put back', async () => {
    disk.write('a.txt', 'a')
    disk.write('sub/a.txt', 'old')
    await openDisk()
    const [top, sub] = [files.path.value[0]!, entry('sub')]
    if (sub.kind !== 'directory') throw new Error('Not a folder')
    const shown = () => files.notice.value?.text

    await files.addEntries([text('a.txt', 'added')])
    expect(shown()).toBe('Added a.txt. The new name is “a (2).txt”.')
    await files.transfer('copy', [entry('a.txt')], await sub.open(), top)
    expect(shown()).toBe('Copied a.txt to “sub”. The new name is “a (2).txt”.')
    await files.transfer('move', [entry('a.txt')], await sub.open(), top)
    expect(shown()).toBe('Moved a.txt to “sub”. The new name is “a (3).txt”.')

    await files.remove([entry('sub')])
    disk.write('sub/other.txt', 'other')
    files.notice.value!.action!.run()
    await vi.waitFor(() => expect(shown()).toBe('Restored sub. The new name is “sub (2)”.'))
    await files.transfer('copy', files.entries.value.slice(), await level().createFolder('new'), top)
    expect(shown()).not.toContain('new name')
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
})
