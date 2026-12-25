// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDisk } from '@/lib/__tests__/fakeDisk'
import { fakeLocks } from '@/lib/__tests__/fakeLocks'
import { DiskFolder } from '@/lib/folders'
import { withLock } from '@/lib/locks'
import { OLD_TRASH, ORIGIN, tidyTrash, TRASH, usingDeletion } from '@/lib/trash'

vi.mock('@/lib/storage', () => ({
  loadFolders: async () => [],
  saveFolder: async () => {},
  forgetFolder: async () => {},
}))

/** The first step for a file when the browser copies it, and when it moves it. */
const STEPS = ['create', 'move'] as const
const DATED = '2025-01-02 03.04.05'

/** One tab. Each has its own state, as after a reload. */
async function openTab(root = disk.root) {
  vi.stubGlobal('window', { showDirectoryPicker: async () => root })
  vi.resetModules()
  const files = (await import('../useFiles')).useFiles()
  const { question } = (await import('../useDialogs')).useDialogs()
  await files.goTo((await files.addDiskFolder())!)

  const names = () => files.entries.value.map(({ name }) => name).sort()
  const entry = (name: string) => {
    const found = files.entries.value.find((item) => item.name === name)
    if (!found) throw new Error(`${name} is missing, there is ${names().join(', ')}`)
    return found
  }
  const goTo = async (...path: string[]) => {
    await files.goUp(0)
    for (const name of path) await files.open(entry(name))
  }
  const remove = async (...items: string[]) => files.remove(items.map(entry))
  const restore = async (...items: string[]) => files.restore(items.map(entry))
  /** Opens the deleted files and gives the names of the deletions. */
  const openTrash = async () => {
    await goTo(TRASH)
    return names()
  }
  const asked = () =>
    vi.waitFor(() => {
      if (!question.value) throw new Error('No question')
      return question.value
    })
  const answer = async (value: string | null) => {
    if (!question.value) await asked()
    question.value!.answer(value)
  }
  return { files, names, entry, goTo, remove, restore, openTrash, asked, answer }
}

let disk: FakeDisk

beforeEach(() => {
  disk = new FakeDisk()
  vi.stubGlobal('navigator', { locks: fakeLocks() })
})

