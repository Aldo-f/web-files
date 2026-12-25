// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DiskFolder, fileEntry, MemoryFolder, type Folder } from '../folders'
import { newNamesFor, problemsWith, renameEntries } from '../renameSeveral'
import { FakeDisk } from './fakeDisk'

const file = (name: string) => fileEntry(new File([name], name))
const folderEntry = (name: string) => ({ kind: 'directory' as const, name, open: async () => new MemoryFolder(name) })

describe('new names', () => {
  const entries = [file('b.JPG'), file('a.tar.gz'), folderEntry('app-1.2'), file('Makefile')]

  it('numbers in the given order, with zeros in front, and keeps endings', () => {
    expect(newNamesFor(entries, { way: 'number', name: ' Holiday ', start: 8 })).toEqual([
      'Holiday 08.JPG', 'Holiday 09.tar.gz', 'Holiday 10', 'Holiday 11',
    ])
    expect(newNamesFor(entries.slice(0, 1), { way: 'number', name: 'x', start: 1 })).toEqual(['x 1.JPG'])
  })

  it('replaces text exactly as typed, but not in the ending', () => {
    const change = { way: 'replace', find: 'a', replacement: '$&' } as const
    expect(newNamesFor(entries, change)).toEqual(['b.JPG', '$&.tar.gz', '$&pp-1.2', 'M$&kefile'])
    expect(newNamesFor([file('IMG_1.jpg')], { way: 'replace', find: 'IMG_', replacement: '' })).toEqual(['1.jpg'])
    expect(newNamesFor(entries, { ...change, find: '' })).toEqual(entries.map(({ name }) => name))
  })

  it('tells which names can’t be used', () => {
    const chosen = [file('a.txt'), file('b.txt'), file('c.txt'), file('d.txt')]
    const names = ['b.txt', 'B.TXT', 'other.txt', '']
    expect(problemsWith(chosen, names, new DiskFolder(new FakeDisk().root), ['Other.txt'])).toEqual([
      'This name is already used here.', 'This name is already used here.', 'This name is already used here.', 'Enter a name.',
    ])
    expect(problemsWith(chosen, ['b.txt', 'c.txt', 'd.txt', 'a.txt'], new MemoryFolder('x'), [])).toEqual([null, null, null, null])
  })
})

const NAMES = ['1.txt', '2.txt', '3.txt', 'stays.txt']

async function memory() {
  const folder = new MemoryFolder('x')
  for (const name of NAMES) await folder.createFile(name, file(name))
  return folder
}

function onDisk() {
  const disk = new FakeDisk()
  for (const name of NAMES) disk.write(name, name)
  return new DiskFolder(disk.root)
}

describe.each([['memory', memory], ['disk', async () => onDisk()]])('renaming in %s', (_, make) => {
  let folder: Folder
  beforeEach(async () => {
    folder = await make()
  })

  const contents = async () => {
    const list = await folder.list()
    const read = async (entry: (typeof list)[number]) => [entry.name, entry.kind === 'file' ? await (await entry.read()).text() : '']
    return Object.fromEntries(await Promise.all(list.map(read)))
  }
  const rename = async (names: Record<string, string>, options = {}) => {
    const list = await folder.list()
    const changes = Object.entries(names).map(([from, name]) => ({ entry: list.find((entry) => entry.name === from)!, name }))
    return renameEntries(changes, folder, options)
  }
  /** As if another program has this name for a moment. */
  const refuseOnce = (refused: string) => {
    let isRefused = false
    for (const method of ['createFile', ...(folder instanceof DiskFolder ? ['moveFile'] : [])] as 'createFile'[]) {
      const original = folder[method].bind(folder) as (...args: unknown[]) => Promise<void>
      vi.spyOn(folder, method).mockImplementation((async (...args: unknown[]) => {
        if (args.filter((value) => typeof value === 'string').at(-1) === refused && !isRefused) {
          isRefused = true
          throw new DOMException('', 'NoModificationAllowedError')
        }
        return original(...args)
      }) as never)
    }
  }

  it('moves names up without replacing anything', async () => {
    const placed: string[] = []
    const onDone = ({ from, to }: { from: string; to: string }) => placed.push(`${from} ${to}`)
    expect(await rename({ '1.txt': '2.txt', '2.txt': '3.txt', '3.txt': '4.txt' }, { onDone })).toEqual([])
    expect(await contents()).toEqual({ '2.txt': '1.txt', '3.txt': '2.txt', '4.txt': '3.txt', 'stays.txt': 'stays.txt' })
    expect(placed.sort()).toEqual(['1.txt 2.txt', '2.txt 3.txt', '3.txt 4.txt'])
  })

  it('lets files swap names, and changes only capitals', async () => {
    expect(await rename({ '1.txt': '2.txt', '2.txt': '3.txt', '3.txt': '1.txt', 'stays.txt': 'Stays.txt' })).toEqual([])
    expect(await contents()).toEqual({ '1.txt': '3.txt', '2.txt': '1.txt', '3.txt': '2.txt', 'Stays.txt': 'stays.txt' })
  })

  it('does not take a name that is in use', async () => {
    const failures = await rename({ '1.txt': 'stays.txt', '2.txt': '1.txt', '3.txt': 'new.txt' })
    expect(failures.map(({ name }) => name).sort()).toEqual(['1.txt', '2.txt'])
    expect(await contents()).toEqual({ '1.txt': '1.txt', '2.txt': '2.txt', 'new.txt': '3.txt', 'stays.txt': 'stays.txt' })
  })

  it('follows the rules of the folder for capitals, so the preview is what happens', async () => {
    const list = await folder.list()
    const chosen = list.filter(({ name }) => name === '1.txt')
    const [problem] = problemsWith(chosen, ['STAYS.txt'], folder, ['stays.txt'])
    const failures = await rename({ '1.txt': 'STAYS.txt' })
    expect(failures.length > 0).toBe(problem !== null)
  })

  it('puts every name back when a swap fails halfway', async () => {
    const before = await contents()
    refuseOnce('3.txt')
    const failures = await rename({ '1.txt': '2.txt', '2.txt': '3.txt', '3.txt': '1.txt' })
    expect(failures.map(({ item }) => item).sort()).toEqual(['1.txt', '2.txt', '3.txt'])
    expect(failures.find(({ item }) => item === '2.txt')!.reason).toContain('another program')
    expect(await contents()).toEqual(before)
  })

  it('leaves no temporary name after Stop', async () => {
    const controller = new AbortController()
    const stop = () => controller.abort()
    await rename({ '1.txt': '2.txt', '2.txt': '1.txt', '3.txt': '5.txt' }, { signal: controller.signal, onDone: stop }).catch(() => {})
    expect(Object.keys(await contents()).sort()).toEqual(['1.txt', '2.txt', '5.txt', 'stays.txt'])
  })
})
