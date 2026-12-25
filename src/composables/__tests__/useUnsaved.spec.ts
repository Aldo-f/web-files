import { beforeEach, describe, expect, it } from 'vitest'
import { asEdited, markNew } from '@/lib/edits'
import { DiskFolder, fileEntry, MemoryFolder, type Entry } from '@/lib/folders'
import { deleteEntries, moveEntries, renameEntry } from '@/lib/operations'
import { MemoryTrash } from '@/lib/trash'
import type { ZipArchive } from '@/lib/zip'
import { FakeDisk } from '@/lib/__tests__/fakeDisk'
import { createUnsaved, editsIn, keepEdits } from '../useUnsaved'

const text = (name: string, content = 'x') => fileEntry(new File([content], name))

let folder: MemoryFolder
let place: { folder: MemoryFolder; onDisk: boolean }
let unsaved: ReturnType<typeof createUnsaved<typeof place>>

async function find(name: string, inside = folder): Promise<Entry> {
  return (await inside.list()).find((entry) => entry.name === name)!
}

/** The names of what is only here, after looking again as each action does. */
async function waiting() {
  await unsaved.findUndownloaded()
  const found = unsaved.undownloaded.value.get(place) ?? []
  return found.map(({ file, path }) => [...path, file.name].join('/')).sort()
}

const save = (name: string) => folder.put(name, asEdited(text(name, 'new')))

beforeEach(async () => {
  folder = new MemoryFolder('uploads')
  folder.add([], text('a.txt'))
  folder.add(['sub'], text('b.txt'))
  place = { folder, onDisk: false }
  unsaved = createUnsaved(() => [place])
})

describe('files in a working copy', () => {
  it('wait after saving, but not when they are only opened', async () => {
    expect(await waiting()).toEqual([])
    expect(unsaved.unsaved.value).toBe(false)
    await save('a.txt')
    expect(await waiting()).toEqual(['a.txt'])
    expect(unsaved.unsaved.value).toBe(true)
    expect(unsaved.editedIn(place)).toHaveLength(1)
  })

  it('still wait after renaming and moving', async () => {
    await save('a.txt')
    expect(await renameEntry(await find('a.txt'), 'c.txt', folder)).toEqual([])
    expect(await waiting()).toEqual(['c.txt'])
    const sub = await find('sub')
    const target = sub.kind === 'directory' ? await sub.open() : folder
    expect(await moveEntries([await find('c.txt')], folder, target)).toEqual([])
    expect(await waiting()).toEqual(['sub/c.txt'])
  })

  it('wait when only their place is new, without counting as edited', async () => {
    const entry = await find('a.txt')
    await markNew(folder, 'moved', () => renameEntry(entry, 'c.txt', folder))
    expect(await waiting()).toEqual(['c.txt'])
    expect(unsaved.editedIn(place)).toEqual([])
    expect(unsaved.editsAt(place)).toHaveLength(1)
  })

  it('stop waiting when they are deleted, and wait again after Undo', async () => {
    await save('a.txt')
    const trash = new MemoryTrash()
    expect(await trash.take([await find('a.txt')], folder, {})).toEqual([])
    expect(await waiting()).toEqual([])
    expect(await trash.restore(folder, {})).toEqual([])
    expect(await waiting()).toEqual(['a.txt'])
    await deleteEntries([await find('a.txt')], folder)
    expect(await waiting()).toEqual([])
  })

  it('wait until the person says that the download arrived', async () => {
    await save('a.txt')
    await unsaved.findUndownloaded()
    unsaved.markSent({ name: 'a.txt', edits: await editsIn([await find('a.txt')]) })
    expect(unsaved.unconfirmed.value.map(({ name }) => name)).toEqual(['a.txt'])
    expect(unsaved.unsaved.value).toBe(true)
    unsaved.denySent()
    expect(unsaved.unconfirmed.value).toEqual([])
    expect(await waiting()).toEqual(['a.txt'])

    unsaved.markSent({ name: 'a.txt', edits: await editsIn([await find('a.txt')]) })
    await unsaved.confirmSent()
    expect(unsaved.unsaved.value).toBe(false)
  })

  it('wait when they were changed again after the download', async () => {
    await save('a.txt')
    await unsaved.findUndownloaded()
    unsaved.markSent({ name: 'a.txt', edits: await editsIn([await find('a.txt')]) })
    await save('a.txt')
    await unsaved.findUndownloaded()
    expect(unsaved.unconfirmed.value).toEqual([])
    await unsaved.confirmSent()
    expect(await waiting()).toEqual(['a.txt'])
  })

  it('are safe once they are kept somewhere else', async () => {
    await save('a.txt')
    keepEdits(await editsIn([await find('a.txt')]))
    expect(await waiting()).toEqual([])
  })
})

it('never waits for a folder on this PC', async () => {
  const disk = { folder: new DiskFolder(new FakeDisk().root), onDisk: true }
  const onDisk = createUnsaved(() => [disk])
  await onDisk.findUndownloaded()
  expect(onDisk.unsaved.value).toBe(false)
})

it('remembers a changed zip until it is saved', async () => {
  const [zip, other] = ['a.zip', 'b.zip'].map((name) => ({ name, root: new MemoryFolder(name) }) as unknown as ZipArchive) as [ZipArchive, ZipArchive]
  zip.root.add([], text('in-a.txt'))
  other.root.add([], text('in-b.txt'))
  unsaved.markChanged(null)
  unsaved.markChanged({ folder })
  expect(unsaved.unsaved.value).toBe(false)
  for (const archive of [zip, other]) unsaved.markChanged({ folder: archive.root, archive })
  expect((await unsaved.onlyHere(zip)).map(({ name }) => name)).toEqual(['in-b.txt'])
  unsaved.forgetZips([zip])
  expect([...unsaved.changedZips.value]).toEqual([other])
})

it('forgets everything after the person agreed', async () => {
  unsaved.editorChanged.value = true
  unsaved.markChanged({ folder, archive: { name: 'a.zip', root: folder } as unknown as ZipArchive })
  expect(unsaved.unsaved.value).toBe(true)
  unsaved.forgetAll()
  expect(unsaved.unsaved.value).toBe(false)
})
