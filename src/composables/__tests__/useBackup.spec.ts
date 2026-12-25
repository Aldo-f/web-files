// @vitest-environment node
import { BlobReader, ZipReader } from '@zip.js/zip.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDisk } from '@/lib/__tests__/fakeDisk'
import { fakeLocks } from '@/lib/__tests__/fakeLocks'
import { fileEntry } from '@/lib/folders'

const cleared = vi.hoisted(() => ({ database: false }))
vi.mock('@/lib/storage', () => ({
  loadFolders: async () => [],
  saveFolder: async () => {},
  forgetFolder: async () => {},
  clearStorage: async () => {
    cleared.database = true
    localStorage.clear()
  },
}))

vi.mock('@/lib/convert', async (original) => ({
  ...(await original<typeof import('@/lib/convert')>()),
  convertPicture: async ({ file }: { file: Blob }) => ({ blob: file }),
}))

/** The private storage of the browser. */
let disk: FakeDisk
let locks: ReturnType<typeof fakeLocks>

beforeEach(() => {
  disk = new FakeDisk()
  locks = fakeLocks()
  const settings = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => settings.get(key) ?? null,
    setItem: (key: string, value: string) => void settings.set(key, value),
    clear: () => settings.clear(),
  })
  vi.stubGlobal('window', { open: vi.fn() })
  vi.stubGlobal('FileSystemFileHandle', class {
    createWritable() {}
  })
  // Locks of a tab that is gone are free again.
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => disk.root }, get locks() { return locks } })
})

const text = (name: string, content: string) => fileEntry(new File([content], name))

/** One tab. Each has its own state, as after a reload. */
async function openTab() {
  vi.resetModules()
  const files = (await import('../useFiles')).useFiles()
  const { question } = (await import('../useDialogs')).useDialogs()
  const backup = (await import('../useBackup')).useBackup()
  const asked = () =>
    vi.waitFor(() => {
      if (!question.value) throw new Error('No question')
      return question.value
    })
  const answer = async (value: string | null) => {
    const found = await asked()
    found.answer(value)
    return found
  }
  const edit = async (name: string, content: string) => {
    await files.open(files.entries.value.find((entry) => entry.name === name)!)
    await files.saveFile(new File([content], name))
  }
  const names = () => files.entries.value.map(({ name }) => name).sort()
  return { files, question, backup, asked, answer, edit, names }
}

/** The tab that had these locks is gone. */
const crash = () => (locks = fakeLocks())

const contents = () => Object.entries(disk.contents())
const backedUp = () => contents().filter(([path]) => !path.endsWith('.json')).map(([, content]) => content).sort()

async function openEdited(name = 'a.txt', content = 'edited') {
  const tab = await openTab()
  await tab.backup.start()
  await tab.files.openUploads([text(name, 'old'), text('other.txt', 'other')])
  await tab.edit(name, content)
  return tab
}

const agree = () => localStorage.setItem('web-files-backup', 'yes')

describe('the choice', () => {
  it('is asked once, and nothing is written before the answer or after "No"', async () => {
    const tab = await openEdited()
    expect((await tab.asked()).title).toContain('your own PC')
    expect(contents()).toEqual([])
    await tab.answer(null)
    await tab.edit('a.txt', 'again')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(tab.question.value).toBeNull()
    expect(contents()).toEqual([])
  })

  it('is also asked when the file was saved before the browser gave its storage', async () => {
    let give = () => {}
    const waiting = new Promise<void>((resolve) => (give = resolve))
    vi.stubGlobal('navigator', { storage: { getDirectory: () => waiting.then(() => disk.root) }, locks })
    const tab = await openTab()
    const starting = tab.backup.start()
    await tab.files.openUploads([text('a.txt', 'old'), text('other.txt', 'other')])
    await tab.edit('a.txt', 'edited')
    give()
    await starting
    await tab.answer('')
    await vi.waitFor(() => expect(backedUp()).toEqual(['edited']))
  })

  it('keeps the file that was saved when the answer is yes', async () => {
    const tab = await openEdited()
    await tab.answer('')
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    expect(backedUp()).toEqual(['edited'])
  })
})