describe('restoring deleted files', () => {
  it('puts a file back in its own folder after a reload, and leaves nothing behind', async () => {
    disk.write('USB/Work/a.txt', 'a')
    disk.write('USB/Work/b.txt', 'b')
    const before = await openTab()
    await before.goTo('USB', 'Work')
    await before.remove('a.txt')
    expect(disk.contents()).not.toHaveProperty(['USB/Work/a.txt'])

    const tab = await openTab()
    const [deletion] = await tab.openTrash()
    expect(await tab.restore(deletion!)).toEqual([])
    expect(tab.files.notice.value).toMatchObject({ kind: 'done' })
    expect(disk.contents()).toEqual({ 'USB/Work/a.txt': 'a', 'USB/Work/b.txt': 'b' })
    // The deleted files are gone, so the folder above them is open.
    expect(tab.files.path.value).toHaveLength(1)
    expect(tab.names()).toEqual(['USB'])
  })

  it('puts back one file of a deletion, and then the rest', async () => {
    for (const name of ['a', 'b']) disk.write(`Work/${name}.txt`, name)
    const tab = await openTab()
    await tab.goTo('Work')
    await tab.remove('a.txt', 'b.txt')
    const [deletion] = await tab.openTrash()
    await tab.goTo(TRASH, deletion!)
    await tab.restore('a.txt')
    expect(disk.userContents()).toEqual({ 'Work/a.txt': 'a', [`${TRASH}/${deletion}/b.txt`]: 'b' })
    expect(tab.names()).toEqual(['b.txt'])
    await tab.restore('b.txt')
    expect(disk.contents()).toEqual({ 'Work/a.txt': 'a', 'Work/b.txt': 'b' })
  })

  it('puts back something deep in a deleted folder, next to what is there', async () => {
    disk.write('Work/Photos/2025/1.jpg', '1')
    disk.write('Work/Photos/2.jpg', '2')
    const tab = await openTab()
    await tab.goTo('Work')
    await tab.remove('Photos')
    const [deletion] = await tab.openTrash()
    await tab.goTo(TRASH, deletion!, 'Photos', '2025')
    await tab.restore('1.jpg')
    expect(disk.userContents()).toEqual({
      'Work/Photos/2025/1.jpg': '1',
      [`${TRASH}/${deletion}/Photos/2.jpg`]: '2',
    })
  })

  it('makes a folder again that is gone', async () => {
    disk.write('USB/Work/a.txt', 'a')
    const tab = await openTab()
    await tab.goTo('USB', 'Work')
    await tab.remove('a.txt')
    await tab.goTo()
    await disk.root.removeEntry('USB', { recursive: true })
    const [deletion] = await tab.openTrash()
    await tab.restore(deletion!)
    expect(disk.contents()).toEqual({ 'USB/Work/a.txt': 'a' })
  })

  it('gives a number when the name is taken, and says so', async () => {
    disk.write('a.txt', 'old')
    const tab = await openTab()
    await tab.remove('a.txt')
    disk.write('a.txt', 'new')
    const [deletion] = await tab.openTrash()
    await tab.restore(deletion!)
    expect(disk.contents()).toEqual({ 'a.txt': 'new', 'a (2).txt': 'old' })
    expect(tab.files.notice.value?.text).toContain('a (2).txt')
  })

  it('keeps the files when a file has the name of their folder', async () => {
    disk.write('Work/a.txt', 'a')
    const tab = await openTab()
    await tab.goTo('Work')
    await tab.remove('a.txt')
    await disk.root.removeEntry('Work', { recursive: true })
    disk.write('Work', 'a file')
    const [deletion] = await tab.openTrash()
    await tab.restore(deletion!)
    expect(tab.files.notice.value).toMatchObject({ kind: 'problem', failures: [{ name: 'Work' }] })
    expect(disk.userContents()).toEqual({ Work: 'a file', [`${TRASH}/${deletion}/a.txt`]: 'a' })
  })

  it('restores the other deletions when one fails', async () => {
    disk.write('One/a.txt', 'a')
    disk.write('Two/b.txt', 'b')
    const tab = await openTab()
    for (const [folder, name] of [['One', 'a.txt'], ['Two', 'b.txt']] as const) {
      await tab.goTo(folder)
      await tab.remove(name)
    }
    disk.fail('write', 'a.txt', 'NotReadableError')
    await tab.restore(...(await tab.openTrash()))
    expect(disk.userContents()).toMatchObject({ 'Two/b.txt': 'b' })
    expect(Object.values(disk.userContents()).sort()).toEqual(expect.arrayContaining(['a', 'b']))
    expect(tab.files.notice.value).toMatchObject({ kind: 'problem', failures: [{ name: 'a.txt' }] })
  })

  it.each(['create', 'write', 'close'] as const)('loses nothing when the disk is full at "%s"', async (step) => {
    disk.write('Work/a.txt', 'a')
    const tab = await openTab()
    await tab.goTo('Work')
    await tab.remove('a.txt')
    await tab.goTo()
    await disk.root.removeEntry('Work', { recursive: true })
    disk.fail(step, 'a.txt', 'QuotaExceededError')
    const [deletion] = await tab.openTrash()
    await tab.restore(deletion!)
    expect(disk.userContents()).toEqual({ [`${TRASH}/${deletion}/a.txt`]: 'a' })
    disk.repair()
    await tab.restore(deletion!)
    expect(disk.contents()).toEqual({ 'Work/a.txt': 'a' })
  })

  it.each(STEPS)('keeps every file when it is stopped halfway at "%s", and can go on later', async (step) => {
    disk.canMove = step === 'move'
    const all = ['1', '2', '3']
    for (const name of all) disk.write(`Work/${name}.txt`, name)
    const tab = await openTab()
    await tab.goTo('Work')
    await tab.remove(...all.map((name) => `${name}.txt`))
    const [deletion] = await tab.openTrash()
    disk.when(step, '2.txt', () => tab.files.job.value?.cancel())
    await tab.restore(deletion!)
    expect(tab.files.job.value).toBeNull()
    expect(Object.values(disk.userContents()).sort()).toEqual(all)
    expect(disk.contents()).toHaveProperty([`${TRASH}/${deletion}/3.txt`], '3')

    await tab.goTo(TRASH)
    await tab.restore(deletion!)
    expect(disk.contents()).toEqual({ 'Work/1.txt': '1', 'Work/2.txt': '2', 'Work/3.txt': '3' })
  })

  it('leaves a hidden file where it is', async () => {
    disk.write('a.txt', 'a')
    const tab = await openTab()
    await tab.remove('a.txt')
    const [deletion] = await tab.openTrash()
    disk.write(`${TRASH}/${deletion}/tool.dll`, 'other')
    await tab.restore(deletion!)
    expect(disk.contents()).toEqual({ 'a.txt': 'a', [`${TRASH}/${deletion}/tool.dll`]: 'other' })
  })
})

