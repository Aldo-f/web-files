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
    undownloaded.value = new Map()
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
    disk.write('web-files-backup/gone/id.json', JSON.stringify({ name: 'a.txt', time: Date.now() }))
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
    await vi.waitFor(() => expect(tab.files.notice.value?.text).toMatch(/Saved a\.txt\..*no backup of a\.txt.*no more room/))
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

describe('clearing everything', () => {
  it('leaves no names or contents, and closes everything after a question', async () => {
    agree()
    await openEdited('other-tab.txt')
    const tab = await openEdited()
    await vi.waitFor(() => expect(contents()).toHaveLength(4))
    const clearing = tab.backup.clearEverything()
    const { list } = await tab.answer('')
    expect(list).toEqual([{ name: 'a.txt', text: '' }])
    await clearing
    expect(disk.contents()).toEqual({})
    expect(cleared.database).toBe(true)
    expect(localStorage.getItem('web-files-backup')).toBeNull()
    expect(tab.files.locations.value).toEqual([])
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