describe('backups', () => {
  beforeEach(agree)

  it('come back after a crash with their name and time, and are kept until downloaded', async () => {
    await openEdited()
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    const [path] = contents()[0]!
    crash()

    const tab = await openTab()
    const starting = tab.backup.start()
    const question = await tab.answer('')
    expect(question.list).toEqual([{ name: 'a.txt', text: expect.stringMatching(/\d/) }])
    await starting
    await vi.waitFor(() => expect(tab.names()).toEqual(['a.txt']))
    const [entry] = tab.files.entries.value
    expect(entry!.kind === 'file' && (await (await entry!.read()).text())).toBe('edited')
    // Still there for another crash.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(Object.keys(disk.contents())).toContain(path)
    expect(contents()).toHaveLength(2)

    const { undownloaded } = tab.files
    for (const { file } of [...undownloaded.value.values()].flat()) file.edited!.kept = true
    await tab.files.confirmDownloads()
    await vi.waitFor(() => expect(backedUp()).toEqual([]))
  })

  it('come from every tab, but not from one that is still open', async () => {
    await openEdited('a.txt', 'first')
    await openEdited('b.txt', 'second')
    await vi.waitFor(() => expect(contents()).toHaveLength(4))
    const later = await openTab()
    await later.backup.start()
    expect(later.question.value).toBeNull()
    crash()
    const tab = await openTab()
    const starting = tab.backup.start()
    const { list } = await tab.answer('')
    expect(list!.map(({ name }) => name).sort()).toEqual(['a.txt', 'b.txt'])
    await starting
    await vi.waitFor(() => expect(tab.names()).toEqual(['a.txt', 'b.txt']))
  })

  it('are offered later when the browser still keeps the lock of a tab that is gone', async () => {
    disk.write('web-files-backup/gone/id', 'text')
    disk.write('web-files-backup/gone/id.json', JSON.stringify({ name: 'a.txt', time: Date.now(), isChecked: true }))
    const { claim } = await import('@/lib/locks')
    const release = await claim('backup gone')
    const tab = await openTab()
    await tab.backup.start()
    expect(tab.question.value).toBeNull()
    release()
    expect((await tab.asked()).list).toMatchObject([{ name: 'a.txt' }])
  })

  it('stay after "Not now", and leave nothing after "Delete"', async () => {
    await openEdited()
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    for (const [choice, left] of [[null, 2], ['delete', 0]] as const) {
      crash()
      const tab = await openTab()
      const starting = tab.backup.start()
      await tab.answer(choice)
      await starting
      await vi.waitFor(() => expect(contents().filter(([, content]) => content)).toHaveLength(left))
    }
  })

  it('are removed after 7 days without a question', async () => {
    await openEdited()
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    crash()
    vi.useFakeTimers({ now: Date.now() + 7.1 * 24 * 60 * 60 * 1000, toFake: ['Date'] })
    try {
      const tab = await openTab()
      await tab.backup.start()
      expect(tab.question.value).toBeNull()
      expect(backedUp()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('that were not written completely are removed', async () => {
    disk.write('web-files-backup/tab/id', 'half')
    const tab = await openTab()
    await tab.backup.start()
    expect(tab.question.value).toBeNull()
    expect(disk.contents()).toEqual({})
  })

  it('hold only the last version', async () => {
    const tab = await openEdited()
    for (const content of ['two', 'three']) await tab.edit('a.txt', content)
    await vi.waitFor(() => expect(backedUp()).toEqual(['three']))
  })

  it('go away when the working copy is closed after a question', async () => {
    const tab = await openEdited()
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    const closing = tab.files.removeLocation(tab.files.current.value!)
    await tab.answer('')
    await closing
    await vi.waitFor(() => expect(backedUp()).toEqual([]))
  })

  it('tell when the storage is full, and the file is still saved', async () => {
    vi.spyOn(disk, 'check').mockImplementation((step) => {
      if (step === 'write') throw new DOMException('Full', 'QuotaExceededError')
    })
    const tab = await openEdited()
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/Saved a\.txt in the working copy\..*no backup of a\.txt.*no more room/))
    expect(tab.files.unsaved.value).toBe(true)
    expect(backedUp().filter(Boolean)).toEqual([])
    const [entry] = tab.files.entries.value
    expect(entry!.kind === 'file' && (await (await entry!.read()).text())).toBe('edited')
  })
})

describe('an edited zip', () => {
  beforeEach(agree)

  async function editZip(password?: string) {
    const { BlobWriter, TextReader, ZipWriter } = await import('@zip.js/zip.js')
    const writer = new ZipWriter(new BlobWriter(), { password })
    await writer.add('a.txt', new TextReader('old'))
    const file = new File([await writer.close()], 'box.zip')
    const tab = await openTab()
    await tab.backup.start()
    const opening = tab.files.openUploads([fileEntry(file)])
    await opening
    if (password) {
      const opened = tab.files.open(tab.files.entries.value[0]!)
      const { input } = await tab.asked()
      expect(await input!.check!(password)).toBeNull()
      await tab.answer(password)
      await opened
    }
    await tab.edit('a.txt', 'secret text')
    return tab
  }

  const stored = async () => {
    const all = await disk.root.getDirectoryHandle('web-files-backup')
    for await (const tab of all.values()) {
      for await (const file of (tab as FileSystemDirectoryHandle).values()) {
        if (!file.name.endsWith('.json')) return (file as FileSystemFileHandle).getFile()
      }
    }
    throw new Error('Nothing')
  }

  it('is kept as a whole', async () => {
    await editZip()
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    const [entry] = await new ZipReader(new BlobReader(await stored())).getEntries()
    expect(entry).toMatchObject({ filename: 'a.txt', encrypted: false })
  })

  it('stays closed with its own password, and that password is not stored', async () => {
    await editZip('hunter2')
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    const [entry] = await new ZipReader(new BlobReader(await stored())).getEntries()
    expect(entry).toMatchObject({ filename: 'a.txt', encrypted: true })
    expect(JSON.stringify(disk.contents())).not.toMatch(/hunter2|secret text/)
  })
})

describe('what comes from an archive with a password', () => {
  const PASSWORD = 'hunter2'
  const SECRET = 'secret text'
  beforeEach(agree)

  async function makeZip(files: Record<string, string | File>, password?: string) {
    const { BlobWriter, ZipWriter } = await import('@zip.js/zip.js')
    const writer = new ZipWriter(new BlobWriter(), { password })
    for (const [name, content] of Object.entries(files)) await writer.add(name, new BlobReader(new Blob([content])))
    return new File([await writer.close()], 'box.zip')
  }

  type Tab = Awaited<ReturnType<typeof openTab>>

  async function openWith(files: Record<string, string | File>, password?: string) {
    const zip = await makeZip(files, password)
    const tab = await openTab()
    await tab.backup.start()
    await tab.files.openUploads([fileEntry(zip), text('plain.txt', 'plain')])
    return tab
  }

  const find = (tab: Tab, name: string) => {
    const found = tab.files.entries.value.find((entry) => entry.name === name)
    if (found?.kind !== 'file') throw new Error(`No ${name} in ${tab.names()}`)
    return found
  }

  /** Does something that asks for the password. */
  async function unlock(tab: Tab, action: () => Promise<unknown>) {
    const doing = action()
    const { input } = await tab.asked()
    expect(await input!.check!(PASSWORD)).toBeNull()
    await tab.answer(PASSWORD)
    await doing
  }

  /** The names in a zip can be seen without the password, so only the first file asks for it. */
  async function openLocked(tab: Tab, zip: string, first: string) {
    await tab.files.open(find(tab, zip))
    await unlock(tab, () => tab.files.open(find(tab, first)))
  }

  const copyOut = async (tab: Tab, action: 'copy' | 'move', name: string) => {
    const [top] = tab.files.path.value
    await tab.files.transfer(action, [find(tab, name)], top!.folder, top!)
    await tab.files.goUp(0)
  }

  /** A backup of something else shows that the rest was looked at. */
  async function expectNothing(tab: Tab, about: RegExp) {
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(about))
    await tab.edit('plain.txt', 'plain edit')
    await vi.waitFor(() => expect(backedUp()).toContain('plain edit'))
    for (const [path, content] of contents()) {
      expect(path + content).not.toMatch(/secret|a\.txt|hunter2/)
      expect(content).toMatch(/plain/)
    }
  }

  it('is not kept after extracting, and after an edit or another name', async () => {
    const tab = await openWith({ 'a.txt': SECRET, 'b.txt': SECRET }, PASSWORD)
    const [top] = tab.files.path.value
    await unlock(tab, () => tab.files.extract(find(tab, 'box.zip'), top!.folder, top!))
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of .\.txt and 1 other file, .*password/))
    await tab.files.open(tab.files.entries.value.find(({ name }) => name === 'box')!)
    await tab.edit('a.txt', `${SECRET} 2`)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/Saved a\.txt in the working copy\. There is no backup of a\.txt, .*changes are lost/))
    const renaming = tab.files.rename(find(tab, 'a.txt'))
    await tab.answer('c.txt')
    await renaming
    await tab.edit('c.txt', `${SECRET} 3`)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of c\.txt,/))
    await tab.files.goUp(0)
    await expectNothing(tab, /./)
  })

  it.each(['copy', 'move'] as const)('is not kept after a %s out of the archive', async (action) => {
    const tab = await openWith({ 'a.txt': SECRET, 'b.txt': 'b' }, PASSWORD)
    await openLocked(tab, 'box.zip', 'a.txt')
    const [top] = tab.files.path.value
    await tab.files.transfer(action, [find(tab, 'a.txt')], top!.folder, top!)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of a\.txt,/))
    await tab.files.goUp(0)
    await tab.edit('a.txt', `${SECRET} 2`)
    await expectNothing(tab, /no backup of a\.txt,/)
  })

  it('is not kept in a zip without a password inside the archive', async () => {
    const inner = await makeZip({ 'a.txt': SECRET })
    const tab = await openWith({ 'inner.zip': inner }, PASSWORD)
    await openLocked(tab, 'box.zip', 'inner.zip')
    await tab.edit('a.txt', `${SECRET} 2`)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of inner\.zip,/))
    expect(contents()).toEqual([])
  })

  it('is not kept in such a zip after copying it out and saving it', async () => {
    const inner = await makeZip({ 'a.txt': SECRET })
    const tab = await openWith({ 'inner.zip': inner }, PASSWORD)
    await openLocked(tab, 'box.zip', 'inner.zip')
    await tab.files.goUp(1)
    await copyOut(tab, 'copy', 'inner.zip')
    await tab.files.open(find(tab, 'inner.zip'))
    await tab.edit('a.txt', `${SECRET} 2`)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of inner\.zip,/))
    expect(contents()).toEqual([])
  })

  it('stays protected in an archive with a password inside another zip', async () => {
    const inner = await makeZip({ 'a.txt': SECRET }, PASSWORD)
    const tab = await openWith({ 'inner.zip': inner })
    await tab.files.open(find(tab, 'box.zip'))
    await openLocked(tab, 'inner.zip', 'a.txt')
    await tab.edit('a.txt', `${SECRET} 2`)
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    // Back in the outer zip, the inner one still has its password.
    await tab.files.saveZip()
    await vi.waitFor(async () => expect(JSON.stringify(disk.contents())).toContain('box.zip'))
    expect(JSON.stringify(disk.contents())).not.toMatch(/secret text|hunter2/)
  })

  it('is not kept in another zip that it is put in', async () => {
    const inner = await makeZip({ 'a.txt': SECRET }, PASSWORD)
    const tab = await openWith({ 'inner.zip': inner, 'own.txt': 'own' })
    await tab.files.open(find(tab, 'box.zip'))
    await tab.edit('own.txt', 'own edit')
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    const [, box] = tab.files.path.value
    await unlock(tab, () => tab.files.extract(find(tab, 'inner.zip'), box!.folder, box!))
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of box\.zip,/))
    // Also not the backup from before that.
    await vi.waitFor(() => expect(contents()).toEqual([]))
  })

  it('may be kept in a new zip with a password, but not after it comes out of that again', async () => {
    const tab = await openWith({ 'a.txt': SECRET }, PASSWORD)
    await openLocked(tab, 'box.zip', 'a.txt')
    await copyOut(tab, 'copy', 'a.txt')
    const creating = tab.files.createZip([find(tab, 'a.txt')])
    Object.assign((await tab.asked()).zip!, { isProtected: true, password: PASSWORD })
    await tab.answer('new.zip')
    await creating
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    expect(JSON.stringify(disk.contents())).toContain('new.zip')
    expect(JSON.stringify(disk.contents())).not.toMatch(/secret text|hunter2/)

    const [top] = tab.files.path.value
    await unlock(tab, () => tab.files.extract(find(tab, 'new.zip'), top!.folder, top!))
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/^Extracted.* no backup of a\.txt,/))
    expect(contents()).toHaveLength(2)
  })

  it('is not kept in a new zip in the archive when that gets no password', async () => {
    const tab = await openWith({ 'a.txt': SECRET }, PASSWORD)
    await openLocked(tab, 'box.zip', 'a.txt')
    const creating = tab.files.createZip([find(tab, 'a.txt')])
    Object.assign((await tab.asked()).zip!, { isProtected: false })
    await tab.answer('new.zip')
    await creating
    await tab.files.open(find(tab, 'new.zip'))
    await tab.edit('a.txt', `${SECRET} 2`)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of new\.zip,/))
    // The archive around it may be kept, with its password. A zip always shows its names.
    expect(JSON.stringify(disk.contents())).not.toMatch(/secret text|hunter2/)
    const infos = contents().filter(([path]) => path.endsWith('.json'))
    expect(infos.map(([, info]) => JSON.parse(info).name)).toEqual(['box.zip'])
  })

  it('is not kept in pictures that are made from it', async () => {
    const tab = await openWith({ 'a.txt': SECRET }, PASSWORD)
    await openLocked(tab, 'box.zip', 'a.txt')
    await copyOut(tab, 'copy', 'a.txt')
    await tab.files.open(find(tab, 'a.txt'))
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of a\.txt,/))
    await tab.files.savePictures('page.png', 1, async function* () {
      yield { file: new File([SECRET], 'page.png'), isComplete: true }
    })
    await expectNothing(tab, /no backup of page\.png,/)
  })

  it('is not kept in an attachment of an email from it, but that of another email is', async () => {
    const mail = (content: string) => [
      'From: ann@example.com', 'Content-Type: multipart/mixed; boundary=x', '', '--x', 'Content-Disposition: attachment; filename="a.txt"', '', content, '--x--', '',
    ].join('\r\n')
    const tab = await openWith({ 'mail.eml': mail(SECRET) }, PASSWORD)
    await openLocked(tab, 'box.zip', 'mail.eml')
    await tab.files.openAttachment('a.txt')
    await tab.edit('a.txt', `${SECRET} 2`)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of mail\.zip,/))
    expect(contents()).toEqual([])

    const other = await openTab()
    await other.backup.start()
    await other.files.openUploads([text('mail.eml', mail('plain'))])
    await other.files.openAttachment('a.txt')
    await other.edit('a.txt', 'plain edit')
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
  })

  it('is not kept in a PDF that is made from it', async () => {
    const tab = await openWith({ 'a.txt': SECRET }, PASSWORD)
    await openLocked(tab, 'box.zip', 'a.txt')
    await copyOut(tab, 'copy', 'a.txt')
    await tab.files.open(find(tab, 'a.txt'))
    const saving = tab.files.savePdfCopy('pages.pdf', async (name) => new File([SECRET], name))
    await tab.answer('pages.pdf')
    expect(await saving).toBe(true)
    await expectNothing(tab, /no backup of pages\.pdf,/)
  })

  it('is not kept when the archive hides its names, because a zip shows them', async () => {
    const tab = await openWith({ 'a.txt': SECRET }, PASSWORD)
    await openLocked(tab, 'box.zip', 'a.txt')
    Object.assign(tab.files.archive.value!, { hidesNames: true })
    await tab.edit('a.txt', `${SECRET} 2`)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of box\.zip,/))
    expect(contents()).toEqual([])
  })

  it('is told after a job, whose own message would take its place', async () => {
    const inner = await makeZip({ 'a.txt': SECRET }, PASSWORD)
    const tab = await openWith({ 'inner.zip': inner })
    await tab.files.open(find(tab, 'box.zip'))
    const [, box] = tab.files.path.value
    await unlock(tab, () => tab.files.extract(find(tab, 'inner.zip'), box!.folder, box!))
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/^Extracted.* no backup of box\.zip,/))
  })

  /** Backups of the archive itself may be there, with its password. */
  async function expectOnlyLocked() {
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(JSON.stringify(disk.contents())).not.toMatch(/secret text|hunter2/)
    const infos = contents().filter(([path]) => path.endsWith('.json'))
    for (const [, info] of infos) expect(JSON.parse(info).name).toBe('box.zip')
  }

  /** Undoes the last action, and waits until that is done. */
  async function undo(tab: Tab) {
    const before = tab.files.lastStep.value
    expect(before).not.toBeNull()
    tab.files.undoLast()
    await vi.waitFor(() => expect(tab.files.lastStep.value).not.toBe(before))
    await vi.waitFor(() => expect(tab.files.job.value).toBeNull())
  }

  it('is not kept after undoing a new name or a deletion', async () => {
    const tab = await openWith({ 'a.txt': SECRET }, PASSWORD)
    await openLocked(tab, 'box.zip', 'a.txt')
    await copyOut(tab, 'copy', 'a.txt')
    const renaming = tab.files.rename(find(tab, 'a.txt'))
    await tab.answer('c.txt')
    await renaming
    await undo(tab)
    expect(tab.names()).toContain('a.txt')
    await tab.edit('a.txt', `${SECRET} 2`)
    const removing = tab.files.remove([find(tab, 'a.txt')])
    if (tab.question.value) await tab.answer('')
    await removing
    expect(tab.names()).not.toContain('a.txt')
    await undo(tab)
    expect(tab.names()).toContain('a.txt')
    await tab.edit('a.txt', `${SECRET} 3`)
    await expectNothing(tab, /no backup of a\.txt,/)
  })

  it('is not kept after undoing a move out of the archive', async () => {
    const tab = await openWith({ 'a.txt': SECRET, 'b.txt': 'b' }, PASSWORD)
    const [top] = tab.files.path.value
    await openLocked(tab, 'box.zip', 'a.txt')
    await tab.files.transfer('move', [find(tab, 'a.txt')], top!.folder, top!)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of a\.txt,/))
    expect(tab.names()).toEqual(['b.txt'])
    await undo(tab)
    expect(tab.names()).toEqual(['a.txt', 'b.txt'])
    expect((await top!.folder.names()).sort()).toEqual(['box.zip', 'plain.txt'])
    await tab.edit('a.txt', `${SECRET} 2`)
    await expectOnlyLocked()
  })

  it('is not kept when undoing a move takes another file with that name out of the archive', async () => {
    const tab = await openWith({ 'a.txt': SECRET, 'b.txt': SECRET }, PASSWORD)
    const [top] = tab.files.path.value
    await openLocked(tab, 'box.zip', 'a.txt')
    const box = tab.files.path.value.at(-1)!
    const from = { folder: top!.folder, archive: null }
    const plain = (await top!.folder.list()).find(({ name }) => name === 'plain.txt')!
    await tab.files.transfer('move', [plain], box.folder, box, from)
    const move = tab.files.lastStep.value!
    // Not with the app, because that can only undo what came later first.
    await box.folder.remove('plain.txt')
    const secret = (await box.folder.list()).find(({ name }) => name === 'b.txt')!
    if (secret.kind === 'file') await box.folder.put('plain.txt', secret)
    expect(tab.files.lastStep.value).toBe(move)
    await undo(tab)
    const back = (await top!.folder.list()).find(({ name }) => name === 'plain.txt')
    expect(back).toMatchObject({ secret: true })
    await expectOnlyLocked()
  })

  it('is not kept after several files get another name', async () => {
    const tab = await openWith({ 'a.txt': SECRET, 'b.txt': SECRET }, PASSWORD)
    const [top] = tab.files.path.value
    await openLocked(tab, 'box.zip', 'a.txt')
    await tab.files.transfer('copy', [find(tab, 'a.txt'), find(tab, 'b.txt')], top!.folder, top!)
    await tab.files.goUp(0)
    // They take over each other's names, which needs a temporary one.
    await tab.files.renameSeveral([{ entry: find(tab, 'a.txt'), name: 'b.txt' }, { entry: find(tab, 'b.txt'), name: 'a.txt' }])
    for (const name of ['a.txt', 'b.txt']) await tab.edit(name, `${SECRET} 2`)
    await undo(tab)
    for (const name of ['a.txt', 'b.txt']) await tab.edit(name, `${SECRET} 3`)
    await tab.edit('plain.txt', 'plain edit')
    await vi.waitFor(() => expect(backedUp()).toEqual(['plain edit']))
    expect(JSON.stringify(disk.contents())).not.toMatch(/secret text|hunter2|[ab]\.txt/)
  })

  it('is not kept after dragging it out while another folder is open', async () => {
    const tab = await openWith({ 'a.txt': SECRET }, PASSWORD)
    const [top] = tab.files.path.value
    await openLocked(tab, 'box.zip', 'a.txt')
    const from = { folder: tab.files.here.value, archive: tab.files.archive.value }
    const dragged = find(tab, 'a.txt')
    // Staying above a folder in the path opens it.
    await tab.files.goUp(0)
    await tab.files.transfer('copy', [dragged], top!.folder, top!, from)
    await tab.edit('a.txt', `${SECRET} 2`)
    await expectNothing(tab, /no backup of a\.txt,/)
  })

  it('is not kept in a new zip without a password', async () => {
    const tab = await openWith({ 'a.txt': SECRET }, PASSWORD)
    const [top] = tab.files.path.value
    await openLocked(tab, 'box.zip', 'a.txt')
    await tab.files.transfer('copy', [find(tab, 'a.txt')], top!.folder, top!)
    await tab.files.goUp(0)
    const creating = tab.files.createZip([find(tab, 'a.txt')])
    await tab.answer('new.zip')
    await creating
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of new\.zip,/))
    await tab.files.open(find(tab, 'new.zip'))
    await tab.edit('a.txt', `${SECRET} 2`)
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of new\.zip,/))
    expect(contents()).toEqual([])
  })

  async function openCopies(files: Record<string, string>) {
    const tab = await openWith(files, PASSWORD)
    const [first, ...others] = Object.keys(files)
    await openLocked(tab, 'box.zip', first!)
    const [top] = tab.files.path.value
    await tab.files.transfer('copy', [first!, ...others].map((name) => find(tab, name)), top!.folder, top!)
    await tab.files.goUp(0)
    // Otherwise the next message can be about these as well.
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of/))
    return tab
  }

  async function zipInParts(tab: Tab, names: string[], partSize: number) {
    const creating = tab.files.createZip(names.map((name) => find(tab, name)))
    Object.assign((await tab.asked()).zip!, { partSize })
    await tab.answer('new.zip')
    await creating
  }

  it('is not kept in the parts of a zip without a password', async () => {
    // Hardly gets smaller in a zip.
    const long = SECRET + Array.from({ length: 200 }, () => Math.random().toString(36).slice(2, 12)).join('')
    const tab = await openCopies({ 'a.txt': long, 'b.txt': long })
    await zipInParts(tab, ['a.txt', 'b.txt'], 2300)
    expect(tab.names()).toEqual(expect.arrayContaining(['new 1 of 2.zip', 'new 2 of 2.zip']))
    await expectNothing(tab, /no backup of new 1 of 2\.zip and 1 other file,/)
  })

  it('is not kept in pieces of a file, and not after joining those', async () => {
    const tab = await openCopies({ 'a.txt': SECRET })
    await zipInParts(tab, ['a.txt'], 8)
    expect(tab.names()).toEqual(expect.arrayContaining(['a.txt.001', 'a.txt.002']))
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/no backup of a\.txt\.001 and 1 other file,/))
    await tab.files.joinPieces(find(tab, 'a.txt.001'))
    await expectNothing(tab, /no backup of a \(\d\)\.txt,/)
  })

  it('is not kept in a picture that is converted from it', async () => {
    const tab = await openCopies({ 'a.txt': SECRET })
    await tab.files.convertPictures([find(tab, 'a.txt')], { type: 'image/jpeg', maxSide: null, quality: 1, maxBytes: null })
    await expectNothing(tab, /no backup of a\.jpg,/)
  })

  it('is not kept in a JPG that is made from a photo', async () => {
    const tab = await openCopies({ 'a.txt': SECRET })
    await tab.files.saveJpg(find(tab, 'a.txt'), new Blob([SECRET]))
    await expectNothing(tab, /no backup of a\.jpg,/)
  })

  it('does not lead to the question about the PC when there is nothing else to keep', async () => {
    localStorage.clear()
    const tab = await openWith({ 'a.txt': SECRET }, PASSWORD)
    const [top] = tab.files.path.value
    await unlock(tab, () => tab.files.extract(find(tab, 'box.zip'), top!.folder, top!))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(tab.question.value).toBeNull()
  })

  it('is removed when it was kept before the app left it out', async () => {
    disk.write('web-files-backup/tab/id', SECRET)
    disk.write('web-files-backup/tab/id.json', JSON.stringify({ name: 'a.txt', time: Date.now() }))
    const tab = await openTab()
    await tab.backup.start()
    expect(tab.question.value).toBeNull()
    expect(disk.contents()).toEqual({})
  })
})