describe('deletions of before the app kept the place', () => {
  it('asks where they go, and then restores them there', async () => {
    disk.write(`${TRASH}/${DATED}/a.txt`, 'a')
    disk.write('Work/a.txt', 'other')
    const tab = await openTab()
    await tab.goTo('Work')
    const work = tab.files.path.value.at(-1)!.folder
    await tab.openTrash()
    const unknown = await tab.restore(DATED)
    expect(unknown.map(({ name }) => name)).toEqual([DATED])
    expect(disk.contents()).toHaveProperty([`${TRASH}/${DATED}/a.txt`])
    await tab.files.restore(unknown, work)
    expect(disk.contents()).toEqual({ 'Work/a.txt': 'other', 'Work/a (2).txt': 'a' })
  })

  it('restores what is known, and only asks about the rest', async () => {
    disk.write(`${TRASH}/${DATED}/old.txt`, 'old')
    disk.write('Work/a.txt', 'a')
    const tab = await openTab()
    await tab.goTo('Work')
    await tab.remove('a.txt')
    const unknown = await tab.restore(...(await tab.openTrash()))
    expect(unknown.map(({ name }) => name)).toEqual([DATED])
    expect(disk.contents()).toEqual({ 'Work/a.txt': 'a', [`${TRASH}/${DATED}/old.txt`]: 'old' })
  })

  it('asks when only the folder of deleted files was added', async () => {
    disk.write('a.txt', 'a')
    const [deletion] = await (async () => {
      const tab = await openTab()
      await tab.remove('a.txt')
      return tab.openTrash()
    })()
    const tab = await openTab(await disk.root.getDirectoryHandle(TRASH))
    expect(tab.files.inTrash.value).toBe(true)
    expect(await tab.restore(deletion!)).toHaveLength(1)
    expect(Object.values(disk.userContents())).toEqual(['a'])
  })

  it.each(['{', '[]', 'null', '{"from":"Work"}', '{"from":[1]}', '{"from":[""]}'])(
    "treats a user's own file with that name as any other file: %s",
    async (content) => {
      disk.write(`${TRASH}/${DATED}/${ORIGIN}`, content)
      const tab = await openTab()
      await tab.goTo(TRASH, DATED)
      expect(tab.names()).toEqual([ORIGIN])
      expect(await tab.restore(ORIGIN)).toHaveLength(1)
      expect(disk.contents()).toEqual({ [`${TRASH}/${DATED}/${ORIGIN}`]: content })
    },
  )

  it.each(['..', 'a/b', '.'])('does not leave the added folder for a path with "%s"', async (part) => {
    disk.write(`${TRASH}/${DATED}/a.txt`, 'a')
    disk.write(`${TRASH}/${DATED}/${ORIGIN}`, JSON.stringify({ from: [part] }))
    const tab = await openTab()
    await tab.openTrash()
    await tab.restore(DATED)
    expect(tab.files.notice.value?.kind).toBe('problem')
    expect(disk.userContents()).toEqual({ [`${TRASH}/${DATED}/a.txt`]: 'a' })
  })
})

describe('the file that tells the place', () => {
  it('is not in the list, and not in what a search finds', async () => {
    disk.write('a.txt', 'a')
    const tab = await openTab()
    await tab.remove('a.txt')
    const [deletion] = await tab.openTrash()
    await tab.goTo(TRASH, deletion!)
    expect(tab.names()).toEqual(['a.txt'])
    expect(Object.keys(disk.contents())).toContain(`${TRASH}/${deletion}/${ORIGIN}`)

    const { searchFiles } = await import('@/lib/search')
    const found: string[] = []
    const { signal } = new AbortController()
    await tab.goTo()
    for await (const { entry } of searchFiles(tab.files.path.value, 'origin', signal, { below: true })) found.push(entry.name)
    expect(found).toEqual([])
  })

  it('goes away with the last file that is deleted for good', async () => {
    disk.write('a.txt', 'a')
    const tab = await openTab()
    await tab.remove('a.txt')
    const [deletion] = await tab.openTrash()
    await tab.goTo(TRASH, deletion!)
    const removing = tab.remove('a.txt')
    await tab.answer('')
    await removing
    expect(disk.contents()).toEqual({})
    expect(tab.files.path.value).toHaveLength(1)
  })

  it('does not come back with Undo', async () => {
    disk.write('Work/a.txt', 'a')
    const tab = await openTab()
    await tab.goTo('Work')
    await tab.remove('a.txt')
    tab.files.notice.value!.action!.run()
    await vi.waitFor(() => expect(disk.contents()).toEqual({ 'Work/a.txt': 'a' }))
  })

  it("keeps the user's own file with that name when it is deleted", async () => {
    disk.write(`Work/${ORIGIN}`, 'mine')
    const tab = await openTab()
    await tab.goTo('Work')
    await tab.remove(ORIGIN)
    const [deletion] = await tab.openTrash()
    await tab.goTo(TRASH, deletion!)
    expect(tab.names()).toHaveLength(1)
    await tab.goTo(TRASH)
    await tab.restore(deletion!)
    expect(Object.values(disk.contents())).toEqual(['mine'])
  })

  it('does not stop a deletion when it can not be made', async () => {
    disk.write('a.txt', 'a')
    disk.fail('create', ORIGIN, 'NotAllowedError')
    const tab = await openTab()
    await tab.remove('a.txt')
    expect(Object.values(disk.userContents())).toEqual(['a'])
    expect(disk.contents()).not.toHaveProperty(['a.txt'])
    expect(await tab.restore(...(await tab.openTrash()))).toHaveLength(1)
  })
})

describe('the folder with the name of an older version', () => {
  const OLD_FILE = `${OLD_TRASH}/${DATED}/old.txt`

  beforeEach(() => {
    disk.write(OLD_FILE, 'old')
    disk.write(`${OLD_TRASH}/${DATED}/${ORIGIN}`, '{"from":["Work"]}')
  })

  it('is left alone by a new deletion and its Undo', async () => {
    disk.write('a.txt', 'a')
    const before = disk.contents()
    const tab = await openTab()
    await tab.remove('a.txt')
    expect(tab.names()).toEqual([TRASH, OLD_TRASH])
    expect(disk.contents()).toMatchObject({ [OLD_FILE]: 'old' })
    tab.files.notice.value!.action!.run()
    await vi.waitFor(() => expect(disk.contents()).toEqual(before))
  })

  it('has the banner, hides the information file, and can be restored from', async () => {
    const tab = await openTab()
    await tab.goTo(OLD_TRASH, DATED)
    expect(tab.files.inTrash.value).toBe(true)
    expect(tab.names()).toEqual(['old.txt'])
    await tab.goTo(OLD_TRASH)
    expect(await tab.restore(DATED)).toEqual([])
    expect(disk.contents()).toEqual({ 'Work/old.txt': 'old' })
  })

  it('is named as the place where the full version of an incomplete file can be', async () => {
    disk.write('big.bin', '')
    disk.write('big.bin.crswap', 'b')
    const tab = await openTab()
    const bodyOf = async () => {
      const removing = tab.files.removeIncomplete()
      const { body } = await tab.asked()
      await tab.answer(null)
      await removing
      return body
    }
    expect(await bodyOf()).toContain(`in “${OLD_TRASH}”.`)
    disk.write(`${TRASH}/${DATED}/a.txt`, 'a')
    expect(await bodyOf()).toMatch(/in “.+” or “.+”\./)
  })

  it('stays when everything is deleted, next to the new one', async () => {
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    const tab = await openTab()
    await tab.remove('a.txt')
    await tab.remove(...tab.names())
    expect(tab.names()).toEqual([TRASH, OLD_TRASH])
    expect(Object.values(disk.userContents()).sort()).toEqual(['a', 'b', 'old'])
  })

  it.each(['file', 'folder', 'both folders', 'Empty'])('deletes for good after a question: %s', async (what) => {
    disk.write('a.txt', 'a')
    disk.write('keep.txt', 'keep')
    const tab = await openTab()
    if (what === 'both folders') await tab.remove('a.txt')
    if (what === 'file') await tab.goTo(OLD_TRASH, DATED)
    if (what === 'Empty') await tab.goTo(OLD_TRASH)
    const names = { file: ['old.txt'], folder: [OLD_TRASH], 'both folders': [OLD_TRASH, TRASH], Empty: [] }[what]!
    const removing = names.length ? tab.remove(...names) : tab.files.emptyOpenTrash()
    await tab.asked()
    expect(disk.contents()).toHaveProperty([OLD_FILE])
    await tab.answer('')
    await removing
    expect(disk.contents()).toEqual({ ...(what === 'both folders' ? {} : { 'a.txt': 'a' }), 'keep.txt': 'keep' })
  })
})