describe('clearing everything', () => {
  it('leaves no names or contents, and closes everything after a question', async () => {
    agree()
    await openEdited('other-tab.txt')
    const tab = await openEdited()
    await vi.waitFor(() => expect(contents()).toHaveLength(4))
    const other = tab.files.entries.value.find(({ name }) => name === 'other.txt')!
    await tab.files.renameSeveral([{ entry: other, name: 'renamed.txt' }])
    expect(tab.files.lastStep.value).not.toBeNull()
    const clearing = tab.backup.clearEverything()
    const { list } = await tab.answer('')
    expect(list).toEqual([{ name: 'a.txt', text: '' }])
    await clearing
    expect(disk.contents()).toEqual({})
    expect(cleared.database).toBe(true)
    expect(localStorage.getItem('web-files-backup')).toBeNull()
    expect(tab.files.locations.value).toEqual([])
    // It has names and contents too.
    expect(tab.files.lastStep.value).toBeNull()
    expect(tab.files.notice.value).toMatchObject({ kind: 'done' })
  })

  it('does nothing when it is cancelled', async () => {
    agree()
    const tab = await openEdited()
    await vi.waitFor(() => expect(contents()).toHaveLength(2))
    const clearing = tab.backup.clearEverything()
    await tab.answer(null)
    await clearing
    expect(contents()).toHaveLength(2)
    expect(tab.names()).toEqual(['a.txt', 'other.txt'])
  })
})