describe('emptying the deleted files', () => {
  it('deletes everything after a question, and only then', async () => {
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    const tab = await openTab()
    await tab.remove('a.txt')
    await tab.openTrash()
    const cancelled = tab.files.emptyOpenTrash()
    await tab.answer(null)
    await cancelled
    expect(Object.values(disk.userContents()).sort()).toEqual(['a', 'b'])

    const emptying = tab.files.emptyOpenTrash()
    await tab.answer('')
    await emptying
    expect(disk.contents()).toEqual({ 'b.txt': 'b' })
    expect(tab.names()).toEqual(['b.txt'])
  })

  it.each(STEPS)('keeps what another tab is deleting at that moment, at "%s"', async (step) => {
    disk.canMove = step === 'move'
    disk.write('old.txt', 'old')
    const all = Array.from({ length: 30 }, (_, index) => `new${index}.txt`)
    for (const name of all) disk.write(name, name)
    const other = await openTab()
    const tab = await openTab()
    await tab.remove('old.txt')
    await tab.openTrash()
    const emptying = tab.files.emptyOpenTrash()
    await tab.asked()
    // The answer comes while the other tab is busy.
    let isDeleting = true
    disk.when(step, 'new1.txt', () => void tab.answer(''))
    const deleting = other.remove(...all).finally(() => (isDeleting = false))
    await emptying
    expect(isDeleting).toBe(true)
    await deleting
    expect(Object.values(disk.userContents()).sort()).toEqual([...all].sort())
  })
})

describe('cleaning up empty folders', () => {
  it('waits for the tab that uses the deletion', async () => {
    // Another tab just made this, and has yet to move the first file.
    const info = `${TRASH}/${DATED}/${ORIGIN}`
    disk.write(info, '{"from":[]}')
    const base = new DiskFolder(disk.root)
    const trash = await base.openFolder(TRASH)
    await withLock(usingDeletion(DATED), async () => {
      await tidyTrash(base, trash, DATED)
      expect(Object.keys(disk.contents())).toEqual([info])
    })
    await tidyTrash(base, trash, DATED)
    expect(disk.contents()).toEqual({})
  })
})

describe('two tabs that restore', () => {
  it.each([false, true])('put back each file once (moved by the browser: %s)', async (canMove) => {
    disk.canMove = canMove
    const all = Array.from({ length: 8 }, (_, index) => `${index}.txt`)
    for (const name of all) disk.write(`Work/${name}`, name)
    const first = await openTab()
    const second = await openTab()
    await first.goTo('Work')
    await first.remove(...all)
    const [deletion] = await first.openTrash()
    await second.files.refresh()
    await second.openTrash()
    await Promise.all([first.restore(deletion!), second.restore(deletion!)])
    expect(disk.contents()).toEqual(Object.fromEntries(all.map((name) => [`Work/${name}`, name])))
  })

  it.each(STEPS)('leave a deletion alone that another tab is still making, at "%s"', async (step) => {
    disk.canMove = step === 'move'
    const all = ['1.txt', '2.txt', '3.txt']
    for (const name of all) disk.write(`Work/${name}`, name)
    const deleter = await openTab()
    const restorer = await openTab()
    await deleter.goTo('Work')
    let restoring: Promise<unknown> | undefined
    disk.when(step, '2.txt', () => {
      restoring = (async () => {
        await restorer.files.refresh()
        await restorer.restore(...(await restorer.openTrash()))
      })()
    })
    await deleter.remove(...all)
    await restoring
    expect(Object.values(disk.userContents()).sort()).toEqual(all)
  })
})

describe('a disk that is gone', () => {
  const reason = '“disk” is gone or can’t be reached. Check that the disk is connected.'
  const notDone = (...names: string[]) => names.map((name) => expect.objectContaining({ name, reason: 'Not done.' }))

  async function openTwoDeletions() {
    disk.write('a.txt', 'a')
    disk.write('b.txt', 'b')
    const tab = await openTab()
    await tab.remove('a.txt')
    await tab.remove('b.txt')
    return { ...tab, deletions: await tab.openTrash() }
  }

  it('stops Restore, and lists what did not come back', async () => {
    const { files, restore, deletions } = await openTwoDeletions()
    for (const step of STEPS) disk.when(step, 'a.txt', () => (disk.isGone = true))
    await restore(...deletions)
    expect(files.notice.value!.text).toContain(reason)
    expect(files.notice.value!.failures).toEqual(notDone('a.txt', deletions[1]!))
    disk.isGone = false
    expect(Object.values(disk.userContents())).toEqual(expect.arrayContaining(['a', 'b']))
  })

  it('stops Empty, and lists what is still there', async () => {
    const { files, answer, deletions } = await openTwoDeletions()
    disk.when('remove', deletions[0]!, () => (disk.isGone = true))
    const emptied = files.emptyOpenTrash()
    await answer('')
    await emptied
    expect(files.notice.value!.text).toContain(reason)
    expect(files.notice.value!.failures!.map((failure) => failure.reason)).toContain('Not done.')
    expect(files.notice.value!.failures!.at(-1)!.name).toBe(deletions[1])
  })
})
